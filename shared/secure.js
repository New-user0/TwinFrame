import { parsePacket, roomEvent, replyData } from './protocol.js'
import bytes from './channel.generated.js'
const module = new WebAssembly.Module(Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0)))
const encode = new TextEncoder()
const decode = new TextDecoder('utf-8', { fatal: true })
function channel() {
  const { exports: api } = new WebAssembly.Instance(module, {
    env: {
      browser_random: (at, n) => crypto.getRandomValues(new Uint8Array(api.memory.buffer, at, n)),
    },
  })
  return (op, data) => {
    if (data.length > 65535) throw Error('Frame too large')
    const start = api.input()
    new Uint8Array(api.memory.buffer, start, data.length).set(data)
    const len = api.process(op, data.length)
    if (len < 0) throw Error('Could not authenticate the encrypted connection')
    const view = new Uint8Array(api.memory.buffer, api.output(), len)
    const result = view.slice()
    view.fill(0)
    return result
  }
}
// The Noise IK responder public key is pinned by the invitation. Browser
// private keys never leave this device and no credential is sent before IK.
export function connectSecure(
  url,
  auth,
  pin,
  getPrivate,
  open = (url) => new WebSocket(url),
  retry = true,
) {
  const handlers = new Map(),
    pending = new Map()
  let serial = 0,
    ws,
    reconnect,
    attempt = 0,
    deadline,
    send
  function dispatch(event, ...args) {
    for (const fn of handlers.get(event) || []) fn(...args)
  }
  function clear() {
    clearTimeout(deadline)
    for (const p of pending.values()) {
      clearTimeout(p.timer)
      p.cb(Error('Disconnected'))
    }
    pending.clear()
    api.connected = false
  }
  function fail(reason) {
    api.active = false
    clearTimeout(reconnect)
    clear()
    ws?.close()
    dispatch('connect_error', Error(reason))
  }
  const api = {
    active: true,
    connected: false,
    auth,
    on(event, fn) {
      if (!handlers.has(event)) handlers.set(event, new Set())
      handlers.get(event).add(fn)
      return api
    },
    once(event, fn) {
      const run = (...args) => {
        handlers.get(event)?.delete(run)
        fn(...args)
      }
      return api.on(event, run)
    },
    removeListener(event, fn) {
      handlers.get(event)?.delete(fn)
    },
    removeAllListeners() {
      handlers.clear()
    },
    disconnect() {
      api.active = false
      clearTimeout(reconnect)
      ws?.close()
      clear()
    },
    close() {
      api.disconnect()
    },
    timeout(ms) {
      return {
        emit(event, payload, cb) {
          if (!api.connected || event !== 'action' || pending.size >= 64) return cb(Error('Busy'))
          const id = String(++serial)
          const timer = setTimeout(() => {
            pending.delete(id)
            cb(Error('Timed out'))
          }, ms)
          pending.set(id, { timer, cb })
          try {
            send('42' + id + JSON.stringify([event, payload]))
          } catch (e) {
            pending.delete(id)
            clearTimeout(timer)
            cb(e)
          }
        },
        emitWithAck(event, data) {
          return new Promise((resolve, reject) =>
            this.emit(event, data, (e, r) => (e ? reject(e) : resolve(r))),
          )
        },
      }
    },
  }
  async function start() {
    if (!api.active) return
    let packet, process
    try {
      process = channel()
      const key = await getPrivate()
      if (!api.active) {
        key.fill(0)
        return
      }
      const material = new Uint8Array(64)
      material.set(key)
      key.fill(0)
      material.set(
        Uint8Array.from(atob(pin.replaceAll('-', '+').replaceAll('_', '/') + '='), (c) =>
          c.charCodeAt(0),
        ),
        32,
      )
      try {
        packet = process(0, material)
      } finally {
        material.fill(0)
      }
      ws = open(url.replace(/^http/, 'ws') + '/channel')
    } catch {
      return fail('Unable to load the device key. Pair this browser again.')
    }
    const s = ws
    s.binaryType = 'arraybuffer'
    let established = false,
      parts = [],
      total = 0
    deadline = setTimeout(() => s.close(), 16000)
    s.onopen = () => {
      if (api.active) s.send(packet)
    }
    send = (text) => {
      const input = encode.encode(text)
      if (input.length > 24576 || s.readyState !== 1 || s.bufferedAmount > 262144)
        throw Error('Busy')
      s.send(process(2, input))
    }
    s.onmessage = ({ data }) => {
      if (!api.active || ws !== s) return
      try {
        if (!(data instanceof ArrayBuffer)) throw Error()
        if (!established) {
          process(1, new Uint8Array(data))
          established = true
          send(JSON.stringify(api.auth))
          return
        }
        const plain = process(3, new Uint8Array(data))
        total += plain.length - 1
        if (total > 4 * 1024 * 1024 || plain.length < 1 || plain[0] > 1 || parts.length > 90)
          throw Error()
        parts.push(plain.subarray(1))
        if (!plain[0]) return
        const buf = new Uint8Array(total)
        let at = 0
        for (const item of parts) {
          buf.set(item, at)
          at += item.length
        }
        parts = []
        total = 0
        const text = decode.decode(buf)
        if (text === '2') {
          send('3')
          return
        }
        const body = text.slice(2)
        switch (text.slice(0, 2)) {
          case '45':
            clearTimeout(deadline)
            deadline = setTimeout(() => s.close(), 130000)
            {
              const approval = parsePacket(body)
              if (typeof approval.match !== 'string' || !/^[A-Za-z0-9_-]{8}$/.test(approval.match))
                throw Error()
              dispatch('approval', approval)
            }
            break
          case '40':
            clearTimeout(deadline)
            api.id = parsePacket(body).sid
            if (typeof api.id !== 'string' || !/^[A-Za-z0-9_-]{24}$/.test(api.id)) throw Error()
            api.connected = true
            attempt = 0
            dispatch('connect')
            break
          case '41':
            api.disconnect()
            dispatch('disconnect', 'io server disconnect')
            break
          case '44':
            fail(String(parsePacket(body).message).slice(0, 250))
            break
          case '42': {
            const [event, value] = roomEvent(body)
            if (api.connected) dispatch(event, value)
            break
          }
          case '43': {
            const i = body.indexOf('['),
              id = body.slice(0, i),
              p = pending.get(id)
            if (p) {
              const response = replyData(body.slice(i))
              pending.delete(id)
              clearTimeout(p.timer)
              p.cb(null, response)
            }
            break
          }
          default:
            throw Error()
        }
      } catch {
        fail('Secure connection failed. Ask the host for a fresh invitation.')
      }
    }
    s.onerror = () => {}
    s.onclose = () => {
      if (ws !== s || !api.active) return
      const wasOnline = api.connected
      clear()
      if (!retry || !api.auth.device) api.active = false
      if (wasOnline) dispatch('disconnect', 'transport close')
      else
        dispatch(
          'connect_error',
          Error('Connection closed. Check approval or request a fresh invitation.'),
        )
      if (api.active) reconnect = setTimeout(start, Math.min(15000, 1000 * 2 ** attempt++))
    }
  }
  queueMicrotask(start)
  return api
}
