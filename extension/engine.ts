import bytes from './wasm.generated.js'
// Bundled bytes keep the content script independent of page URLs and network fetches.
const module = new WebAssembly.Module(Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0)))
export const engine = new WebAssembly.Instance(module).exports as {
  reset(): void
  quality(rtt: number, jitter: number): number
  player_command(delta: number, running: number, paused: number): number
  step_button(delta: number): number
  measure(sent: number, received: number, host: number): number
  local_time(at: number, host: number, arrival: number, offset: number): number
  project(position: number, rate: number, elapsed: number): number
  correction(delta: number, rate: number, playing: number, soft: number): number
}
