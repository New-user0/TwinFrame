import { chromium } from 'playwright'
import { createConnection, createServer } from 'node:net'
import { createServer as tlsServer } from 'node:tls'
import { once } from 'node:events'
import { installNetflixControls } from './netflix-fixture.js'
import { join, resolve } from 'node:path'
import { mkdirSync, existsSync, mkdtempSync, cpSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { start, origin } from './host.js'
const ffmpeg = createRequire(import.meta.url)('@ffmpeg-installer/ffmpeg').path
mkdirSync('.cache', { recursive: true })
const dir = mkdtempSync(resolve('.cache', 'browser-'))
const clips = join(dir, 'clips')
mkdirSync(clips)
const files = [1, 2, 3].map((i) => {
  const f = join(clips, 'Episode ' + i + '.webm')
  execFileSync(ffmpeg, [
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=' + ['', 'red', 'green', 'blue'][i] + ':size=320x180:rate=12',
    '-t',
    '18',
    '-c:v',
    'libvpx',
    '-threads',
    '2',
    f,
  ])
  return f
})
const host = await start({ port: 0, folder: clips })
// Deterministic delay on the guest's local test connection, in both directions.
const delay = Number(process.env.REELROOM_TEST_DELAY || 0)
const internet = process.env.REELROOM_TEST_INTERNET === '1'
const domain = 'guest.fixture.ts.net'
const cfDomain = 'guest-fixture.trycloudflare.com'
const tlsArgs = []
let guestPort = host.port,
  bridge
const guestConnections = new Set()
if (delay || internet) {
  const target = internet ? await host.guest(domain + ':8443 ' + cfDomain) : host
  function forward(guest) {
    guestConnections.add(guest)
    guest.once('close', () => guestConnections.delete(guest))
    const server = createConnection(target.port, '127.0.0.1')
    for (const [src, dst] of [
      [guest, server],
      [server, guest],
    ]) {
      src.on('data', (chunk) =>
        setTimeout(
          () => {
            if (!dst.destroyed) dst.write(chunk)
          },
          delay + (guest.servername === domain ? 85 : 0),
        ),
      )
      src.on('close', () => dst.destroy())
      src.on('error', () => dst.destroy())
    }
  }
  if (internet) {
    // Test HTTPS and WebSockets over local TLS without enabling Funnel.
    // The temporary certificate is never installed or written to disk.
    const [pfx, pin] = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `
      $rsa = [System.Security.Cryptography.RSA]::Create(2048)
      $req = [System.Security.Cryptography.X509Certificates.CertificateRequest]::new("CN=guest.fixture.ts.net",$rsa,[System.Security.Cryptography.HashAlgorithmName]::SHA256,[System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
      $cert = $req.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-1),[DateTimeOffset]::UtcNow.AddHours(1))
      [Convert]::ToBase64String($cert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx,"fixture"))
      [Convert]::ToBase64String($cert.RawData)
    `,
      ],
      { encoding: 'utf8', windowsHide: true },
    )
      .trim()
      .split(/\s+/)
    const { X509Certificate, createHash } = await import('node:crypto')
    const cert = new X509Certificate(Buffer.from(pin, 'base64'))
    const key = cert.publicKey.export({ type: 'spki', format: 'der' })
    tlsArgs.push(
      '--ignore-certificate-errors-spki-list=' + createHash('sha256').update(key).digest('base64'),
    )
    bridge = tlsServer({ pfx: Buffer.from(pfx, 'base64'), passphrase: 'fixture' }, forward)
  } else bridge = createServer(forward)
  bridge.listen(0, '127.0.0.1')
  await once(bridge, 'listening')
  guestPort = bridge.address().port
  if (internet)
    tlsArgs.push(
      '--host-resolver-rules=MAP ' +
        domain +
        ' 127.0.0.1:' +
        guestPort +
        ',MAP ' +
        cfDomain +
        ' 127.0.0.1:' +
        guestPort,
      '--no-proxy-server',
    )
  if (internet) bridge.on('tlsClientError', (e) => console.log('Test TLS', e.message))
}
const contexts = []
const exe = [
  process.env.CHROME_PATH,
  chromium.executablePath(),
  process.env.LOCALAPPDATA + '/ms-playwright/chromium-1234/chrome-win64/chrome.exe',
].find((p) => p && existsSync(p))
// Only the test copy pre-grants fixture origins. The distributed build asks on click.
const sites = [
  ['html5', 'https://video.example.test/show/1', 'https://video.example.test/show/2'],
  [
    'youtube',
    'https://www.youtube.com/watch?v=episode01',
    'https://www.youtube.com/watch?v=episode02',
  ],
  ['netflix', 'https://www.netflix.com/watch/12345678', 'https://www.netflix.com/watch/12345679'],
  [
    'hotstar',
    'https://www.hotstar.com/in/shows/story/12345678/12345679/watch',
    'https://www.hotstar.com/in/shows/story/12345678/12345680/watch',
  ],
  [
    'prime',
    'https://www.primevideo.com/detail/B000000001',
    'https://www.primevideo.com/detail/B000000002',
  ],
  [
    'sony',
    'https://www.sonyliv.com/shows/season-12345678/episode-12345679',
    'https://www.sonyliv.com/shows/season-12345678/episode-12345680',
  ],
]
const ext = join(dir, 'ext')
cpSync('dist', ext, { recursive: true })
const manifest = JSON.parse(readFileSync(join(ext, 'manifest.json')))
assert.deepEqual(manifest.permissions, ['scripting', 'sidePanel', 'storage'])
if (process.env.TF_WINDOW) {
  delete manifest.side_panel
  manifest.permissions = manifest.permissions.filter((x) => x !== 'sidePanel')
}
assert.ok(!manifest.host_permissions && !manifest.content_scripts)
assert.ok(manifest.optional_host_permissions.every((p) => /^https:\/\/[a-z0-9.-]+\/\*$/.test(p)))
// Only this offline fixture adds an approved generic HTML5 origin.
manifest.optional_host_permissions.push('https://video.example.test/*')
manifest.host_permissions = sites.map(([, url]) => new URL(url).origin + '/*')
for (const p of manifest.host_permissions) assert.ok(manifest.optional_host_permissions.includes(p))
manifest.optional_host_permissions = manifest.optional_host_permissions.filter(
  (p) => !manifest.host_permissions.includes(p),
)
writeFileSync(join(ext, 'manifest.json'), JSON.stringify(manifest))
const cmd = (page, type, data = {}) =>
  page.evaluate(([type, data]) => chrome.runtime.sendMessage({ type, ...data }), [type, data])
