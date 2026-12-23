// Run the real packaged extension with its original optional permissions and a new test profile.
import { chromium } from 'playwright'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import { origin } from './host.js'
const ext = resolve(process.argv[2] || 'dist')
mkdirSync('.cache', { recursive: true })
const profile = mkdtempSync(resolve('.cache', 'permissions-'))
const c = await chromium.launchPersistentContext(profile, {
  executablePath: process.env.CHROME_PATH,
  headless: true,
  args: ['--disable-extensions-except=' + ext, '--load-extension=' + ext],
})
try {
  await c.route(/^https?:/, (r) =>
    r.fulfill({ contentType: 'text/html', body: '<title>Example</title><video></video>' }),
  )
  const panel = c.pages()[0]
  await panel.goto(origin + '/index.html')
  await panel.getByPlaceholder('Display name').waitFor({ timeout: 8000 })
  const granted = await panel.evaluate(() => chrome.permissions.getAll())
  assert.deepEqual(granted.origins || [], [])
  const sidePanel = await panel.evaluate(() => !!chrome.runtime.getManifest().side_panel)
  assert.deepEqual(
    granted.permissions.sort(),
    sidePanel ? ['scripting', 'sidePanel', 'storage'] : ['scripting', 'storage'],
  )
  const tab = await c.newPage()
  for (const url of ['https://www.netflix.com/watch/12345678', 'https://unlisted.example.test/']) {
    await tab.goto(url)
    const info = await panel.evaluate(async () => {
      const list = await chrome.tabs.query({})
      const current = list.find((t) => t.active)
      return { readable: !!current?.url, active: !!current }
    })
    assert.ok(info.active)
    assert.equal(info.readable, false)
  }
  console.log('PASS fresh profile with no web origins granted. Unapproved tab URLs unavailable.')
} finally {
  await c.close()
}
