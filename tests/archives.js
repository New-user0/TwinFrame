import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

const base = JSON.parse(readFileSync('extension/public/manifest.json'))
const sums = readFileSync('release/SHA256SUMS.txt', 'utf8').trim().split(/\r?\n/)
for (const line of sums) {
  const [hash, file] = line.split('  ')
  const digest = createHash('sha256')
    .update(readFileSync(join('release', file)))
    .digest('hex')
  assert.equal(digest, hash)
}
const list = (zip) =>
  execFileSync('tar.exe', ['-tf', zip], { encoding: 'utf8' }).trim().split(/\r?\n/).sort()
const zip = (name) => resolve('release', 'Twinframe-' + name + '.zip')
const entries = list(zip('Extension'))
assert.deepEqual(
  list(zip('Host')),
  [
    'Twinframe.exe',
    'NOTICE.txt',
    'README.md',
    'Twinframe-0.7.md',
    'docs/setup.md',
    'docs/development.md',
    'docs/how-it-works.svg',
    'docs/studio.png',
    'docs/join.png',
    'docs/room.png',
    ...entries.map((p) => 'Extension/' + p),
  ].sort(),
)
assert.ok(entries.includes('companion.html'))
assert.equal(entries.filter((x) => x.endsWith('.gif')).length, 6)
for (const name of ['Extension', 'Chromium-Window', 'Firefox', 'Safari-Source']) {
  const file = zip(name)
  const assets = list(file)
  assert.deepEqual(assets, entries)
  for (const path of assets) {
    assert.ok(
      /^(?:stickers\/[0-5]\.gif|assets\/[\w-]+\.(?:js|css)|(?:call|companion|index|player)\.html|(?:content|worker)\.js|icon\d+\.png|NOTICE\.txt|manifest\.json)$/.test(
        path,
      ),
      path,
    )
  }
  const manifest = JSON.parse(execFileSync('tar.exe', ['-xOf', file, 'manifest.json']))
  assert.equal(manifest.version, base.version)
  assert.deepEqual(manifest.optional_host_permissions, base.optional_host_permissions)
  assert.equal(manifest.host_permissions, undefined)
  assert.equal(manifest.content_scripts, undefined)
  assert.equal(manifest.externally_connectable, undefined)
  assert.deepEqual(
    manifest.permissions,
    name === 'Extension' ? base.permissions : ['scripting', 'storage'],
  )
  if (['Firefox', 'Safari-Source'].includes(name)) {
    assert.deepEqual(manifest.background.scripts, ['worker.js'])
    assert.equal(manifest.key, undefined)
  } else assert.equal(manifest.background.service_worker, 'worker.js')
  console.log(
    'PASS',
    name,
    assets.length,
    'assets and',
    manifest.optional_host_permissions.length,
    'optional hosts',
  )
}
console.log('PASS checksums and host contents')
