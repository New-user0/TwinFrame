// Run after tests/archives.js. Never copy a portable host directory to an artifact.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const dest = '.cache/github-assets'
const sums = readFileSync('release/SHA256SUMS.txt', 'utf8').split(/\r?\n/)
const published = []
mkdirSync('.cache', { recursive: true })
mkdirSync(dest)
for (const kind of ['Host', 'Extension', 'Chromium-Window', 'Firefox', 'Safari-Source']) {
  const name = 'Twinframe-' + kind + '.zip'
  const data = readFileSync(join('release', name))
  const line = createHash('sha256').update(data).digest('hex') + '  ' + name
  assert.ok(sums.includes(line), 'Run the package checks again for ' + name)
  writeFileSync(join(dest, name), data)
  published.push(line)
}
writeFileSync(join(dest, 'SHA256SUMS.txt'), published.join('\n') + '\n')