async function profile(label) {
  const context = await chromium.launchPersistentContext(join(dir, label), {
    executablePath: exe,
    headless: true,
    viewport: { width: 380, height: 800 },
    args: [
      ...tlsArgs,
      '--disable-extensions-except=' + ext,
      '--load-extension=' + ext,
      '--autoplay-policy=no-user-gesture-required',
      '--disable-background-timer-throttling',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
    ],
  })
  contexts.push(context)
  await context.route(/^https:/, (r) =>
    r.fulfill({
      contentType: 'text/html',
      body:
        '<title>Fixture</title><video width="320" controls muted src="data:video/webm;base64,' +
        readFileSync(files[0]).toString('base64') +
        '"></video><a rel="next" href="' +
        r
          .request()
          .url()
          .replace(/\d+$/, (d) => String(Number(d) + 1)) +
        '">Next</a>',
    }),
  )
  if (internet) {
    await context.route('https://' + domain + ':8443/**', (r) => r.continue())
    await context.route('https://' + cfDomain + '/**', (r) => r.continue())
    context.on('requestfailed', (r) => {
      if (r.url().includes(domain) && !r.url().includes('/join'))
        console.log('Guest fixture request failed', r.failure())
    })
  }
  context.on('page', (p) => p.on('pageerror', (e) => console.error('player error', e)))
  const page = context.pages()[0]
  page.setDefaultTimeout(10000)
  page.on('pageerror', (e) => console.error('panel error', e))
  await page.goto(origin + '/index.html')
  await page.getByPlaceholder('Display name').waitFor()
  return page
}
async function reviewDevice(p) {
  await p.getByText(/Match [a-zA-Z0-9_-]{8} with the host/).waitFor()
  const pending = await cmd(p, 'view')
  assert.equal(pending.status, 'Approval')
  assert.ok(!pending.account)
  await host.approve(pending.notice.match(/Match (\S+) with/)[1])
}
async function pair(p, label, code) {
  await p.getByPlaceholder('Display name').fill(label)
  await p
    .getByPlaceholder('Paste the code from your host')
    .fill(
      code.startsWith('TF2 ')
        ? code
        : '127.0.0.1:' + (label === 'Guest' ? guestPort : host.port) + '/' + code,
    )
  await p.getByText('Check connection', { exact: true }).click()
  await p.getByText('Host reachable', { exact: true }).waitFor()
  await p.getByText('Connect to Twinframe').click()
  await reviewDevice(p)
}
async function wait(check, label) {
  const until = Date.now() + 10000
  do {
    if (await check()) {
      console.log('PASS ' + label)
      return
    }
    await new Promise((r) => setTimeout(r, 180))
  } while (Date.now() < until)
  throw Error('Timed out: ' + label)
}
async function open(p) {
  const q = p.context().waitForEvent('page', { timeout: 8000 })
  await p.getByText('Local', { exact: true }).click()
  const player = await q
  await player.waitForLoadState()
  return player
}
const sample = (p) =>
  p.evaluate(() => {
    const v = document.querySelector('video')
    return {
      time: v.currentTime,
      rate: v.playbackRate,
      playing: !v.paused,
      ready: v.readyState,
      source: v.src.split(':')[0],
      title: document.querySelector('h2')?.innerText,
    }
  })
