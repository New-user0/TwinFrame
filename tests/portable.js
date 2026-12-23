import { mkdtempSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'

mkdirSync('.cache', { recursive: true })
const path = mkdtempSync(resolve('.cache', 'host test '))
const zip = resolve('release/Twinframe-Host.zip')
const extension = join(path, 'extension-build')
mkdirSync(extension)
execFileSync('tar.exe', ['-xf', resolve('release/Twinframe-Extension.zip'), '-C', extension])
for (const entry of [
  'manifest.json',
  'worker.js',
  'content.js',
  'player.html',
  'index.html',
  'call.html',
])
  assert.ok(existsSync(join(extension, entry)))
execFileSync('tar.exe', ['-xf', zip, '-C', path])
const exe = join(path, 'Twinframe.exe')
assert.ok(existsSync(join(path, 'Extension', 'manifest.json')))
for (const name of ['node_modules', 'runtime', 'data', 'server'])
  assert.ok(!existsSync(join(path, name)))
const run = (...args) =>
  execFileSync(exe, args, {
    cwd: path,
    env: { ...process.env, PATH: process.env.WINDIR + '\\System32', REELROOM_HOME: join(path, 'data') },
    input: 'quit\n',
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
  })
const socket = createServer().listen(0, '127.0.0.1')
await once(socket, 'listening')
const port = socket.address().port
socket.close()
assert.ok(!existsSync(join(path, 'data')))
mkdirSync(join(path, 'data'))
writeFileSync(join(path, 'data', 'reelroom.json'), JSON.stringify({ host: '127.0.0.1', port }))
assert.match(run('--serve'), /Private host pairing code/)
const snapshot = join(path, 'test snapshot.db')
run('backup', snapshot)
const dbFile = join(path, 'data', 'watchparty.db')
const old = new DatabaseSync(dbFile)
old.exec("INSERT INTO users VALUES('1','After backup',0)")
old.close()
run('restore', snapshot)
const check = new DatabaseSync(dbFile)
assert.equal(check.prepare('SELECT COUNT(*) AS n FROM users').get().n, 0)
check.close()
console.log('PASS extracted Windows host startup, clean shutdown, SQLite backup and restore')
