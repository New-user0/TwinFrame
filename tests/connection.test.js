import assert from 'node:assert/strict'
import test from 'node:test'
import {
  address,
  joinLink,
  provider,
  chooseRoute,
  jitter,
  rank,
  driftText,
} from '../shared/connection.js'
const first = 'movie.fixture.ts.net:8443',
  second = 'cinema-room.trycloudflare.com'
const token = 't'.repeat(24) + '.' + 'p'.repeat(43),
  session = 's'.repeat(24)
const pair = { endpoint: first, code: token, alternate: second, session }

test('single-use guest links keep the token out of the HTTP path and validate both routes', () => {
  const link = joinLink(first, token, second, session)
  assert.deepEqual(address(link), pair)
  assert.equal(link.split('#')[0], 'https://' + first + '/join')
  assert.equal(provider(address(joinLink(second, token)).endpoint), 'Cloudflare')
  assert.equal(address(joinLink('127.0.0.1:4288', token)).code, token)
  assert.equal(address('TF2 ' + first + ' ' + token).endpoint, first)
  for (const input of [
    link.replace('https:', 'http:'),
    link.replace(first, 'trusted@' + first),
    link.replace(second, first),
    link.replace(second, '127.0.0.1:4288'),
    link.replace(second, second + '.example.org'),
    link.replace(token, 'short'),
    link + '?redirect=no',
    link + '/extra',
    link.replace(first, 'example.com'),
  ])
    assert.throws(() => address(input))
})
test('jitter and score favour consistent routes. Drift remains signed', () => {
  assert.equal(jitter([10]), null)
  assert.equal(jitter([10, 30, 25]), 13)
  assert.ok(rank([55, 55, 55]) < rank([40, 100, 40]))
  assert.match(driftText(-350), /behind/)
  assert.match(driftText(1120), /ahead/)
  assert.match(driftText(null), /Waiting/)
})
test('auto ignores failed or unrelated endpoints and never sends an invite in a probe', async (t) => {
  let calls = 0,
    good = first
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.ok(!url.includes(token))
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.credentials, 'omit')
    const host = new URL(url).host
    calls++
    if (host !== good && host === first) throw Error('offline')
    return Response.json({
      service: 'Twinframe',
      guest: true,
      session: host === good ? session : 'different',
    })
  })
  assert.equal((await chooseRoute(pair)).endpoint, first)
  good = second
  assert.equal((await chooseRoute(pair)).endpoint, second)
  good = ''
  await assert.rejects(chooseRoute(pair), /unavailable/)
  assert.ok(calls >= 12)
})
