// Design fixtures only. These providers have no adapter or grant in the packaged extension.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, validMedia, platform } from '../shared/media.js'
const manifest = JSON.parse(readFileSync('extension/public/manifest.json'))
const compare = (a, b) =>
  a.ad || b.ad
    ? 'wait'
    : a.id !== b.id
      ? 'choose matching item'
      : Math.abs(a.seconds - b.seconds) > 2
        ? 'different edition'
        : 'ready'
for (const [name, domain, a] of [
  ['Disney+', 'www.disneyplus.com', { id: 'show-s01e02', seconds: 1550 }],
  ['Spotify', 'open.spotify.com', { id: 'track-01', seconds: 181 }],
])
  test(name + ' offline planning cases only', () => {
    assert.equal(platform(domain), 'html5')
    assert.ok(!manifest.optional_host_permissions.includes('https://' + domain + '/*'))
    assert.equal(compare(a, { ...a, ad: true }), 'wait')
    assert.equal(compare(a, { ...a, id: 'another' }), 'choose matching item')
    assert.equal(compare(a, { ...a, seconds: a.seconds + 25 }), 'different edition')
    assert.equal(compare(a, { ...a }), 'ready')
  })
test('Prime Video canonical episode links on the existing exact hosts', () => {
  for (const h of [
    'www.amazon.in',
    'www.amazon.co.uk',
    'www.amazon.com',
    'www.primevideo.com',
    'primevideo.com',
  ]) {
    const amazon = h.includes('amazon')
    const canonical = 'https://' + h + (amazon ? '/gp/video/' : '/') + 'detail/B000000001'
    const page =
      'https://' +
      h +
      (amazon ? '/gp/video/' : '/region/eu/') +
      'detail/Show/B000000001/ref=s?play=1'
    const m = describe(page, 'Episode')
    assert.equal(m.url, canonical)
    assert.equal(m.site, 'prime')
    assert.ok(validMedia(m))
  }
})
