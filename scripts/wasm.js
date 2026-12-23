import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
mkdirSync('target', { recursive: true })
const output = 'target/reelroom.wasm'
execFileSync(
  'rustc',
  [
    '--edition=2021',
    '--crate-type=cdylib',
    '--target=wasm32-unknown-unknown',
    '-C',
    'opt-level=z',
    '-C',
    'panic=abort',
    '-C',
    'strip=symbols',
    'src/sync.rs',
    '-o',
    output,
  ],
  { stdio: 'inherit' },
)
const wasm = readFileSync(output)
new WebAssembly.Module(wasm)
writeFileSync('extension/wasm.generated.js', "export default '" + wasm.toString('base64') + "'\n")
console.log('Rust sync module', wasm.length, 'bytes')
execFileSync(
  'cargo',
  [
    'build',
    '--manifest-path',
    'secure/Cargo.toml',
    '--locked',
    '--release',
    '--target',
    'wasm32-unknown-unknown',
  ],
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS: '--cfg getrandom_backend="custom"',
    },
  },
)
const transport = readFileSync(
  'secure/target/wasm32-unknown-unknown/release/twinframe_channel.wasm',
)
new WebAssembly.Module(transport)
writeFileSync(
  'shared/channel.generated.js',
  "export default '" + transport.toString('base64') + "'\n",
)