try {
  const a = await profile('a'),
    b = await profile('b')
  await a.screenshot({ path: '.cache/welcome.png' })
  await pair(a, 'Host', host.bootstrap())
  await a.getByPlaceholder('Room name').fill('Sunday cinema')
  await a.getByText('Create room', { exact: true }).click()
  await a.bringToFront()
  await a.getByText('Invite', { exact: true }).click()
  const code = await a.locator('input[readonly]').inputValue()
  await a.getByText('Copied', { exact: true }).waitFor()
  console.log('PASS one-click link copy')
  await a.getByText('Hide', { exact: true }).click()
  if (internet) {
    assert.ok(code.startsWith('https://' + domain + ':8443/join#tf2/'))
    assert.ok(code.includes(cfDomain))
    await b.getByPlaceholder('Paste the code from your host').fill(code)
    await b.getByText('Join watch party', { exact: true }).waitFor()
    assert.equal(await b.getByPlaceholder('Paste the code from your host').inputValue(), code)
    await b.getByPlaceholder('Display name').fill('Guest')
    await b.getByText('Join watch party', { exact: true }).click()
    await reviewDevice(b)
    await wait(
      async () => (await cmd(b, 'view').catch(() => null))?.status === 'Online',
      'guest link opens and connects',
    )
    const v = await cmd(b, 'view')
    assert.equal(v.route, 'Cloudflare')
    assert.equal(v.trials.length, 2)
    console.log('PASS guest route comparison', v.trials)
  } else await pair(b, 'Guest', code.split('/').at(-1))
  await b.getByPlaceholder('Message the room…').fill('Ready for the movie!')
  await b.getByTitle('Send').click()
  await a.getByText('Ready for the movie!').waitFor()
  console.log('PASS paired profiles, room invitation and chat')
  await a.getByTitle('Reply', { exact: true }).first().click()
  await a.getByTitle('Spoiler', { exact: true }).click()
  await a.getByPlaceholder('Message the room…').fill('A surprise ending')
  await a.getByTitle('Send', { exact: true }).click()
  await b.getByText('Reveal spoiler').click()
  await b.getByText('A surprise ending').waitFor()
  assert.equal((await cmd(b, 'view')).messages.at(-1).reply, (await cmd(b, 'view')).messages[0].id)
  const companion = await a.context().newPage()
  await companion.goto(origin + '/companion.html')
  await companion.getByText('Ready for the movie!', { exact: true }).waitFor({ timeout: 5000 })
  await b.locator('.emoji').first().click()
  await companion.locator('.tf-burst').waitFor({ timeout: 3000 })
  assert.equal((await cmd(a, 'view')).messages.length, 2)
  await b.getByTitle('Offline stickers').click()
  await b.getByTitle('Animated sticker').first().click()
  await companion.locator('.tf-sticker img').waitFor({ timeout: 3500 })
  await companion.waitForFunction(
    () => document.querySelector('.tf-sticker img')?.naturalWidth === 96,
    null,
    { timeout: 3500 },
  )
  await companion.emulateMedia({ reducedMotion: 'reduce' })
  await companion.locator('.tf-sticker img').waitFor({ state: 'detached', timeout: 3000 })
  await companion
    .locator('.tf-sticker')
    .getByText('🍿')
    .or(companion.locator('.tf-sticker'))
    .first()
    .waitFor()
  console.log('PASS bundled animated GIF and reduced motion fallback')
  await companion.close()
  await a.keyboard.press('Alt+p')
  await a.getByText('Invite a group').click()
  await a.getByText('Create links').click()
  const firstLink = await a.getByLabel('Guest link 1').inputValue()
  assert.notEqual(firstLink, await a.getByLabel('Guest link 2').inputValue())
  await a.keyboard.press('Alt+c')
  await a.getByTitle('Settings', { exact: true }).click()
  await a.getByLabel('Nickname').fill('Host')
  await a.getByLabel('Color 3').click()
  await a.getByText('Save profile').click()
  await a.getByText('Profile saved').waitFor()
  await a.getByText('Back', { exact: true }).click()
  console.log(
    'PASS replies, spoilers, separate companion, transient reaction, shortcuts, distinct invitations and profile',
  )
  const pa = await open(a),
    pb = await open(b)
  await pb.locator('input[type=file]').first().setInputFiles(files)
  await pa.locator('input[type=file]').first().setInputFiles(files)
  await pa.getByTitle('Later', { exact: true }).first().click()
  await pa.getByTitle('Earlier', { exact: true }).nth(1).click()
  await pa.getByText('Start series').click()
  await wait(
    async () => (await sample(pa)).playing && (await sample(pb)).playing,
    'matching local files',
  )
  await wait(async () => (await sample(pb)).time > 1.5, 'independent playback advances')
  const [hostTime, guestTime] = await Promise.all([sample(pa), sample(pb)])
  const drift = Math.abs(hostTime.time - guestTime.time)
  assert.ok(drift < 1)
  assert.equal(guestTime.source, 'blob')
  console.log('PASS independent local playback, sample drift ' + drift.toFixed(3) + ' s')
  if (delay) {
    const state = (await cmd(a, 'view')).sync.state
    await cmd(a, 'control', { key: state.media.key, position: 2, playing: false, rate: 1 })
    await wait(async () => !(await sample(pb)).playing, 'delayed guest paused')
    for (const position of [2.16, 2]) {
      await cmd(a, 'control', { key: state.media.key, position, playing: false, rate: 1 })
      await wait(
        async () =>
          Math.abs((await sample(pa)).time - position) < 0.035 &&
          Math.abs((await sample(pb)).time - position) < 0.035,
        'nearby paused seek ' + position,
      )
    }
    await cmd(a, 'control', { key: state.media.key, position: 2, playing: true, rate: 1 })
    await wait(
      async () => (await sample(pb)).playing && (await sample(pa)).playing,
      'scheduled resume',
    )
    const readings = []
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 400))
      const [aTime, bTime] = await Promise.all([sample(pa), sample(pb)])
      assert.ok(aTime.playing && bTime.playing)
      readings.push(Math.abs(aTime.time - bTime.time))
    }
    const rtt = (await cmd(b, 'view')).latency
    console.log(
      'Guest RTT',
      rtt,
      'ms. Absolute drift (ms)',
      readings.map((x) => Math.round(x * 1000)),
    )
    assert.ok(rtt >= delay * 2 - 8)
    assert.ok(Math.max(...readings) < 0.1)
  }
  await cmd(a, 'settings', { shared: true, wait: true })
  await wait(async () => (await cmd(b, 'view')).sync.shared, 'shared controls enabled')
  await pb.evaluate(() => {
    document.querySelector('video').playbackRate = 1.5
  })
  await wait(
    async () => pa.evaluate(() => document.querySelector('video').playbackRate === 1.5),
    'guest speed change',
  )
  await cmd(a, 'settings', { shared: false, wait: true })
  await pa.evaluate(() => {
    document.querySelector('video').playbackRate = 1
  })
  await wait(
    async () => pb.evaluate(() => document.querySelector('video').playbackRate === 1),
    'leader speed change',
  )
  await pa.evaluate(() => {
    const v = document.querySelector('video')
    v.pause()
    v.currentTime = 7
  })
  await wait(async () => {
    const s = await sample(pb)
    return !s.playing && Math.abs(s.time - 7) < 0.75
  }, 'pause and seek')
  await a.screenshot({ path: '.cache/room.png' })
  await a.keyboard.press('Alt+l')
  await a.getByText('Add current title to watchlist').click()
  await a.getByTitle('Vote', { exact: true }).click()
  await wait(
    async () => (await cmd(b, 'view')).shelf.queue[0]?.votes?.length === 1,
    'watchlist vote propagated',
  )
  await a.keyboard.press('Alt+c')
  await wait(async () => {
    const view = await cmd(a, 'view')
    return view.sync.peers.some(
      (p) =>
        p.name === 'Guest' &&
        p.quality > 0 &&
        Number.isFinite(p.jitter) &&
        Number.isFinite(p.drift),
    )
  }, 'guest drift, jitter and quality reported to room')
  await a.locator('nav button').nth(1).click()
  await a.screenshot({ path: '.cache/people.png' })
  await a.locator('nav button').first().click()
  if (delay) {
    const before = await cmd(b, 'view')
    for (const stream of guestConnections) stream.destroy()
    await wait(async () => {
      const after = await cmd(b, 'view')
      return (
        after.status === 'Online' &&
        after.self !== before.self &&
        after.room?.id === before.room.id &&
        after.sync?.state?.position === 7 &&
        after.messages.some((m) => m.body === 'Ready for the movie!')
      )
    }, 'guest reconnects to the same paused room with chat')
  }
  for (const n of [2, 3]) {
    await pa.evaluate(() => {
      const v = document.querySelector('video')
      v.currentTime = 17.6
      return v.play()
    })
    await wait(async () => {
      const s = await sample(pb)
      return s.playing && s.title === 'Episode ' + n + '.webm'
    }, 'automatic episode ' + n)
  }
  assert.equal((await cmd(a, 'view')).account.library, undefined)
  assert.equal((await cmd(a, 'view')).sync.state.media.title, 'Local video 3')
  await pb.getByRole('button', { name: 'Clear files' }).click()
  await wait(async () => !(await sample(pb)).source, 'clear selected local files')
  await pa.close()
  await pb.close()
  for (const [site, url, next] of process.env.TF_LOCAL_ONLY ? [] : sites) {
    const x = await a.context().newPage(),
      y = await b.context().newPage()
    await Promise.all([x.goto(url), y.goto(url)])
    if (site === 'netflix')
      await Promise.all([x.evaluate(installNetflixControls), y.evaluate(installNetflixControls)])
    async function attach(panel, lead) {
      const id = await panel.evaluate(
        async (url) => (await chrome.tabs.query({})).find((t) => t.url === url)?.id,
        url,
      )
      assert.ok(id)
      assert.deepEqual(
        await cmd(panel, 'attach', { tab: id, lead, origin: new URL(url).origin }),
        {},
      )
    }
    await attach(a, true)
    await wait(
      async () => (await cmd(a, 'view')).sync.state.media.site === site,
      site + ' fixture detected',
    )
    if (site === 'prime' || site === 'netflix') {
      await b.getByRole('button', { name: 'Open episode · ' + new URL(url).hostname }).click()
      await wait(async () => Boolean((await cmd(b, 'view')).tab), site + ' guest opens episode')
      assert.equal(
        b
          .context()
          .pages()
          .filter((p) => p.url() === url).length,
        1,
      )
    } else await attach(b, false)
    await wait(
      async () => (await cmd(a, 'view')).sync.peers.every((p) => p.status === 'ready'),
      site + ' participants ready',
    )
    await x.evaluate(() => document.querySelector('video').play())
    await wait(async () => (await sample(y)).playing, site + ' play')
    if (site === 'prime') {
      await y.evaluate(() => {
        const ad = document.createElement('div')
        ad.dataset.testid = 'ad-countdown'
        ad.textContent = 'Ad'
        document.body.append(ad)
      })
      await wait(async () => (await cmd(a, 'view')).sync.held, 'Prime ad holds room')
      await y.evaluate(() => document.querySelector('[data-testid="ad-countdown"]').remove())
      await wait(
        async () => !(await cmd(a, 'view')).sync.held && (await sample(y)).playing,
        'Prime ad release',
      )
      await x.evaluate(() => {
        const skip = document.createElement('button')
        skip.textContent = 'Skip intro'
        skip.onclick = () => (document.querySelector('video').currentTime = 9)
        document.body.append(skip)
      })
      await a.getByText('Skip intro or recap').click()
      await wait(
        async () =>
          (await sample(y)).time >= 8 &&
          Math.abs((await sample(y)).time - (await sample(x)).time) < 1,
        'Prime visible intro control follows',
      )
    }
    if (site === 'netflix') {
      await x.evaluate(() => document.querySelector('[data-uia="control-play-pause"]').click())
      await wait(async () => !(await sample(y)).playing, 'Netflix guest pause via on-screen button')
      await x.evaluate(() => document.querySelector('[data-uia="control-forward10"]').click())
      await wait(
        async () =>
          Math.abs((await sample(x)).time - (await sample(y)).time) < 0.9 &&
          (await sample(y)).time >= 10,
        'Netflix guest follows ten-second seek',
      )
      assert.deepEqual(await y.evaluate(() => window.uiActions), ['play', 'pause', 'forward'])
      await y.evaluate(() => window.enableDragOnly())
      const before = (await sample(x)).time
      await x.evaluate(() => {
        window.backSeconds = 4.88
        document.querySelector('[data-uia="control-back10"]').click()
      })
      await wait(async () => {
        const guest = await sample(y)
        return !guest.playing && Math.abs(guest.time - (before - 4.88)) < 0.8
      }, 'Netflix guest follows a 4.88-second rewind on a drag-only timeline')
      assert.deepEqual(await y.evaluate(() => window.uiActions), [
        'play',
        'pause',
        'forward',
        'drag',
      ])
    }
    for (const dest of [
      next,
      next.replace(/\d+(?=\/watch$|$)/, (d) => String(Number(d) + 1).padStart(d.length, '0')),
    ]) {
      assert.notEqual(dest, y.url())
      if (site === 'youtube') await x.evaluate((next) => history.pushState({}, '', next), dest)
      else await x.goto(dest)
      await wait(
        async () =>
          y.url() === dest && (await cmd(b, 'view')).sync.peers.every((p) => p.status === 'ready'),
        site + ' episode change',
      )
    }
    if (site === 'netflix') {
      await y.goto('https://www.netflix.com/browse')
      await wait(async () => !(await cmd(b, 'view')).tab, 'disconnect on leaving the video page')
    }
    if (site === 'sony') {
      await x.goto('https://unlisted.example.test/home')
      await wait(async () => !(await cmd(a, 'view')).tab, 'disconnect on leaving approved site')
    }
    await x.close()
    await y.close()
  }
  const ca = await a.context().newPage(),
    cb = await b.context().newPage()
  await Promise.all([ca.goto(origin + '/call.html'), cb.goto(origin + '/call.html')])
  assert.equal(await ca.locator('video').count(), 0)
  await ca.getByText('Join with camera').click()
  await cb.getByText('Join with camera').click()
  await wait(
    async () =>
      (await ca.locator('video').count()) === 2 && (await cb.locator('video').count()) === 2,
    'direct WebRTC call with fake cameras',
  )
  await ca.getByText('Microphone on · Camera on').waitFor()
  await ca.getByText('Mute', { exact: true }).click()
  await ca.getByText('Turn camera off').click()
  await ca.getByText('Microphone muted · Camera off').waitFor()
  await ca.getByText('Leave call').click()
  await wait(
    async () => (await ca.locator('video').count()) === 0,
    'microphone and camera consent, indicators and call exit',
  )
  const cached = (page) =>
    page.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const q = indexedDB.open('reelroom')
          q.onerror = () => reject(q.error)
          q.onsuccess = () => {
            const db = q.result,
              read = db.transaction('chat', 'readonly').objectStore('chat').getAll()
            read.onsuccess = () => {
              const entries = read.result
              db.close()
              resolve({
                count: entries.length,
                protected: entries.every(
                  (m) =>
                    m.data instanceof ArrayBuffer && m.iv instanceof Uint8Array && !('body' in m),
                ),
              })
            }
            read.onerror = () => reject(read.error)
          }
        }),
    )
  const snapshot = await cached(a)
  assert.ok(snapshot.count >= 3 && snapshot.protected)
  await cmd(b, 'clearCache')
  assert.equal((await cached(b)).count, 0)
  assert.deepEqual(await cmd(a, 'rules', { days: -1 }), {})
  await wait(
    async () => (await cached(a)).count === 0 && (await cmd(b, 'view')).room.rules?.days === -1,
    'private mode clears cache',
  )
  assert.deepEqual(await cmd(b, 'chat', { body: 'Temporary conversation' }), {})
  await a.getByText('Temporary conversation').waitFor()
  assert.equal((await cached(a)).count, 0)
  assert.deepEqual(await cmd(a, 'rules', { days: 0 }), {})
  await a.getByText('Ready for the movie!', { exact: true }).waitFor()
  assert.equal(
    (await cmd(a, 'view')).messages.some((m) => m.body === 'Temporary conversation'),
    false,
  )
  console.log('PASS encrypted browser cache, manual clear, private chat and history recovery')
  await cmd(b, 'forget')
  await wait(
    async () =>
      (await cb.locator('video').count()) === 0 && (await host.security()).devices.length === 1,
    'sign-out ends capture and removes guest trust',
  )
  await cmd(a, 'leave')
  const quick = await a.context().newPage()
  await quick.goto(sites[1][1])
  await a.evaluate(async (url) => {
    const tab = (await chrome.tabs.query({})).find((t) => t.url === url)
    await chrome.storage.session.set({ launcherTab: tab.id })
  }, sites[1][1])
  await a.bringToFront()
  await a.getByText('Ready · www.youtube.com').waitFor()
  await a.getByText('Start party & copy invite').click()
  await a.getByText('Copied', { exact: true }).waitFor()
  await wait(
    async () => (await cmd(a, 'view')).sync?.state?.media.site === 'youtube',
    'quick start on approved tab',
  )
  console.log('PASS browser checks')
} catch (e) {
  for (const c of contexts)
    for (const p of c.pages()) {
      if (p.url().endsWith('/index.html')) {
        console.log(await p.locator('body').innerText())
        const v = await cmd(p, 'view').catch(() => {})
        if (v) console.log(v.sync, v.candidate, v.notice)
      } else if (p.url().endsWith('/player.html')) console.log(await sample(p))
    }
  throw e
} finally {
  for (const c of contexts) await c.close()
  await host.close()
  bridge?.close()
}
