import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  copyFileSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  statSync,
} from 'node:fs'
import { resolve, join, dirname } from 'node:path'
const stage = resolve('release', 'Reelroom') // Preserve the existing portable host's data path.
mkdirSync(stage, { recursive: true })
function notices(folder) {
  return readdirSync(folder)
    .filter((name) => /^(license|licence|copyright|notice)([-.]|$)/i.test(name))
    .map((name) => join(folder, name))
    .filter((f) => statSync(f).isFile())
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n')
}
const browser = ['react', 'react-dom', 'scheduler', 'lucide-react', 'tailwindcss']
const wasmCrates = JSON.parse(
  execFileSync(
    'cargo',
    [
      'metadata',
      '--locked',
      '--offline',
      '--format-version',
      '1',
      '--manifest-path',
      'secure/Cargo.toml',
      '--filter-platform',
      'wasm32-unknown-unknown',
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  ),
)
  .packages.filter((p) => p.source)
  .map((p) =>
    [p.name + ' ' + p.version, p.license, p.repository, notices(dirname(p.manifest_path))].join(
      '\n',
    ),
  )
writeFileSync(
  'dist/NOTICE.txt',
  browser
    .map((dep) => dep + '\n' + notices(join('node_modules', dep)))
    .concat(wasmCrates)
    .join('\n\n'),
)
const crates = JSON.parse(
  execFileSync(
    'cargo',
    [
      'metadata',
      '--locked',
      '--offline',
      '--format-version',
      '1',
      '--filter-platform',
      'x86_64-pc-windows-msvc',
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  ),
)
const terms = crates.packages
  .filter((p) => p.source)
  .map((p) =>
    [p.name + ' ' + p.version, p.license, p.repository, notices(dirname(p.manifest_path))].join(
      '\n',
    ),
  )
writeFileSync(join(stage, 'NOTICE.txt'), terms.join('\n\n'))
copyFileSync('target/release/Twinframe.exe', join(stage, 'Twinframe.exe'))
copyFileSync('README.md', join(stage, 'README.md'))
copyFileSync('Twinframe-0.7.md', join(stage, 'Twinframe-0.7.md'))
const guides = [
  'docs/setup.md',
  'docs/development.md',
  'docs/how-it-works.svg',
  'docs/studio.png',
  'docs/join.png',
  'docs/room.png',
]
mkdirSync(join(stage, 'docs'), { recursive: true })
for (const guide of guides) copyFileSync(guide, join(stage, guide))
function list(folder) {
  return readdirSync(folder, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? list(join(folder, e.name)).map((f) => e.name + '/' + f) : [e.name],
  )
}
// Allow-list the built assets. Never archive any live host configuration or database.
const assets = list('dist')
for (const asset of assets) {
  const target = join(stage, 'Extension', asset)
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(join('dist', asset), target)
}
for (const [name, root, entries] of [
  ['Extension', 'dist', assets],
  [
    'Host',
    stage,
    [
      'Twinframe.exe',
      'Twinframe-0.7.md',
      'README.md',
      ...guides,
      'NOTICE.txt',
      ...assets.map((a) => 'Extension/' + a),
    ],
  ],
])
  execFileSync(
    'tar.exe',
    ['-a', '-cf', resolve('release', 'Twinframe-' + name + '.zip'), '-C', root, ...entries],
    { stdio: 'inherit' },
  )
const variants = []
mkdirSync('.cache', { recursive: true })
for (const name of ['Chromium-Window', 'Firefox', 'Safari-Source']) {
  const dest = mkdtempSync(resolve('.cache', 'pack-'))
  const m = JSON.parse(readFileSync('dist/manifest.json'))
  delete m.side_panel
  m.permissions = m.permissions.filter((p) => p !== 'sidePanel')
  if (name !== 'Chromium-Window') {
    delete m.key
    delete m.minimum_chrome_version
    m.background = { scripts: ['worker.js'], persistent: false }
  }
  if (name === 'Firefox') {
    m.browser_specific_settings = {
      gecko: { id: 'twinframe@local.invalid', strict_min_version: '140.0' },
    }
    m.sidebar_action = {
      default_title: 'Twinframe',
      default_panel: 'index.html',
      open_at_install: false,
    }
  }
  for (const asset of assets) {
    const file = join(dest, asset)
    mkdirSync(dirname(file), { recursive: true })
    if (asset === 'manifest.json') writeFileSync(file, JSON.stringify(m, null, 2))
    else copyFileSync(join('dist', asset), file)
  }
  const archive = 'Twinframe-' + name + '.zip'
  execFileSync('tar.exe', ['-a', '-cf', resolve('release', archive), '-C', dest, ...assets])
  variants.push(archive)
}
const sums = [
  ...variants,
  'Twinframe-Extension.zip',
  'Twinframe-Host.zip',
  'Reelroom/Twinframe.exe',
].map(
  (name) =>
    createHash('sha256')
      .update(readFileSync(join('release', name)))
      .digest('hex') +
    '  ' +
    name,
)
writeFileSync('release/SHA256SUMS.txt', sums.join('\n') + '\n')
console.log('Rust host, bundled extension and separate guest archive ready in release/')
