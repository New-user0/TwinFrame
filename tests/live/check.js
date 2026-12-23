import { platform, validMedia } from '../../shared/media.js'
import { startController } from '../../extension/controller'
import { netflixStatus, waitForNetflix, within } from './status.js'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const buttonList = document.querySelectorAll('button')
const send = (id, msg) =>
  within(
    chrome.tabs.sendMessage(id, { target: 'player', ...msg }, { frameId: 0 }),
    msg.type === 'detach' ? 1500 : 6000,
    'Player request (' + msg.type + ')',
  )
const inspect = (id) => send(id, { type: 'inspect' })
const clip = document.getElementById('reference')
const reference = { key: 'file:reference', site: 'file', title: 'Local test clip', url: '' }
const receive = startController({
  player: () => clip,
  identity: () => reference,
  ad: () => false,
  next: () => {},
})
const state = (media, rate, position, playing, lead = false) => ({
  target: 'player',
  type: 'state',
  lead,
  held: false,
  shared: false,
  received: Date.now(),
  state: { media, position, rate, playing },
})
async function test(service, readOnly = false, seekOnly = false) {
  const netflix = service === 'netflix'
  const output = document.getElementById(service)
  output.textContent = 'RUN  Finding the episode tab…\n'
  const note = (str) => (output.textContent += str + '\n')
  const describe = (s, origin) => {
    if (!s) return 'No player detected.'
    if (s.media.key !== origin.media.key) return 'The episode changed.'
    return [
      'movement ' + (s.position - origin.position).toFixed(2) + ' s',
      'seeking/seeked events ' + s.seekingEvents + '/' + s.completedEvents,
      s.seeking ? 'seek pending' : 'seek idle',
      'readyState ' + s.ready,
      s.hidden ? 'background' : 'foreground',
      s.playing ? 'playing' : 'paused',
      s.ad ? 'ad' : '',
      s.replaced ? 'player replaced' : '',
      s.error ? 'media error ' + s.error : '',
      s.method || '',
    ]
      .filter(Boolean)
      .join(', ')
  }
  let id,
    saved,
    returnTab,
    attached = false,
    changed = false,
    step = 'Finding the episode'
  try {
    const tabs = (await within(chrome.tabs.query({}), 5000, 'Finding tabs')).filter(
      (t) => t.url?.startsWith('https:') && platform(new URL(t.url).hostname) === service,
    )
    if (!tabs.length) throw Error('Open one playable episode in this browser, then retry.')
    if (tabs.length !== 1)
      throw Error('Close extra tabs for this service and reload the remaining episode.')
    id = tabs[0].id
    if (tabs[0].discarded)
      throw Error(
        'Edge unloaded the tab. Open the episode, wait for it to load and pause before testing.',
      )
    if (service === 'netflix') {
      step = 'Netflix status'
      const status = await waitForNetflix(id)
      if (readOnly) {
        note('PASS  Netflix video ready, ' + (status.paused ? 'paused' : 'playing') + '.')
        if (!status.paused) {
          await sleep(2200)
          const after = await netflixStatus(id)
          if (after.kind !== 'ready' || after.paused || after.position - status.position < 0.5)
            throw Error('Continuous playback could not be confirmed.')
          note('PASS  Playback is advancing.')
        }
        note('Read-only check. Synchronization was not tested.')
        return
      }
      if (!status.paused) throw Error('Pause the episode before running the sync test.')
    }
    if (clip.readyState < 2) throw Error('Local clip unavailable. Reload the test page and retry.')
    step = 'Player detection'
    note('RUN  Connecting to ' + (netflix ? 'Netflix' : 'JioHotstar') + '…')
    const connect = async () => {
      await within(
        chrome.scripting.executeScript({
          target: { tabId: id },
          files: ['probe.js'],
          injectImmediately: true,
        }),
        6000,
        'Loading the player check',
      )
      attached = true
      return inspect(id)
    }
    if (netflix) saved = await connect()
    else {
      const checker = await within(chrome.tabs.getCurrent(), 3000, 'Checking the active tab')
      const tab = tabs[0]
      // A sleeping tab can leave script injection pending. Only wake the episode
      // in the checker's own window, and never steal focus back from another tab.
      let woke = false
      const wake = async () => {
        if (checker?.windowId !== tab.windowId || tab.active) return
        const active = await within(chrome.tabs.get(checker.id), 3000, 'Checking tab focus')
        if (!active.active) return
        note('RUN  Waking the JioHotstar tab…')
        await within(chrome.tabs.update(id, { active: true }), 3000, 'Waking JioHotstar')
        woke = true
      }
      try {
        if (tab.frozen) await wake()
        const pending = connect()
        const slow = Symbol()
        saved = await Promise.race([pending, sleep(1500).then(() => slow)])
        if (saved === slow) {
          if (!woke) await wake()
          saved = await pending
        }
        const until = Date.now() + 8000
        if (!saved || saved.ready < 2 || saved.seeking) {
          note('RUN  Waiting for the JioHotstar player…')
          if (!woke) await wake()
          while ((!saved || saved.ready < 2 || saved.seeking) && Date.now() < until) {
            await sleep(400)
            saved = await inspect(id)
          }
        }
      } finally {
        if (woke && (await within(chrome.tabs.get(id), 3000, 'Checking tab focus')).active)
          await within(chrome.tabs.update(checker.id, { active: true }), 3000, 'Returning to Live Check')
      }
    }
    if (!saved || saved.ready < 2 || saved.error)
      throw Error('Start the episode, let it load, then pause it and retry.')
    if (saved.ad) throw Error('Wait for the ad to finish and retry.')
    if (saved.seeking) throw Error('Wait for the previous seek to finish and retry.')
    if (saved.playing) throw Error('Pause the episode before testing.')
    if (!Number.isFinite(saved.duration) || saved.duration < 24)
      throw Error('Choose a regular on-demand episode.')
    if (!validMedia(saved.media) || !saved.media.url)
      throw Error('Unrecognized episode URL. Automatic navigation unavailable.')
    note('PASS  One episode recognized. Guest is a local test clip.')
    const from = saved.position
    if (netflix && from + 18 >= saved.duration)
      throw Error('Pause earlier in the episode, with at least 18 seconds left.')
    let point = netflix ? from + 10 : from + 16 < saved.duration ? from + 3 : Math.max(0, from - 12)
    let seekOrigin = from
    const base = netflix ? from : point
    const reveal = async (needSeek = false) => {
      await netflixStatus(id)
      const end = Date.now() + 6000
      do {
        await send(id, { type: 'reveal' })
        await sleep(450)
        const s = await send(id, { type: 'inspect', needSeek })
        if (!s || s.ad || s.error || s.media.key !== saved.media.key)
          throw Error('Netflix player unavailable.')
        if (!needSeek || s.controls?.timeline || (s.controls?.forward && s.controls?.back))
          return s.controls
      } while (Date.now() < end)
      throw Error('Netflix seek controls stayed hidden. No forward seek sent.')
    }
    if (netflix) {
      const ui = await reveal()
      note(
        'DETAIL  Netflix controls: ' +
          (Object.keys(ui || {})
            .filter((k) => ui[k])
            .join(', ') || 'none'),
      )
      if (!seekOnly && !ui?.toggle)
        throw Error('Play/pause button unavailable. No direct player changes will be made.')
    }
    // Put the test point at 15 s on the guest timeline even for long episodes.
    const offset = base - 15
    const applyToTab = (position, playing, lead = false) =>
      send(id, state(saved.media, saved.rate, position, playing, lead))
    async function sample() {
      const s = await inspect(id)
      if (!s || s.ad || s.error || s.media.key !== saved.media.key)
        throw Error('Player changed or entered an ad. Retry during the episode.')
      return { s, guest: clip.currentTime + offset }
    }
    async function verify(label, condition, onTimeout) {
      step = label
      // Each control can take up to six seconds to reappear before dispatch.
      const end = Date.now() + (onTimeout ? 20000 : 9000)
      let waiting = false
      while (Date.now() < end) {
        await sleep(200)
        const { s, guest } = await sample()
        if (onTimeout && s.seekFailed) break
        if (onTimeout && s.waiting && !waiting) note('RUN  Waiting for Netflix seek controls…')
        waiting = s.waiting
        if (s.ready >= 2 && !s.seeking && !clip.seeking && clip.readyState >= 2 && condition(s, guest)) {
          note('PASS  ' + label)
          return s
        }
      }
      if (netflix) {
        const last = await sample()
        note('DETAIL  ' + describe(last.s, saved))
        if (onTimeout) throw Error(onTimeout(last))
      }
      throw Error('Timed out. Check that playback is allowed and the episode is loaded.')
    }
    // Only a control event from the real player can move the local guest.
    async function exercise(operation, expected) {
      step = 'Leader ' + operation
      if (netflix) await reveal(operation === 'seek')
      let accept
      let reports = 0
      const detected = new Promise((resolve) => {
        accept = resolve
      })
      const listener = (msg, sender) => {
        if (
          sender.tab?.id === id &&
          sender.frameId === 0 &&
          msg.source === 'player' &&
          msg.type === 'control' &&
          msg.media?.key === saved.media.key
        ) {
          reports++
          if (expected(msg)) accept(msg)
        }
      }
      chrome.runtime.onMessage.addListener(listener)
      try {
        const result = await Promise.race([
          send(id, { type: 'exercise', operation, position: point, key: saved.media.key }),
          sleep(8000),
        ])
        if (!result?.ok) throw Error(result?.error || 'Reload Live Check and refresh the episode.')
        if (result.method) note('DETAIL  ' + result.method)
        const event = await Promise.race([detected, sleep(8000)])
        if (!event) {
          const s = await inspect(id)
          note('DETAIL  ' + describe(s, saved) + ', control events ' + reports)
          if (operation === 'seek' && s) {
            if (s.seeking) throw Error('The player is still seeking.')
            if (Math.abs(s.position - seekOrigin) < 0.5)
              throw Error('The playhead stayed at the starting point or returned to it.')
            if (netflix && s.position < seekOrigin) throw Error('The playhead moved backwards.')
            if (!netflix && Math.abs(s.position - point) >= 0.9)
              throw Error('The player landed outside the requested seek range.')
          }
          throw Error('No matching leader event reached the checker.')
        }
        if (event.observation === 'paused-position')
          note('INFO  Detected seek from the settled playback position.')
        receive(state(reference, event.rate, event.position - offset, event.playing))
        return event
      } finally {
        chrome.runtime.onMessage.removeListener(listener)
      }
    }
    changed = true
    await applyToTab(from, false, true)
    receive(state(reference, saved.rate, from - offset, false))
    await verify('Players ready', (s, g) => !s.playing && clip.paused && Math.abs(g - from) < 0.5)
    async function leaderSeek() {
      const reported = await exercise(
        'seek',
        (s) =>
          !s.playing &&
          (netflix
            ? s.position - seekOrigin >= 0.5 && s.position - offset < clip.duration
            : Math.abs(s.position - point) < 0.9),
      )
      if (netflix)
        note(
          'DETAIL  Leader moved ' +
            (reported.position - seekOrigin).toFixed(2) +
            ' s. Matching the observed position.',
        )
      let stable = 0
      await verify('Local guest follows seek', (s, g) => {
        if (
          s.playing ||
          !clip.paused ||
          Math.abs(s.position - reported.position) >= 0.9 ||
          Math.abs(g - s.position) >= 0.9 ||
          Math.abs(g - reported.position) >= 0.9 ||
          (netflix && (g - seekOrigin < 0.5 || s.position - seekOrigin < 0.5))
        ) {
          stable = 0
          return false
        }
        if (!stable) stable = Date.now()
        return Date.now() - stable >= 500
      })
    }
    const relay = () => applyToTab(clip.currentTime + offset, !clip.paused)
    if (!seekOnly) {
      if (!netflix) await leaderSeek()
      await exercise('play', (s) => s.playing)
      const start = await verify(
        'Local guest follows play',
        (s, g) => s.playing && !clip.paused && s.position > base + 1 && g > base + 1,
      )
      step = 'Measuring drift'
      let peak = 0
      for (let i = 0; i < 5; i++) {
        await sleep(500)
        const { s, guest } = await sample()
        if (!s.playing || clip.paused || s.ready < 2 || clip.readyState < 2)
          throw Error('Playback interrupted during drift check.')
        if (i === 4 && s.position <= start.position + 0.5)
          throw Error('Playback stalled during drift check.')
        peak = Math.max(peak, Math.abs(s.position - guest))
      }
      note(
        (peak < 1 ? 'PASS' : 'FAIL') +
          '  Local guest drift ' +
          peak.toFixed(2) +
          ' s maximum over 5 samples',
      )
      const stop = await exercise('pause', (s) => !s.playing)
      await verify(
        'Local guest follows pause',
        (s, g) =>
          !s.playing &&
          clip.paused &&
          Math.abs(s.position - stop.position) < 0.9 &&
          Math.abs(g - s.position) < 0.9,
      )

      // Reverse direction. Send the local clip's actual playback state to the service adapter.
      step = 'Testing incoming controls'
      await sleep(400)
      await sample()
      if (!netflix) {
        clip.currentTime = 15
        await relay()
        await verify(
          'Episode follows incoming seek',
          (s, g) => !s.playing && Math.abs(s.position - g) < 0.9,
        )
      } else {
        await reveal()
        clip.currentTime = stop.position - offset
      }
      const restart = clip.currentTime + offset
      await Promise.race([clip.play(), sleep(5000)])
      if (clip.paused) throw Error('The local reference clip could not play.')
      await relay()
      await verify(
        'Episode follows incoming play',
        (s, g) => s.playing && s.position > restart + 1 && Math.abs(s.position - g) < 1,
      )
      clip.pause()
      await relay()
      await verify(
        'Episode follows incoming pause',
        (s, g) => !s.playing && Math.abs(s.position - g) < 0.9,
      )
    }
    // Netflix may block a seek. Finish both playback directions and drift
    // measurement first so a failed seek preserves those independent results.
    if (netflix) {
      step = 'Selecting Netflix for the seek check'
      const checker = await within(chrome.tabs.getCurrent(), 3000, 'Checking the active tab')
      const tab = await within(chrome.tabs.get(id), 3000, 'Checking the Netflix tab')
      if (!tab.active) {
        if (!checker?.active || checker.windowId !== tab.windowId)
          throw Error('Keep Netflix and Live Check in the same window and leave Live Check selected.')
        note('RUN  Selecting Netflix until the seek check finishes…')
        await within(chrome.tabs.update(id, { active: true }), 3000, 'Selecting Netflix')
        returnTab = checker
      }
      const until = Date.now() + 4000
      while ((await sample()).s.hidden) {
        if (Date.now() > until)
          throw Error('Netflix is still in the background. Keep the window visible.')
        await sleep(200)
      }
      step = 'Checking Netflix seek controls'
      const before = (await sample()).s
      if (before.hidden) throw Error('Keep Netflix visible until the check finishes.')
      if (before.playing || before.seeking || before.duration - before.position < 12)
        throw Error('Choose a paused position earlier in the episode.')
      seekOrigin = before.position
      point = seekOrigin + 10
      await applyToTab(seekOrigin, false, true)
      await leaderSeek()
      await sleep(1200)
      await reveal()
      const after = (await sample()).s
      if (after.hidden) throw Error('Netflix left the foreground during the seek check.')
      if (after.playing || after.seeking || after.position < seekOrigin + 0.5)
        throw Error('The forward seek did not hold.')
      // Set one destination before sending the guest command. The subsequent
      // restoration check independently verifies that this position held.
      const destination = from
      step = 'Preparing the incoming seek'
      note(
        'DETAIL  Incoming seek back ' +
          (after.position - destination).toFixed(2) +
          ' s to the original position.',
      )
      clip.currentTime = destination - offset
      const deadline = Date.now() + 3000
      while (clip.seeking && Date.now() < deadline) await sleep(50)
      if (clip.seeking || Math.abs(clip.currentTime + offset - destination) >= 0.25)
        throw Error('The local guest could not reach the original position.')
      await relay()
      let onTargetSince = 0
      const returned = await verify(
        'Episode follows incoming seek',
        (s, g) => {
          if (
            s.playing ||
            !clip.paused ||
            Math.abs(s.position - g) >= 0.8 ||
            Math.abs(g - destination) >= 0.8 ||
            Math.abs(s.position - destination) >= 0.8
          ) {
            onTargetSince = 0
            return false
          }
          if (!onTargetSince) onTargetSince = Date.now()
          return Date.now() - onTargetSince >= 500
        },
        ({ s, guest }) => {
          const gap = (s.position - guest).toFixed(2)
          const events = s.completedEvents - after.completedEvents
          if (s.seekFailed && s.method?.includes('controls unavailable'))
            return 'Netflix kept the seek controls hidden. No return seek was sent.'
          if (s.seeking || s.ready < 2) return 'Netflix was still loading the requested position.'
          if (Math.abs(s.position - after.position) < 0.25)
            return (
              (events > 0
                ? 'Netflix reported a completed seek but the playhead stayed put.'
                : 'Netflix did not complete a seek.') +
              ' Episode minus guest ' +
              gap +
              ' s.'
            )
          return 'The paused players did not settle together. Episode minus guest ' + gap + ' s.'
        },
      )
      note(
        'DETAIL  Return error ' +
          Math.abs(returned.position - destination).toFixed(2) +
          ' s. ' +
          describe(returned, saved),
      )
    }
  } catch (e) {
    if (service === 'netflix' && id != null && step !== 'Netflix status') {
      try {
        await netflixStatus(id)
      } catch (statusError) {
        note('DETAIL  ' + statusError.message)
      }
    }
    note('INCOMPLETE  ' + step + ' — ' + e.message)
    if (!changed) note('No playback commands sent.')
  } finally {
    clip.pause()
    receive({ target: 'player', type: 'detach' })
    if (changed) {
      await sleep(400)
      try {
        let restored = false
        let attempts = 0,
          lastAttempt = 0,
          s
        const until = Date.now() + 12000
        while (Date.now() < until) {
          if (service === 'netflix') await netflixStatus(id)
          s = await inspect(id)
          if (s && (s.ad || s.error || s.media.key !== saved.media.key)) break
          if (
            s &&
            !s.seeking &&
            s.ready >= 2 &&
            s.playing === saved.playing &&
            Math.abs(s.position - saved.position) < 0.9
          ) {
            restored = true
            break
          }
          if (
            netflix &&
            s &&
            !s.playing &&
            !s.seeking &&
            s.seekFailed &&
            Math.abs(s.position - saved.position) >= 0.9
          ) {
            note(
              'DETAIL  No repeat of the failed seek. Left paused ' +
                (s.position - saved.position).toFixed(2) +
                ' s from start.',
            )
            throw Error()
          }
          if (
            s &&
            !s.seeking &&
            s.ready >= 1 &&
            attempts < (netflix ? 1 : 2) &&
            Date.now() - lastAttempt >= 3000
          ) {
            await send(id, state(saved.media, saved.rate, saved.position, saved.playing))
            attempts++
            lastAttempt = Date.now()
          }
          await sleep(300)
        }
        if (!restored) {
          note('DETAIL  Restore attempts ' + attempts + ', ' + describe(s, saved))
          throw Error()
        }
        if (s && !s.playing && Math.abs(s.position - saved.position) < 0.9)
          note('PASS  Restored episode position and pause state')
      } catch {
        note('CHECK  Could not confirm the original playback position.')
      }
    }
    if (attached) await send(id, { type: 'detach' }).catch(() => {})
    if (returnTab) {
      try {
        const selected = await within(chrome.tabs.get(id), 3000, 'Checking tab focus')
        if (selected.active && selected.windowId === returnTab.windowId)
          await within(
            chrome.tabs.update(returnTab.id, { active: true }),
            3000,
            'Returning to Live Check',
          )
      } catch {
        note('INFO  Could not switch back to the checker.')
      }
    }
    note('Finished')
  }
}
for (const b of document.querySelectorAll('button:not(#copy)'))
  b.onclick = async () => {
    buttonList.forEach((el) => (el.disabled = true))
    document.getElementById('copy').textContent = 'Copy results'
    try {
      if (b.id === 'both') document.getElementById('hotstar').textContent = 'Queued after Netflix.'
      for (const site of b.id === 'both' ? ['netflix', 'hotstar'] : [b.dataset.service])
        await test(site, b.id === 'status', b.id === 'netflix-seek')
    } finally {
      buttonList.forEach((el) => (el.disabled = false))
    }
  }
document.getElementById('copy').onclick = async () => {
  const report = Array.from(
    document.querySelectorAll('section'),
    (s) => s.querySelector('h2').textContent + '\n' + s.querySelector('pre').textContent,
  ).join('\n')
  await navigator.clipboard.writeText(report)
  document.getElementById('copy').textContent = 'Copied'
}
