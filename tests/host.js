import { spawn } from 'node:child_process'
import { resolve, join } from 'node:path'
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
export const origin = 'chrome-extension://kmcodejeophehoglponofcnalfimmakd'
export async function start({ folder = '', file, port = 0 } = {}) {
  mkdirSync('.cache', { recursive: true })
  const home = file ? file + '-host' : mkdtempSync(resolve('.cache', 'rust-host-'))
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, 'reelroom.json'), JSON.stringify({ host: '127.0.0.1', port, folder }))
  const child = spawn(resolve('target/release/Twinframe.exe'), ['--serve'], {
    env: { ...process.env, REELROOM_HOME: home },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let error = ''
  child.stderr.on('data', (b) => (error += b))
  const closed = once(child, 'close')
  const lines = createInterface({ input: child.stdout })
  let timer
  const result = await new Promise((accept, reject) => {
    timer = setTimeout(() => {
      child.kill()
      reject(Error('No startup response ' + error))
    }, 12000)
    closed.then(() => reject(Error('Host stopped ' + error)), reject)
    lines.on('line', (line) => {
      const match = line.match(/^127\.0\.0\.1:(\d+)\/(\S+)/)
      if (match) accept({ port: Number(match[1]), bootstrap: () => match[2] })
    })
  }).finally(() => clearTimeout(timer))
  const security = async () => {
    const next = once(lines, 'line', { signal: AbortSignal.timeout(5000) })
    child.stdin.write('security\n')
    return JSON.parse((await next)[0])
  }
  const approve = async (match, allow = true) => {
    const { pending } = await security()
    const item = pending.find((p) => p.id.slice(0, 8) === match)
    if (!item) throw Error('Awaiting approval failed')
    child.stdin.write((allow ? 'approve ' : 'deny ') + item.id + '\n')
  }
  return {
    ...result,
    security,
    approve,
    signout: () => child.stdin.write('signout\n'),
    guest: async (endpoint) => {
      const reply = once(lines, 'line', { signal: AbortSignal.timeout(5000) })
      child.stdin.write('guest ' + endpoint + '\n')
      const [line] = await reply
      return {
        security,
        approve,
        port: Number(line.match(/^Guest listener 127\.0\.0\.1:(\d+)$/)[1]),
      }
    },
    stopGuest: () => child.stdin.write('guest-off\n'),
    home,
    close: async () => {
      if (child.exitCode === null) child.stdin.end('quit\n')
      const [status] = await closed
      if (status) throw Error('Host exited ' + status + ' ' + error)
    },
  }
}
