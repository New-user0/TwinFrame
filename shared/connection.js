import { parsePacket } from './protocol.js'
import { privateIP } from './media.js'
const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
const tailscale = new RegExp('^' + label + '\\.' + label + '\\.ts\\.net:8443$')
const cloudflare = new RegExp('^' + label + '\\.trycloudflare\\.com$')
export function provider(endpoint) {
  if (tailscale.test(endpoint)) return 'Tailscale'
  if (cloudflare.test(endpoint)) return 'Cloudflare'
  return 'Private'
}
export const internet = (endpoint) =>
  typeof endpoint === 'string' && provider(endpoint) !== 'Private'
export function baseUrl(endpoint) {
  if (internet(endpoint)) return 'https://' + endpoint
  const [host, port, ...rest] = endpoint.split(':')
  if (!rest.length && privateIP(host) && /^\d{1,5}$/.test(port) && +port >= 1 && +port <= 65535)
    return 'http://' + endpoint
  throw Error('Invalid Twinframe address')
}
// Device pairing is always copy-only. Guest links keep the invitation out of HTTP request logs.
export function invitation(endpoint, code) {
  return internet(endpoint) ? 'TF2 ' + endpoint + ' ' + code : endpoint + '/' + code
}
const credential = /^[a-zA-Z0-9_-]{24}\.[a-zA-Z0-9_-]{43}$/
const id = /^[a-zA-Z0-9_-]{24}$/
export function joinLink(endpoint, code, alternate, session) {
  const link = baseUrl(endpoint) + '/join#tf2/' + code
  if (!alternate) return link
  if (
    !internet(endpoint) ||
    !internet(alternate) ||
    provider(endpoint) === provider(alternate) ||
    !id.test(session)
  )
    throw Error('Invalid alternate route')
  return link + '/' + alternate + '/' + session
}
export function address(str) {
  if (typeof str !== 'string' || str.length > 512)
    throw Error('Paste a Twinframe invitation of up to 512 characters')
  const input = str.trim()
  if (/^https?:\/\//.test(input)) {
    const u = new URL(input)
    const [tag, code, alternate, session] = u.hash.split('/')
    if (
      tag !== '#tf2' ||
      !credential.test(code || '') ||
      joinLink(u.host, code, alternate, session) !== input
    )
      throw Error('Invalid watch party link')
    return { endpoint: u.host, code, alternate, session }
  }
  const guest = /^TF2\s+(\S+)\s+(\S+)$/.exec(input)
  if (guest && internet(guest[1]) && credential.test(guest[2]))
    return { endpoint: guest[1], code: guest[2] }
  const [endpoint, code, ...rest] = input.split('/')
  if (!code || rest.length || internet(endpoint) || !credential.test(code))
    throw Error('Paste the full invite link or private code')
  baseUrl(endpoint)
  return { endpoint, code }
}

export const qualityNames = ['Measuring', 'Weak', 'Fair', 'Good']
export function driftText(ms) {
  if (ms == null) return 'Waiting for player'
  if (Math.abs(ms) < 50) return 'In sync · ' + Math.abs(ms) + ' ms'
  return (
    (Math.abs(ms) >= 1000 ? (Math.abs(ms) / 1000).toFixed(2) + ' s' : Math.abs(ms) + ' ms') +
    (ms > 0 ? ' ahead' : ' behind')
  )
}
// Mean absolute change between consecutive round trips in the current window.
export function jitter(readings) {
  if (readings.length < 2) return null
  return Math.round(
    readings.slice(1).reduce((s, n, i) => s + Math.abs(n - readings[i]), 0) / (readings.length - 1),
  )
}
export function rank(readings) {
  if (readings.length < 2) return Infinity
  return [...readings].sort((a, b) => a - b)[Math.floor(readings.length / 2)] + jitter(readings)
}
async function probe(endpoint, session, auto) {
  const times = []
  const until = AbortSignal.timeout(auto ? 4800 : 12000)
  for (let i = 0; i < (auto ? 4 : 1); i++) {
    const start = performance.now()
    const res = await fetch(baseUrl(endpoint) + '/status', {
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal: until,
      referrerPolicy: 'no-referrer',
    })
    const reader = res.body?.getReader()
    if (!reader) throw Error('Empty status')
    const bytes = new Uint8Array(2048)
    let size = 0
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        if (value.length > bytes.length - size) throw Error('Unexpected status size')
        bytes.set(value, size)
        size += value.length
      }
    } finally {
      await reader.cancel()
    }
    const info = parsePacket(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)),
    )
    if (
      !res.ok ||
      info.service !== 'Twinframe' ||
      (internet(endpoint) && info.guest !== true) ||
      (session && info.session !== session)
    )
      throw Error('Host mismatch')
    if (i > 0) times.push(Math.round(performance.now() - start))
  }
  return { endpoint, score: auto ? rank(times) : 0 }
}
export async function chooseRoute(invite, check = false) {
  const { endpoint, alternate, session } = invite
  if (!alternate && !check) return { endpoint }
  const trials = await Promise.all(
    [endpoint, alternate]
      .filter(Boolean)
      .map((x) => probe(x, session, !!alternate).catch(() => null)),
  )
  const results = trials.filter(Boolean).sort((a, b) => a.score - b.score)
  if (!results.length)
    throw Error(
      internet(endpoint)
        ? 'Host unavailable. Ask for a fresh link with internet access on.'
        : 'Check the host address or ask for an internet invite.',
    )
  return { endpoint: results[0].endpoint, results: alternate ? results : undefined }
}
