import test from 'node:test'
import assert from 'node:assert/strict'
import { connectSecure } from '../shared/secure.js'
import WebSocket from 'ws'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { start, origin } from './host.js'
import { describe, validMedia, privateIP } from '../shared/media.js'
import { invitation, address, baseUrl } from '../shared/connection.js'
mkdirSync('.cache', { recursive: true })
async function login(h, auth, allow = true) {
  const pin = auth.token?.pin ?? auth.code?.split('.')[1]
  const secret = auth.token?.secret ?? crypto.getRandomValues(new Uint8Array(32))
  const s = connectSecure(
    'http://127.0.0.1:' + h.port,
    auth.token ? { device: auth.token.device } : { name: auth.name, code: auth.code },
    pin,
    async () => secret.slice(),
    (url) => new WebSocket(url, { origin }),
    false,
  )
  s.on('approval', (data) => h.approve(data.match, allow))
  s.on('paired', (data) => (s.token = { device: data.device, secret, pin }))
  s.on('sync', (d) => (s.info = d))
  s.on('account', (d) => (s.user = d))
  s.on('joined', (d) => (s.room = d))
  s.cmd = (type, data = {}) => s.timeout(2000).emitWithAck('action', { type, ...data })
  await Promise.race([
    once(s, 'account'),
    once(s, 'connect_error').then(([e]) => {
      s.close()
      throw e
    }),
  ])
  return s
}
test('media links and network scope', () => {
  for (const ip of ['0.0.0.0', '1.2.3.4', '127.1', 'foo', '192.168.1.300'])
    assert.equal(privateIP(ip), false)
  for (const ip of ['127.0.0.1', '10.0.0.5', '172.16.1.7', '192.168.1.2'])
    assert.equal(privateIP(ip), true)
  const m = describe('https://www.netflix.com/watch/8242424?trackId=4', 'Test')
  assert.equal(m.url, 'https://www.netflix.com/watch/8242424')
  assert.ok(validMedia(m))
  assert.equal(validMedia({ ...m, url: 'https://example.org/' }), false)
})
test('internet invitation, private pairing boundary, reconnect and shutdown', async (t) => {
  const h = await start()
  t.after(() => h.close())
  const endpoint = 'cinema.my-room.ts.net:8443'
  const remote = await h.guest(endpoint)
  const url = 'http://127.0.0.1:' + remote.port
  const status = await (await fetch(url + '/status')).json()
  assert.equal(status.service, 'Twinframe')
  assert.equal(status.guest, true)
  assert.equal((await fetch(url + '/join')).status, 200)
  assert.equal((await fetch(url + '/media/example')).status, 404)
  const auth = { name: 'Alice', code: h.bootstrap() }
  await assert.rejects(login(remote, auth), /invalid/)
  const a = await login(h, auth)
  await assert.rejects(login(remote, { token: a.token }), /revoked/)
  const link = await a.cmd('link')
  await assert.rejects(login(remote, { name: 'Alice', code: link.code }), /invalid/)
  await a.cmd('create', { name: 'Cinema' })
  const invite = await a.cmd('invite')
  assert.equal(invite.endpoint, endpoint)
  const text = invitation(endpoint, invite.code)
  assert.deepEqual(address(text), { endpoint, code: invite.code })
  assert.equal(invite.session, status.session)
  assert.equal(baseUrl(endpoint), 'https://' + endpoint)
  for (const wrong of [
    'cinema.example.com:8443',
    endpoint + '.example.com',
    'a@' + endpoint,
    '127.0.0.1:4288',
    'cinema.my-room.ts.net:80',
    'https://' + endpoint,
  ]) {
    assert.throws(() => address(text.replace(endpoint, wrong)))
  }
  const pair = { name: 'Bob', code: invite.code }
  await assert.rejects(login(h, pair), /invalid/)
  const b = await login(remote, pair)
  await assert.rejects(login(remote, pair), /expired/)
  await b.cmd('join', { id: a.room.id })
  assert.equal(b.user.library, undefined)
  await b.cmd('chat', { body: 'Hi' })
  b.close()
  const again = await login(remote, { token: b.token })
  await again.cmd('join', { id: a.room.id })
  assert.equal((await again.cmd('messages')).messages[0].body, 'Hi')
  const expired = await a.cmd('invite')
  const left = once(again, 'disconnect', { signal: AbortSignal.timeout(4000) })
  h.stopGuest()
  await left
  assert.equal((await a.cmd('invite')).endpoint, null)
  const reopened = await h.guest(endpoint)
  await assert.rejects(login(reopened, { name: 'Bob', code: expired.code }), /expired/)
  a.close()
})
test('Rust host preserves version 1 history and requires fresh device approval', async (t) => {
  const file = join(mkdtempSync(resolve('.cache', 'upgrade-')), 'fixture')
  mkdirSync(file + '-host')
  const db = new DatabaseSync(join(file + '-host', 'watchparty.db'))
  db.exec(readFileSync('src/schema.sql', 'utf8'))
  db.exec(`
    INSERT INTO users VALUES('u','Viewer',1);
    INSERT INTO rooms(id,name,owner) VALUES('r','Cinema','u');
    INSERT INTO members VALUES('r','u');
    INSERT INTO messages(room,uid,body,at) VALUES('r','u','Existing history',1);
  `)
  db.prepare('INSERT INTO devices VALUES(?,?,?,?)').run(
    'd',
    'u',
    createHash('sha256').update('test-device').digest('hex'),
    'Old profile',
  )
  const media = describe('https://www.netflix.com/watch/12345678', 'Fixture')
  db.prepare('UPDATE rooms SET current=?').run(
    JSON.stringify({ media, position: 132, playing: true, rate: 1 }),
  )
  db.close()
  const h = await start({ file })
  t.after(() => h.close())
  const viewer = await login(h, { code: h.bootstrap(), name: 'Viewer' })
  await viewer.cmd('join', { id: 'r' })
  assert.equal(viewer.info.state.position, 132)
  assert.equal(viewer.info.state.playing, false)
  assert.equal((await viewer.cmd('messages')).messages[0].body, 'Existing history')
  const clock = await viewer.cmd('clock', { rtt: 145 })
  assert.ok(Number.isFinite(clock.hostTime))
  await viewer.cmd('control', {
    playing: true,
    position: 132,
    rate: 1,
    key: media.key,
    schedule: true,
  })
  assert.ok(viewer.info.at - viewer.info.hostTime >= 250)
  assert.equal(viewer.info.peers[0].latency, 145)
})
test('multi-device history, control, buffering, membership and restart', async (t) => {
  const dir = mkdtempSync(resolve('.cache', 'test-')),
    file = join(dir, 'db')
  let h = await start({ port: 0, file })
  t.after(async () => h.close())
  const a = await login(h, { code: h.bootstrap(), name: 'Alice' })
  await a.cmd('create', { name: 'Test' })
  const id = a.room.id
  const bad = await a.cmd('invite')
  await a.cmd('cancel', bad)
  await assert.rejects(login(h, { ...bad, name: 'Bob' }), /expired/)
  const invite = await a.cmd('invite')
  const b = await login(h, { ...invite, name: 'Bob' })
  await assert.rejects(login(h, { ...invite, name: 'Bob' }), /expired/)
  await b.cmd('join', { id })
  const m = describe('https://www.youtube.com/watch?v=abcdefgh', 'Short')
  const state = { media: m, rate: 1, position: 35, playing: true }
  assert.ok((await b.cmd('source', state)).error)
  await a.cmd('source', state)
  await b.cmd('ready', { status: 'ad', key: m.key })
  await a.cmd('ready', { status: 'ready', key: m.key })
  assert.ok(a.info.held)
  await b.cmd('ready', { status: 'ready', key: m.key })
  assert.ok(!b.info.held)
  assert.ok((await b.cmd('control', { ...state, key: m.key })).error)
  await a.cmd('settings', { shared: true, wait: true })
  await b.cmd('control', { ...state, key: m.key, position: 42, playing: false })
  await a.cmd('transfer', { id: b.id })
  assert.equal(a.info.leader, b.id)
  await b.cmd('chat', { body: 'Remember this' })
  const link = await b.cmd('link')
  const c = await login(h, { ...link, name: 'Laptop' })
  assert.equal(c.user.id, b.user.id)
  await c.cmd('join', { id })
  assert.equal((await c.cmd('messages')).messages[0].body, 'Remember this')
  const disconnected = once(c, 'disconnect')
  await b.cmd('revoke', { id: c.user.device })
  await disconnected
  await assert.rejects(login(h, { token: c.token }), /revoked/)
  await a.cmd('remove', { id: b.user.id })
  assert.ok((await b.cmd('join', { id })).error)
  await h.close()
  h = await start({ port: 0, file })
  const restored = await login(h, { token: a.token })
  await restored.cmd('join', { id })
  assert.equal(restored.info.state.position, 42)
  assert.equal(restored.info.state.playing, false)
  assert.equal((await restored.cmd('messages')).messages[0].body, 'Remember this')
})
test('legacy folders stay offline and file playback keeps the filename private', async (t) => {
  const folder = mkdtempSync(resolve('.cache', 'library-'))
  writeFileSync(join(folder, 'test.mp4'), '0123456789')
  writeFileSync(join(folder, 'note.txt'), 'excluded')
  const h = await start({ port: 0, folder })
  t.after(() => h.close())
  const a = await login(h, { code: h.bootstrap(), name: 'Alice' })
  await a.cmd('create', { name: 'Test' })
  assert.equal(a.user.library, undefined)
  assert.equal((await fetch('http://127.0.0.1:' + h.port + '/media/example')).status, 404)
  const media = {
    site: 'file',
    key: 'file:1024-' + 'a'.repeat(64),
    title: 'Family holiday.mp4',
    url: '',
  }
  await a.cmd('source', { media, position: 0, rate: 1 })
  assert.equal(a.info.state.media.title, 'Local video')
  assert.equal(a.info.state.media.key, media.key)
})
test('desktop rejection consumes the invite and sign-out withdraws trust', async (t) => {
  const h = await start()
  t.after(() => h.close())
  const owner = await login(h, { name: 'Owner', code: h.bootstrap() })
  await owner.cmd('create', { name: 'Film' })
  const guest = { ...(await owner.cmd('invite')), name: 'Guest' }
  await assert.rejects(login(h, guest, false), /denied/)
  await assert.rejects(login(h, guest), /expired/)
  const snapshot = await h.security()
  assert.equal(snapshot.sessions.length, 1)
  assert.equal(snapshot.devices.length, 1)
  assert.equal(snapshot.pending.length, 0)
  assert.ok(!JSON.stringify(snapshot).includes(guest.code))
  const closed = once(owner, 'disconnect')
  h.signout()
  await closed
  await assert.rejects(login(h, { token: owner.token }), /revoked/)
})
test('owner settings, moderation, private playback, encrypted history, votes and live recovery', async (t) => {
  const file = join(mkdtempSync(resolve('.cache', 'privacy-')), 'db')
  const h = await start({ port: 0, file })
  t.after(() => h.close())
  const a = await login(h, { code: h.bootstrap(), name: 'Host' })
  await a.cmd('create', {
    name: 'Movie night',
    chat: false,
    reactions: false,
    shared: true,
    locked: true,
  })
  assert.equal(a.room.rules.chat, false)
  assert.equal(a.info.shared, true)
  assert.ok((await a.cmd('invite')).error)
  assert.ok((await a.cmd('react', { text: '🎉' })).error)
  await a.cmd('rules', { locked: false, chat: true, reactions: true })
  const b = await login(h, { ...(await a.cmd('invite')), name: 'Guest' })
  await b.cmd('join', { id: a.room.id })
  const db = new DatabaseSync(join(h.home, 'watchparty.db'), { readOnly: true })
  t.after(() => db.close())
  const row = (q) => db.prepare(q).get()
  assert.ok((await b.cmd('rules', { locked: true })).error)
  await a.cmd('mute', { id: b.user.id, on: true })
  assert.ok((await b.cmd('chat', { body: 'hello' })).error)
  await a.cmd('mute', { id: b.user.id, on: false })
  await b.cmd('profile', { name: 'Sam', avatar: 4, color: 2 })
  assert.equal(b.user.name, 'Sam')
  await a.cmd('rules', { slow: 15 })
  assert.deepEqual(await b.cmd('chat', { body: 'Only my group', spoiler: true }), {})
  assert.ok((await b.cmd('chat', { body: 'Too soon' })).error)
  assert.equal(row('select typeof(body) storage from messages').storage, 'blob')
  assert.equal((await a.cmd('messages')).messages[0].spoiler, true)
  // The previous eight management actions filled the host's five-second budget.
  await new Promise((r) => setTimeout(r, 5100))
  assert.deepEqual(await a.cmd('rules', { days: -1, slow: 0 }), {})
  assert.deepEqual(await b.cmd('chat', { body: 'No history' }), {})
  assert.equal((await a.cmd('messages')).messages.length, 0)
  assert.equal(row('select count(*) n from messages').n, 1)
  const media = describe('https://www.amazon.in/gp/video/detail/B000000001?x=abc', 'Movie')
  const key = media.key
  const state = { media, rate: 1, position: 23, playing: true, live: true }
  assert.deepEqual(await a.cmd('source', state), {})
  assert.equal(row('select current from rooms').current, null)
  assert.equal(row('select count(*) n from media').n, 0)
  assert.ok((await b.cmd('queue', { media })).error)
  await a.cmd('rules', { days: 7 })
  assert.equal(a.info.state, null)
  await a.cmd('queue', { media })
  await b.cmd('vote', { key, on: true })
  assert.equal(row('select count(*) n from votes').n, 1)
  await a.cmd('source', state)
  await a.cmd('ready', { key, status: 'ready' })
  await b.cmd('ready', { key, status: 'edition' })
  assert.equal(b.info.held, true)
  await a.cmd('sample', { key, drift: 0, position: 23, live: true, edge: 4 })
  await b.cmd('ready', { key, status: 'ready' })
  assert.equal(b.info.held, false)
  assert.equal(b.info.edge, 4)
  await b.cmd('sample', { key, drift: 30, position: 21, live: true, edge: 4.03 })
  await a.cmd('control', { key, rate: 1, position: 23, playing: false })
  assert.equal(row('select min(pos) n from progress').n, 21)
  const other = await a.cmd('invite')
  await a.cmd('rules', { locked: true })
  await assert.rejects(login(h, { ...other, name: 'Extra' }), /expired|invalid/)
})
test('room retention expires saved playback and chat but keeps a deliberate queue choice', async (t) => {
  const file = join(mkdtempSync(resolve('.cache', 'retention-')), 'db')
  let h = await start({ file, port: 0 })
  t.after(() => h.close())
  const a = await login(h, { code: h.bootstrap(), name: 'Viewer' })
  await a.cmd('create', { name: 'Series' })
  const media = describe('https://www.youtube.com/watch?v=abcdefgh', 'First')
  await a.cmd('source', { media, position: 42, rate: 1, playing: false })
  await a.cmd('queue', { media })
  await a.cmd('chat', { body: 'Old conversation' })
  await a.cmd('rules', { days: 1 })
  const path = join(h.home, 'watchparty.db')
  await h.close()
  const db = new DatabaseSync(path)
  assert.equal(db.prepare('SELECT count(*) n FROM messages').get().n, 1)
  db.exec('UPDATE messages SET at=1;UPDATE media SET watched=1')
  db.close()
  h = await start({ file, port: 0 })
  const check = new DatabaseSync(path, { readOnly: true })
  try {
    assert.equal(check.prepare('SELECT count(*) n FROM messages').get().n, 0)
    assert.equal(check.prepare('SELECT current FROM rooms').get().current, null)
    const entry = check.prepare('SELECT watched,position,queued FROM media').get()
    assert.equal(entry.watched, null)
    assert.equal(entry.position, null)
    assert.ok(entry.queued > 0)
  } finally {
    check.close()
  }
})
