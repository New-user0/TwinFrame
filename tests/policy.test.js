import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { siteOrigins, playableOrigin, validMedia, describe } from '../shared/media.js'
import { parsePacket, roomEvent, replyData } from '../shared/protocol.js'
import { address } from '../shared/connection.js'
const manifest = JSON.parse(readFileSync('extension/public/manifest.json'))
test('the distribution has an exact optional HTTPS list and no background website grants', () => {
  globalThis.chrome = { runtime: { getManifest: () => manifest } }
  try {
    assert.deepEqual(manifest.permissions.sort(), ['scripting', 'sidePanel', 'storage'].sort())
    assert.equal(manifest.host_permissions, undefined)
    assert.equal(manifest.content_scripts, undefined)
    assert.equal(siteOrigins().length, manifest.optional_host_permissions.length)
    assert.ok(siteOrigins().every((o) => o === new URL(o).origin && !o.includes('*')))
    assert.equal(
      playableOrigin('https://www.netflix.com/watch/12345678'),
      'https://www.netflix.com',
    )
    for (const url of [
      'https://www.netflix.com/browse',
      'https://www.amazon.in/cart',
      'https://video.example.test/',
      'file:///video.mp4',
      'http://www.youtube.com/watch?v=episode01',
    ])
      assert.equal(playableOrigin(url), '')
  } finally {
    delete globalThis.chrome
  }
})
test('bounded protocol accepts typed data and treats punctuation and markup as literal chat text', () => {
  const message = {
    id: 1,
    uid: 'one',
    name: 'Guest',
    body: "Sam's <movie> & popcorn",
    at: Date.now(),
  }
  assert.deepEqual(roomEvent(JSON.stringify(['message', message])), ['message', message])
  assert.deepEqual(replyData(JSON.stringify([{ messages: [message] }])), { messages: [message] })
  assert.throws(() => parsePacket(JSON.stringify('a'.repeat(20001))))
  assert.throws(() => address('a'.repeat(513)))
  assert.throws(() => roomEvent(JSON.stringify(['message', { ...message, body: 2 }])))
  assert.ok(
    validMedia(
      describe('https://www.sonyliv.com/shows/season-12345678/episode-12345679', 'Episode'),
    ),
  )
})
