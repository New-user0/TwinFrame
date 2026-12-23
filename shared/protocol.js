import { validMedia } from './media.js'

const text = (x, max) => typeof x === 'string' && x.length <= max
const id = (x) => text(x, 64) && x.length > 0
const obj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)
const named = (x) => obj(x) && id(x.id) && text(x.name, 64)
const list = (x, item, max = 4096) => Array.isArray(x) && x.length <= max && x.every(item)
const msg = (x) =>
  obj(x) &&
  Number.isSafeInteger(x.id) &&
  text(x.body, 2000) &&
  text(x.name, 64) &&
  id(x.uid) &&
  Number.isSafeInteger(x.at)
function playback(x) {
  return (
    x === null ||
    (obj(x) &&
      validMedia(x.media) &&
      Number.isFinite(x.position) &&
      x.position >= 0 &&
      x.position <= 1e8 &&
      Number.isFinite(x.rate) &&
      x.rate >= 0.1 &&
      x.rate <= 16 &&
      typeof x.playing === 'boolean')
  )
}
function check(ok) {
  if (!ok) throw Error('Invalid Twinframe message')
}
// The caller enforces a byte cap before decoding. Limit nesting, collection sizes
// and keys before passing any object to the UI, cache or player.
export function parsePacket(raw) {
  const result = JSON.parse(raw)
  let left = 60000
  function visit(x, depth) {
    check(--left >= 0 && depth <= 8)
    if (typeof x === 'string') check(x.length <= 20000)
    else if (typeof x === 'number') check(Number.isFinite(x))
    else if (Array.isArray(x)) {
      check(x.length <= 4096)
      for (const y of x) visit(y, depth + 1)
    } else if (obj(x)) {
      const keys = Object.keys(x)
      check(keys.length <= 64)
      for (const k of keys) {
        check(k.length <= 48 && !['__proto__', 'constructor', 'prototype'].includes(k))
        visit(x[k], depth + 1)
      }
    }
  }
  visit(result, 0)
  return result
}
export function roomEvent(raw) {
  const packet = parsePacket(raw)
  check(Array.isArray(packet) && packet.length === 2)
  const [kind, v] = packet
  switch (kind) {
    case 'paired':
      check(obj(v) && id(v.device) && (v.room == null || id(v.room)))
      break
    case 'account':
      check(
        named(v) &&
          id(v.device) &&
          list(v.rooms, named) &&
          list(v.devices, (d) => obj(d) && id(d.id) && text(d.label, 64)),
      )
      break
    case 'joined':
      check(named(v) && id(v.owner) && list(v.roster, named))
      if (v.rules !== undefined)
        check(
          obj(v.rules) &&
            list(v.rules.muted, id) &&
            ['locked', 'chat', 'reactions'].every((k) => typeof v.rules[k] === 'boolean') &&
            [-1, 0, 1, 7, 30].includes(v.rules.days) &&
            [0, 5, 15, 30].includes(v.rules.slow),
        )
      break
    case 'left':
      check(v === null)
      break
    case 'shelf':
      check(
        obj(v) &&
          list(
            v.queue,
            (item) => validMedia(item) && (item.votes === undefined || list(item.votes, id, 128)),
          ) &&
          list(v.history, validMedia),
      )
      break
    case 'invitation':
      check(obj(v) && id(v.tag) && text(v.name, 64) && text(v.status, 32))
      break
    case 'activity':
      check(
        obj(v) &&
          ['event', 'reaction', 'typing'].includes(v.kind) &&
          text(v.name, 64) &&
          text(v.text, 64),
      )
      break
    case 'message':
      check(msg(v))
      break
    case 'signal':
      check(
        obj(v) &&
          id(v.from) &&
          obj(v.data) &&
          ['offer', 'answer'].includes(v.data.type) &&
          text(v.data.sdp, 20000),
      )
      break
    case 'sync':
      check(
        obj(v) &&
          id(v.id) &&
          id(v.leader) &&
          playback(v.state) &&
          (v.edge == null || Number.isFinite(v.edge)) &&
          list(
            v.peers,
            (p) =>
              named(p) &&
              id(p.uid) &&
              text(p.status, 16) &&
              text(p.route, 32) &&
              typeof p.call === 'boolean',
            64,
          ) &&
          Number.isFinite(v.at) &&
          Number.isFinite(v.hostTime) &&
          ['wait', 'shared', 'held'].every((k) => typeof v[k] === 'boolean'),
      )
      break
    default:
      throw Error('Unknown room event')
  }
  return packet
}
export function replyData(raw) {
  const data = parsePacket(raw)
  check(Array.isArray(data) && data.length === 1 && obj(data[0]))
  const x = data[0]
  if ('messages' in x) check(list(x.messages, msg, 200))
  if ('error' in x) check(text(x.error, 1024))
  return x
}
