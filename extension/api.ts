// Prefer the native Promise-based WebExtension namespace where available.
export const api: typeof chrome =
  (globalThis as typeof globalThis & { browser?: typeof chrome }).browser ?? globalThis.chrome
