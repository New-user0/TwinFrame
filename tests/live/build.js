import '../../scripts/wasm.js'
import { build } from 'esbuild'
import { mkdirSync, copyFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
const dir = 'release/LiveCheck'
mkdirSync(dir, { recursive: true })
// A muted, entirely synthetic reference clock. No frames from the website are read.
execFileSync(createRequire(import.meta.url)('@ffmpeg-installer/ffmpeg').path, [
  '-loglevel',
  'error',
  '-y',
  '-f',
  'lavfi',
  '-i',
  'color=c=0x272231:size=192x108:rate=12',
  '-t',
  '60',
  '-c:v',
  'libvpx',
  '-g',
  '12',
  '-threads',
  '2',
  dir + '/reference.webm',
])
for (const name of ['manifest.json', 'open.js', 'check.html'])
  copyFileSync('tests/live/' + name, dir + '/' + name)
await build({
  entryPoints: ['tests/live/probe.js', 'tests/live/check.js'],
  bundle: true,
  target: 'chrome120',
  outdir: dir,
  format: 'iife',
})
