// Test the checker with synthetic videos only. No account or persistent browser data is needed.
import { chromium } from 'playwright'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'
import './build.js'
import { installNetflixControls } from '../netflix-fixture.js'
const dir = mkdtempSync(resolve('.cache', 'check-'))
const file = join(dir, 'sample.webm')
execFileSync(createRequire(import.meta.url)('@ffmpeg-installer/ffmpeg').path, [
  '-loglevel',
  'error',
  '-f',
  'lavfi',
  '-i',
  'color=c=navy:size=320x180:rate=12',
  '-t',
  '120',
  '-c:v',
  'libvpx',
  '-threads',
  '2',
  file,
])
const ext = resolve('release/LiveCheck')
const exe = [
  process.env.CHROME_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  chromium.executablePath(),
  process.env.LOCALAPPDATA + '/ms-playwright/chromium-1234/chrome-win64/chrome.exe',
].find((f) => f && existsSync(f))
const context = await chromium.launchPersistentContext(join(dir, 'test'), {
  headless: true,
  executablePath: exe,
  args: ['--disable-extensions-except=' + ext, '--load-extension=' + ext],
})
console.log('Synthetic checker preflight', exe)
try {
  await context.route(/^https:/, (r) =>
    r.fulfill({
      contentType: 'text/html',
      body:
        '<video width="320" controls muted src="data:video/webm;base64,' +
        readFileSync(file).toString('base64') +
        '"></video>',
    }),
  )
  const worker =
    context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker', { timeout: 5000 }))
  const check = await context.newPage()
  check.on('pageerror', (e) => console.log(e.message))
  await check.goto(new URL('check.html', worker.url()).href)
  for (const url of [
    'https://www.netflix.com/watch/12345678',
    'https://www.hotstar.com/in/shows/series/11111111/12345678/watch',
  ]) {
    const p = await context.newPage()
    await p.goto(url)
    await p.waitForFunction(() => document.querySelector('video').readyState > 1)
    await p.evaluate(
      (at) => {
        document.querySelector('video').currentTime = at
      },
      url.includes('netflix') ? 38 : 55,
    )
    await p.waitForFunction(() => !document.querySelector('video').seeking)
    if (url.includes('netflix')) {
      // Simulate a player that moves the playhead but consumes the completion event.
      await p.evaluate(() => {
        document.addEventListener('seeked', (e) => e.stopImmediatePropagation(), {
          capture: true,
          once: true,
        })
      })
    }
  }
  const extra = await context.newPage()
  await extra.goto('https://www.netflix.com/browse')
  await check.click('#netflix-sync')
  await check.waitForFunction(() =>
    document.getElementById('netflix').textContent.includes('Close extra tabs'),
  )
  console.log('PASS  Rejected duplicate Netflix tabs before playback')
  await extra.close()
  await check.bringToFront()
  const page = context.pages().find((p) => p.url().startsWith('https://www.netflix.com/watch/'))
  await page.evaluate(() => {
    const video = document.querySelector('video')
    window.commands = 0
    for (const name of ['play', 'pause', 'seeking'])
      video.addEventListener(name, () => window.commands++)
    const error = document.createElement('div')
    error.id = 'interruption'
    error.textContent = 'Pardon the interruption. Error Code D7375'
    document.body.append(error)
  })
  for (const selector of ['#status', '#netflix-sync']) {
    await check.click(selector)
    await check.waitForFunction(() =>
      document.getElementById('netflix').textContent.includes('No playback commands sent.'),
    )
    const report = await check.locator('#netflix').innerText()
    assert.match(report, /Netflix interruption D7375/)
    assert.doesNotMatch(report, /PASS/)
    assert.equal(await page.evaluate(() => window.commands), 0)
    assert.equal(await check.evaluate(() => document.hidden), false)
  }
  console.log('PASS  D7375 stopped testing before playback commands or tab switching')
  await page.evaluate(() => {
    document.getElementById('interruption').remove()
    const v = document.querySelector('video')
    v.style.display = 'none'
    setTimeout(() => {
      v.style.display = 'block'
    }, 1400)
  })
  await check.click('#status')
  await check.waitForFunction(() =>
    document.getElementById('netflix').textContent.includes('PASS  Netflix video ready, paused'),
  )
  assert.equal(await page.evaluate(() => window.commands), 0)
  console.log('PASS  Delayed player detected without changing playback')
  await page.evaluate(() => document.querySelector('video').play())
  await check.click('#status')
  await check.waitForFunction(() =>
    document.getElementById('netflix').textContent.includes('PASS  Playback is advancing.'),
  )
  assert.equal(await page.evaluate(() => window.commands), 1)
  await page.evaluate(() => document.querySelector('video').pause())
  console.log('PASS  Read-only playback progress check')
  await check.click('#netflix-sync')
  await check.waitForFunction(() =>
    document.getElementById('netflix').innerText.includes('Play/pause button unavailable'),
  )
  assert.equal(await page.evaluate(() => window.commands), 2)
  console.log('PASS  Missing Netflix controls stop the check without a direct seek')
  // A script injection that never resolves used to leave the second panel blank
  // and all of Live Check's buttons permanently disabled.
  await check.evaluate(() => {
    window.executeCheck = chrome.scripting.executeScript
    chrome.scripting.executeScript = () => new Promise(() => {})
  })
  await check.click('#hotstar-sync')
  await check.waitForFunction(() =>
    document.getElementById('hotstar').innerText.includes('Connecting to JioHotstar'),
  )
  await check.waitForFunction(
    () => document.getElementById('hotstar').innerText.includes('Finished'),
    null,
    { timeout: 12000 },
  )
  const stalled = await check.locator('#hotstar').innerText()
  assert.match(stalled, /Loading the player check timed out/)
  assert.match(stalled, /No playback commands sent/)
  assert.equal(await check.locator('button:disabled').count(), 0)
  console.log('PASS  Stalled JioHotstar startup reports a timeout and unlocks the checker')
  // Simulate a sleeping tab by releasing the pending connection only when
  // the checker selects that tab. No second script injection should be needed.
  await check.evaluate(() => {
    chrome.scripting.executeScript = async (args) => {
      const tab = await chrome.tabs.get(args.target.tabId)
      if (tab.url.includes('hotstar.com') && !tab.active) {
        await new Promise((resolve) => {
          const handle = ({ tabId }) => {
            if (tabId !== tab.id) return
            chrome.tabs.onActivated.removeListener(handle)
            resolve()
          }
          chrome.tabs.onActivated.addListener(handle)
        })
      }
      return window.executeCheck(args)
    }
  })
  await check.click('#hotstar-sync')
  await check.waitForFunction(
    () => document.getElementById('hotstar').innerText.includes('Finished'),
    null,
    { timeout: 30000 },
  )
  const awake = await check.locator('#hotstar').innerText()
  console.log(awake)
  assert.match(awake, /Waking the JioHotstar tab/)
  assert.match(awake, /PASS  Restored episode position and pause state/)
  assert.doesNotMatch(awake, /INCOMPLETE|FAIL/)
  assert.ok(await check.evaluate(async () => (await chrome.tabs.getCurrent()).active))
  await check.evaluate(() => {
    chrome.scripting.executeScript = window.executeCheck
  })
  console.log('PASS  JioHotstar startup recovered on focus and returned to Live Check')
  await page.evaluate(installNetflixControls)
  // Netflix's nominal forward step moved 8.76 seconds in the signed-in test.
  await page.evaluate(() => {
    window.forwardSeconds = 8.76
    window.stuckRewind = true
  })
  await check.click('#both')
  await check.waitForFunction(
    () => document.getElementById('hotstar').innerText.includes('Finished'),
    null,
    { timeout: 65000 },
  )
  for (const id of ['netflix', 'hotstar']) {
    const result = await check.locator('#' + id).innerText()
    console.log(id, result)
    assert.doesNotMatch(result, /CHECK|INCOMPLETE|SKIP|FAIL/)
    assert.match(result, /PASS  Local guest drift/)
    if (id === 'netflix') {
      assert.match(result, /Detected seek from the settled playback position/)
      assert.match(result, /Leader moved 8\.76 s/)
      assert.match(result, /Netflix rewind button missed by .* tried Netflix timeline/)
    }
    for (const action of ['seek', 'play', 'pause']) {
      assert.ok(result.includes('PASS  Local guest follows ' + action))
      assert.ok(result.includes('PASS  Episode follows incoming ' + action))
    }
    assert.match(result, /Restored episode position and pause state/)
  }
  const actions = await page.evaluate(() => window.uiActions)
  const playback = ['play', 'pause', 'play', 'pause']
  assert.deepEqual(actions, [...playback, 'forward', 'back', 'timeline'])
  console.log('PASS  All Netflix checks and restoration used player controls', actions)
  // The reported +10.35 s includes play time. An incoming rewind should return
  // to the saved start even when a timeline click would do nothing.
  await page.evaluate(() => {
    window.uiActions = []
    window.stuckRewind = false
    window.forwardTarget = document.querySelector('video').currentTime + 10.35
    window.originalTimeline = document.querySelector('.scrubber-bar').onclick
    document.querySelector('.scrubber-bar').onclick = () => window.uiActions.push('ignored timeline')
  })
  await check.click('#netflix-sync')
  await check.waitForFunction(
    () => document.getElementById('netflix').innerText.includes('Finished'),
    null,
    { timeout: 35000 },
  )
  const direct = await check.locator('#netflix').innerText()
  console.log(direct)
  assert.match(direct, /Incoming seek back 10\.35 s to the original position/)
  assert.match(direct, /PASS  Episode follows incoming seek/)
  assert.match(direct, /Return error 0\.35 s/)
  assert.match(direct, /PASS  Restored episode position and pause state/)
  assert.deepEqual(await page.evaluate(() => window.uiActions), [...playback, 'forward', 'back'])
  console.log('PASS  One rewind restored the reported 10.35-second offset without a timeline click')
  await page.evaluate(() => {
    window.uiActions = []
    window.forwardTarget = undefined
    window.forwardSeconds = 8.35
    window.backTarget = document.querySelector('video').currentTime
  })
  await check.click('#netflix-sync')
  await check.waitForFunction(
    () => document.getElementById('netflix').innerText.includes('Finished'),
    null,
    { timeout: 35000 },
  )
  const restored = await check.locator('#netflix').innerText()
  console.log(restored)
  assert.match(restored, /Leader moved 8\.35 s/)
  assert.match(restored, /PASS  Episode follows incoming seek/)
  assert.match(restored, /Return error 0\.00 s/)
  assert.match(restored, /PASS  Restored episode position and pause state/)
  assert.deepEqual(await page.evaluate(() => window.uiActions), [...playback, 'forward', 'back'])
  console.log('PASS  The 8.35-second step and return to the original position agree with the guest')
  // A rewind emits seeked but leaves the clock unchanged. The timeline
  // accepts a press only when the release comes in a later task.
  await page.evaluate(() => {
    window.uiActions = []
    window.stuckRewind = true
    window.backTarget = undefined
    window.forwardTarget = document.querySelector('video').currentTime + 13.36
    const bar = document.querySelector('.scrubber-bar')
    let pressedAt
    bar.onmousedown = () => {
      pressedAt = performance.now()
    }
    bar.onmouseup = () => {
      window.hold = performance.now() - pressedAt
    }
    bar.onclick = (e) => {
      if (window.hold >= 70) window.originalTimeline(e)
      else window.uiActions.push('ignored timeline')
    }
  })
  await check.click('#netflix-seek')
  await check.waitForFunction(
    () => document.getElementById('netflix').innerText.includes('Finished'),
    null,
    { timeout: 30000 },
  )
  const focused = await check.locator('#netflix').innerText()
  console.log(focused)
  assert.match(focused, /Selecting Netflix until the seek check finishes/)
  assert.match(focused, /PASS  Episode follows incoming seek/)
  assert.match(
    focused,
    /foreground, paused, Netflix rewind button missed by 13\.36 s, tried Netflix timeline/,
  )
  assert.match(focused, /PASS  Restored episode position and pause state/)
  assert.deepEqual(await page.evaluate(() => window.uiActions), ['forward', 'back', 'timeline'])
  assert.ok(await check.evaluate(async () => (await chrome.tabs.getCurrent()).active))
  console.log(
    'PASS  Foreground seek-only test recovered a 13.36-second miss and returned to the checker',
  )
  // Hide the controls after forward. Only movement on the overlay can bring
  // them back, and they stay hidden beyond the former 350 ms retry.
  await page.evaluate(() => {
    const v = document.querySelector('video')
    const wrap = document.createElement('div')
    wrap.className = 'watch-video'
    wrap.style.position = 'relative'
    v.before(wrap)
    wrap.append(v)
    const overlay = document.createElement('div')
    overlay.style.cssText = 'position:absolute;inset:0;width:320px;height:180px'
    wrap.append(overlay)
    const forward = document.querySelector('[data-uia="control-forward10"]')
    const controls = forward.parentElement
    wrap.append(controls)
    window.uiActions = []
    window.stuckRewind = false
    window.backTarget = v.currentTime
    window.forwardTarget = v.currentTime + 12.24
    const original = forward.onclick
    let moves = 0,
      lastX
    forward.onclick = () => {
      original()
      controls.hidden = true
      moves = 0
      lastX = undefined
    }
    overlay.onmousemove = (e) => {
      if (!controls.hidden || lastX === e.clientX || window.keepHidden) return
      lastX = e.clientX
      if (++moves === 3)
        setTimeout(() => {
          controls.hidden = false
        }, 900)
    }
    window.restoreControls = () => {
      forward.onclick = original
      controls.hidden = false
      overlay.remove()
    }
  })
  await check.click('#netflix-seek')
  await check.waitForFunction(
    () => document.getElementById('netflix').innerText.includes('Finished'),
    null,
    { timeout: 30000 },
  )
  const delayed = await check.locator('#netflix').innerText()
  console.log(delayed)
  assert.match(delayed, /Netflix rewind button \(controls returned after/)
  assert.match(delayed, /PASS  Episode follows incoming seek/)
  assert.match(delayed, /PASS  Restored episode position and pause state/)
  assert.deepEqual(await page.evaluate(() => window.uiActions), ['forward', 'back'])
  console.log('PASS  Late controls restored the 12.24-second offset with one rewind')
  await page.evaluate(() => {
    window.uiActions = []
    window.keepHidden = true
  })
  await check.click('#netflix-seek')
  const prompt = page.getByText('Move your mouse over the video', { exact: false })
  await prompt.waitFor({ state: 'visible', timeout: 20000 })
  await check.waitForFunction(
    () => document.getElementById('netflix').innerText.includes('Finished'),
    null,
    { timeout: 30000 },
  )
  const unavailable = await check.locator('#netflix').innerText()
  assert.match(unavailable, /No return seek was sent/)
  assert.doesNotMatch(unavailable, /PASS  Episode follows incoming seek|PASS  Restored/)
  assert.deepEqual(await page.evaluate(() => window.uiActions), ['forward'])
  assert.equal(await prompt.count(), 0)
  await page.evaluate(() => {
    window.restoreControls()
    document.querySelector('[data-uia="control-back10"]').click()
  })
  console.log('PASS  Hidden controls prompted for mouse movement, timed out and removed the hint')
  // A failed correction must stop instead of looping through the same buttons again.
  await page.evaluate(() => {
    window.uiActions = []
    window.stuckRewind = true
    window.backTarget = undefined
    window.forwardTarget = undefined
    window.forwardSeconds = 9.42
    document.querySelector('.scrubber-bar').onclick = () => window.uiActions.push('ignored timeline')
  })
  await check.click('#netflix-sync')
  await check.waitForFunction(
    () =>
      document.getElementById('netflix').innerText.includes('INCOMPLETE') &&
      document.getElementById('netflix').innerText.includes('Finished'),
    null,
    { timeout: 35000 },
  )
  const missed = await check.locator('#netflix').innerText()
  assert.match(missed, /Leader moved 9\.42 s/)
  assert.match(missed, /PASS  Episode follows incoming pause/)
  assert.match(missed, /PASS  Local guest follows seek/)
  assert.match(missed, /No repeat of the failed seek/)
  assert.match(missed, /reported a completed seek but the playhead stayed put/)
  assert.ok(await check.evaluate(async () => (await chrome.tabs.getCurrent()).active))
  assert.doesNotMatch(missed, /PASS  Episode follows incoming seek|PASS  Restored/)
  assert.deepEqual(await page.evaluate(() => window.uiActions), [
    ...playback,
    'forward',
    'back',
    'ignored timeline',
  ])
  console.log('PASS  Unresponsive Netflix timeline stopped after one correction')
  // A control may ignore a click. Confirm that this cannot yield a false pass.
  await page.evaluate(() => {
    window.stuckRewind = false
    document.querySelector('.scrubber-bar').onclick = window.originalTimeline
    document.querySelector('[data-uia="control-back10"]').click()
    window.uiActions = []
    document.querySelector('[data-uia="control-forward10"]').onclick = () => {}
  })
  await check.click('#netflix-sync')
  await check.waitForFunction(
    () =>
      document.getElementById('netflix').innerText.includes('INCOMPLETE') &&
      document.getElementById('netflix').innerText.includes('Finished'),
    null,
    { timeout: 35000 },
  )
  const reverted = await check.locator('#netflix').innerText()
  assert.match(reverted, /PASS  Episode follows incoming pause/)
  assert.match(reverted, /playhead stayed at the starting point or returned to it/)
  assert.doesNotMatch(reverted, /PASS  Local guest follows seek/)
  assert.deepEqual(await page.evaluate(() => window.uiActions), [...playback, 'timeline'])
  console.log('PASS  Ignored control did not trigger a direct seek or false pass')
} finally {
  await context.close()
}
