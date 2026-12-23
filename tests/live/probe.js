import { findPlayer, identity, adPlaying } from '../../extension/adapters'
import { startController } from '../../extension/controller'
import { netflixCommand, netflixControls, showNetflixControls } from '../../extension/netflix'
if (!globalThis.reelroomProbe) {
  globalThis.reelroomProbe = true
  let active = false
  let original,
    seekingEvents = 0,
    completedEvents = 0
  document.addEventListener(
    'seeking',
    (e) => {
      if (active && e.target === original) seekingEvents++
    },
    true,
  )
  document.addEventListener(
    'seeked',
    (e) => {
      if (active && e.target === original) completedEvents++
    },
    true,
  )
  const player = () => (active ? findPlayer() : undefined)
  const media = () => (active ? { ...identity(), title: '' } : undefined)
  const controller = startController({ player, identity: media, ad: adPlaying, next: () => {} })
  const hint = document.createElement('div')
  hint.textContent = 'Twinframe • Move your mouse over the video to show the controls. No click needed.'
  hint.style.cssText =
    'position:fixed;top:8%;left:50%;transform:translateX(-50%);background:#211e2c;color:white;padding:12px 20px;border-radius:10px;z-index:2147483647;pointer-events:none;font:16px/1.5 system-ui'
  let hideHint
  function promptForControls(show) {
    clearTimeout(hideHint)
    if (!show || document.hidden) {
      hint.remove()
      return
    }
    if (!hint.isConnected) (document.fullscreenElement || document.body).append(hint)
    hideHint = setTimeout(() => hint.remove(), 2500)
  }
  chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
    if (msg.type === 'detach') {
      promptForControls(false)
      active = false
      original = undefined
      seekingEvents = completedEvents = 0
      respond({ ok: true })
      return
    }
    if (msg.type === 'state') {
      respond({ ok: true })
      return
    }
    if (msg.type === 'reveal') {
      const v = player()
      if (v && media().site === 'netflix' && !adPlaying()) showNetflixControls(v)
      respond({})
      return
    }
    // Exercise the leader as a user would. Only the production controller can publish the result.
    if (msg.type === 'exercise') {
      const v = player()
      if (!v || adPlaying() || media().key !== msg.key) {
        respond({ error: 'Video unavailable, changed or playing an ad.' })
        return
      }
      if (media().site === 'netflix') {
        const method = netflixCommand(v, msg.operation, msg.position)
        respond(
          method
            ? { ok: true, method }
            : {
                error:
                  'Netflix ' +
                  msg.operation +
                  ' control unavailable. No direct player change attempted.',
              },
        )
        return
      }
      if (msg.operation === 'seek') v.currentTime = msg.position
      if (msg.operation === 'pause') v.pause()
      if (msg.operation === 'play') {
        v.play().then(
          () => respond({ ok: true }),
          () => respond({ error: 'Leader playback blocked.' }),
        )
        return true
      }
      respond({ ok: true })
      return
    }
    if (msg.type !== 'inspect') return
    active = true
    const v = player()
    if (!original) original = v
    const ui = v && media().site === 'netflix' ? netflixControls(v) : undefined
    const waiting = controller.waitingForControls()
    promptForControls(
      ui && !adPlaying() && (waiting || (msg.needSeek && !ui.timeline && !(ui.forward && ui.back))),
    )
    respond(
      v
        ? {
            media: media(),
            ad: adPlaying(),
            position: v.currentTime,
            playing: !v.paused,
            rate: v.playbackRate,
            ready: v.readyState,
            duration: v.duration,
            error: v.error?.code,
            seeking: v.seeking,
            seekingEvents,
            completedEvents,
            replaced: v !== original,
            hidden: document.hidden,
            controls: ui,
            waiting,
            seekFailed: controller.seekFailed(),
            method: controller.netflixDetail(),
          }
        : null,
    )
  })
}
