import { api as chrome } from './api'
import { area } from './adapters'
import { engine } from './engine'
import { netflixCommand, showNetflixControls } from './netflix'
export type Media = { site: string; key: string; title: string; url: string }
export type Playback = { media: Media; position: number; rate: number; playing: boolean }
type Target = {
  edge?: number
  state: Playback
  lead: boolean
  held: boolean
  shared: boolean
  received: number
}
export type Provider = {
  allowed?: () => boolean
  dispose?: () => void
  player: () => HTMLVideoElement | undefined
  identity: () => Media | undefined
  ad: () => boolean
  next: () => void
  select?: (target: Target) => void
}
export function startController(source: Provider) {
  let video: HTMLVideoElement | undefined, media: Media | undefined, target: Target | undefined
  let previous = '',
    dirty = false,
    first = true,
    blocked = false,
    loading = false,
    applied = false
  let lastStatus = '',
    lastReport = 0,
    localUntil = 0,
    controlTimer = 0,
    waitingSince = 0
  const ignore = new Map<string, number>()
  let scheduled = 0,
    lastSeekAt = 0
  let trim: { base: number; applied: number } | undefined
  function resetTrim() {
    if (trim && video && video.playbackRate === trim.applied) video.playbackRate = trim.base
    trim = undefined
  }
  type NetflixRequest = {
    op: 'play' | 'pause' | 'seek'
    at: number
    position: number
    run: boolean
    method?: string
    revealed?: boolean
    waitingSince?: number
    nextReveal?: number
    failed?: boolean
  }
  let netflixPending: NetflixRequest | undefined
  let netflixDetail = ''
  function resetNetflix() {
    netflixPending = undefined
    netflixDetail = ''
  }
  function currentSeek(request: NetflixRequest, v: HTMLVideoElement) {
    return (
      netflixPending === request &&
      !request.failed &&
      source.player() === v &&
      !source.ad() &&
      source.identity()?.key === target?.state.media.key
    )
  }
  // A completed seek event can still leave the playhead at its old position.
  // Verify the same request against the player clock, independently of seeked.
  function verifyNetflixSeek(v: HTMLVideoElement) {
    const request = netflixPending,
      t = target
    if (
      !request ||
      request.op !== 'seek' ||
      request.failed ||
      !t ||
      media?.key !== t.state.media.key ||
      media.site !== 'netflix'
    )
      return
    if (source.ad() || v.error || v.ended) {
      resetNetflix()
      return
    }
    if (v.seeking || v.readyState < 2) return
    const elapsed = Date.now() - request.at
    const goal =
      t.state.position +
      (request.run ? (Math.max(0, Date.now() - t.received) * t.state.rate) / 1000 : 0)
    // A newer room command supersedes a pending correction, even on the same episode.
    const previousGoal = request.position + (request.run ? (elapsed * t.state.rate) / 1000 : 0)
    if (request.run !== (t.state.playing && !t.held) || Math.abs(previousGoal - goal) >= 1) {
      resetNetflix()
      remoteSeek = undefined
      ignore.delete('seeked')
      return
    }
    if (Math.abs(goal - v.currentTime) < (request.run ? 1 : 0.8)) {
      netflixPending = undefined
      remoteSeek = undefined
      ignore.delete('seeked')
      pausedPosition = v.paused ? v.currentTime : undefined
      blocked = false
      if (request.run && v.paused) apply()
      return
    }
    const step =
      request.method === 'Netflix forward button' || request.method === 'Netflix rewind button'
    if (request.method && elapsed < 1300) return
    if (step && !request.revealed) {
      request.revealed = true
      showNetflixControls(v)
      return
    }
    if (step && elapsed < 1800) return
    const miss = (v.currentTime - goal).toFixed(2)
    if (!request.method || step) {
      // Until a control is available, poll on the normal controller tick.
      // Recompute the goal each time and never repeat a dispatched step.
      const now = Date.now()
      if (request.waitingSince === undefined || now - request.waitingSince < 6000) {
        if (now >= (request.nextReveal ?? 0)) {
          showNetflixControls(v)
          request.nextReveal = now + 750
        }
        ignore.set('seeked', Date.now() + 4500)
        remoteSeek = goal
        pausedPosition = undefined
        const method = netflixCommand(v, 'seek', goal, step, () => currentSeek(request, v))
        if (method) {
          const delay =
            request.waitingSince === undefined
              ? ''
              : ' (controls returned after ' +
                ((now - request.waitingSince) / 1000).toFixed(1) +
                ' s)'
          netflixDetail =
            (step ? netflixDetail + ' missed by ' + miss + ' s, tried ' : '') + method + delay
          request.method = method
          request.at = now
          request.position = goal
          request.waitingSince = undefined
          blocked = false
          return
        }
        remoteSeek = undefined
        ignore.delete('seeked')
        request.waitingSince ??= now
        if (!step) netflixDetail = 'Waiting for Netflix seek controls'
        return
      }
      request.waitingSince = undefined
      if (!step) netflixDetail = 'Netflix seek controls unavailable after 6 s'
    }
    if (!step && elapsed < 3500) return
    request.failed = true
    blocked = true
    ignore.delete('seeked')
    remoteSeek = undefined
    netflixDetail += '; still off by ' + miss + ' s' + (step ? ', timeline unavailable' : '')
  }
  function applyNetflix(v: HTMLVideoElement, time: number, run: boolean) {
    // Never write currentTime, rate or play state directly on this service.
    applied = true
    if (v.seeking || v.readyState < 2 || v.error) return
    const op = ([null, 'pause', 'seek', 'play'] as const)[
      engine.player_command(time - v.currentTime, Number(run), Number(v.paused))
    ]
    if (!op) {
      resetNetflix()
      blocked = false
      if (!run) pausedPosition = v.currentTime
      return
    }
    const last = netflixPending
    if (
      last?.op === op &&
      (op !== 'seek' ||
        (last.run === run &&
          Math.abs(
            last.position +
              (run ? ((Date.now() - last.at) * (target?.state.rate || 1)) / 1000 : 0) -
              time,
          ) < 1))
    ) {
      if (last.op !== 'seek' && Date.now() - last.at > 4500) blocked = true
      return
    }
    const request: NetflixRequest = { op, at: Date.now(), position: time, run }
    netflixPending = request
    if (op === 'seek') {
      verifyNetflixSeek(v)
      return
    }
    showNetflixControls(v)
    const attempt = (retry: boolean) => {
      if (
        netflixPending !== request ||
        !target ||
        source.player() !== v ||
        source.ad() ||
        source.identity()?.key !== target.state.media.key ||
        v.seeking ||
        v.error
      )
        return
      ignore.set(op, Date.now() + 4500)
      const used = netflixCommand(v, op)
      if (used) {
        request.method = used
        request.at = Date.now()
        netflixDetail = used
        blocked = false
        return
      }
      ignore.delete(op)
      if (!retry) {
        window.setTimeout(() => attempt(true), 350)
        return
      }
      netflixDetail = 'Netflix ' + op + ' control unavailable'
      blocked = true
      sample()
    }
    attempt(false)
  }
  // Only compare settled positions on the same paused video. A remote seek resets
  // the baseline before the browser can report its completion.
  let pausedPosition: number | undefined
  let remoteSeek: number | undefined
  function observePausedPosition() {
    if (
      !video ||
      !media ||
      !applied ||
      !target ||
      target.state.media.key !== media.key ||
      !(target.lead || target.shared) ||
      !video.paused ||
      video.ended ||
      source.ad()
    ) {
      pausedPosition = undefined
      return
    }
    if (video.seeking || video.readyState < 2) return
    if (remoteSeek !== undefined) {
      if (
        Math.abs(video.currentTime - remoteSeek) < 0.9 ||
        Date.now() < (ignore.get('seeked') || 0)
      ) {
        pausedPosition = video.currentTime
        remoteSeek = undefined
        ignore.delete('seeked')
        return
      }
      remoteSeek = undefined
    }
    if (
      pausedPosition !== undefined &&
      Math.abs(video.currentTime - pausedPosition) >= 0.5 &&
      Date.now() >= localUntil &&
      !controlTimer
    ) {
      loading = false
      localUntil = Date.now() + 300
      send('control', { observation: 'paused-position' })
    }
    pausedPosition = video.currentTime
  }
  const suppress = (type: string) => ignore.set(type, Date.now() + 1300)
  function send(type: string, extra = {}) {
    if (!video || !media || !chrome.runtime?.id) return
    chrome.runtime
      .sendMessage({
        source: 'player',
        type,
        media,
        area: area(video),
        sampleAt: Date.now(),
        duration: Number.isFinite(video.duration) ? video.duration : null,
        live: video.duration === Infinity,
        edge:
          video.duration === Infinity && video.seekable.length
            ? Math.max(0, video.seekable.end(video.seekable.length - 1) - video.currentTime)
            : null,
        position: video.currentTime || 0,
        rate: trim && video.playbackRate === trim.applied ? trim.base : video.playbackRate,
        playing: !video.paused && !video.ended,
        ...extra,
      })
      .catch(() => {})
  }
  function status() {
    if (source.ad()) return 'ad'
    if (blocked) return 'blocked'
    if (!video || video.readyState < 1) return 'loading'
    if ((loading || video.readyState < 2) && Date.now() - waitingSince > 350) return 'buffering'
    return 'ready'
  }
  function sample() {
    const s = status()
    if (first || (dirty && s === 'ready') || lastStatus !== s || Date.now() - lastReport > 1500) {
      send('sample', { status: s, first, changed: dirty })
      if (s === 'ready') dirty = false
      first = false
      lastStatus = s
      lastReport = Date.now()
    }
  }
  function apply() {
    const v = video,
      t = target
    if (
      !t ||
      !v ||
      !media ||
      t.state.media.key !== media.key ||
      source.ad() ||
      v.readyState < 1 ||
      (v.ended && t.lead) ||
      Date.now() < localUntil
    )
      return
    const { position, rate, playing } = t.state
    const elapsed = Date.now() - t.received
    const run = playing && !t.held && elapsed >= 0
    if (playing && !t.held && elapsed < 0) {
      clearTimeout(scheduled)
      scheduled = window.setTimeout(() => {
        if (target === t) apply()
      }, Math.ceil(-elapsed))
    }
    let time = engine.project(position, rate, run ? elapsed : 0)
    const live = v.duration === Infinity
    if (live) {
      time = v.currentTime
      if (!t.lead && v.seekable.length && typeof t.edge === 'number' && Number.isFinite(t.edge)) {
        const i = v.seekable.length - 1
        const desired = Math.max(v.seekable.start(i), v.seekable.end(i) - Math.max(0.5, t.edge))
        if (Math.abs(desired - time) > 1.5 && run) time = desired
      }
    }
    if (media.site === 'netflix') {
      applyNetflix(v, time, run)
      return
    }
    // Apply explicit speed changes exactly before considering a drift correction.
    const soft =
      !t.lead &&
      !v.paused &&
      !v.seeking &&
      (trim?.base ?? v.playbackRate) === rate &&
      ['file', 'html5'].includes(media.site)
    // Both copies of a selected file can align closely before a scheduled start.
    // A quarter-second difference here otherwise persists after resuming.
    const alignFile = media.site === 'file' && !run && Math.abs(time - v.currentTime) > 0.025
    const correction = alignFile
      ? 0
      : engine.correction(time - v.currentTime, rate, Number(run), Number(soft))
    if (
      !v.seeking &&
      !correction &&
      (Number.isFinite(v.duration) || live) &&
      Date.now() - lastSeekAt > 850
    ) {
      lastSeekAt = Date.now()
      suppress('seeked')
      remoteSeek = Math.min(time, v.duration)
      pausedPosition = undefined
      v.currentTime = remoteSeek
    }
    const nextRate = correction || rate
    if (v.playbackRate !== nextRate) {
      suppress('ratechange')
      v.playbackRate = nextRate
    }
    trim = nextRate !== rate ? { base: rate, applied: nextRate } : undefined
    applied = true
    if (run && v.paused && !blocked && !v.ended) {
      suppress('play')
      v.play().catch((e) => {
        if (e.name === 'NotAllowedError') {
          blocked = true
          sample()
        }
      })
    }
    if (!run && !v.paused) {
      suppress('pause')
      v.pause()
    }
    if (!run && !v.seeking) pausedPosition = v.currentTime
  }
  function onEvent(e: Event) {
    if (disposed || (source.allowed && !source.allowed())) return dispose()
    if (!video || e.target !== video || !media) return
    if (e.type === 'waiting') {
      loading = true
      waitingSince = Date.now()
    }
    if (['canplay', 'playing', 'loadeddata', 'seeked'].includes(e.type)) loading = false
    if (e.type === 'play') blocked = false
    if (source.ad() || source.identity()?.key !== media.key) return
    if (e.type === 'ended') {
      send('ended')
      const key = media.key
      if (target?.lead)
        setTimeout(() => {
          if (target?.lead && video?.ended && media?.key === key) source.next()
        }, 1200)
      return
    }
    if (['play', 'pause', 'ratechange', 'seeked'].includes(e.type)) {
      const until = ignore.get(e.type) || 0
      ignore.delete(e.type)
      if (e.type === 'seeked' && netflixPending?.op === 'seek' && !netflixPending.failed) {
        // The next sample validates the actual destination. Do not echo a stale position.
        pausedPosition = video.paused ? video.currentTime : undefined
        return
      }
      if (netflixPending && e.type === netflixPending.op) {
        netflixPending = undefined
        blocked = false
      }
      if (e.type === 'seeked') remoteSeek = undefined
      if (e.type === 'seeked' || e.type === 'pause' || e.type === 'play')
        pausedPosition = video.paused ? video.currentTime : undefined
      if (Date.now() < until || video.ended || !applied || target?.state.media.key !== media.key)
        return
      if (target.lead || target.shared) {
        // A seek can also emit play, waiting and pause. Publish the settled player once.
        localUntil = Date.now() + 300
        clearTimeout(controlTimer)
        controlTimer = window.setTimeout(() => {
          controlTimer = 0
          send('control')
        }, 40)
      } else send('control')
    }
  }
  const events = [
    'waiting',
    'canplay',
    'loadeddata',
    'playing',
    'play',
    'pause',
    'seeked',
    'ended',
    'ratechange',
  ]
  let disposed = false
  function dispose() {
    if (disposed) return
    disposed = true
    clearInterval(timer)
    clearTimeout(controlTimer)
    clearTimeout(scheduled)
    for (const e of events) video?.removeEventListener(e, onEvent)
    if (chrome.runtime?.id) chrome.runtime.onMessage.removeListener(receive)
    target = undefined
    resetNetflix()
    resetTrim()
    source.dispose?.()
  }
  function tick() {
    if (disposed || !chrome.runtime?.id || (source.allowed && !source.allowed())) return dispose()
    const v = source.player(),
      m = source.identity()
    if (!v || !m) {
      if (source.allowed && m && Date.now() - lastReport > 1200) {
        lastReport = Date.now()
        lastStatus = source.ad() ? 'ad' : 'loading'
        chrome.runtime
          .sendMessage({ source: 'player', type: 'unavailable', status: lastStatus, media: m })
          .catch(() => {})
      }
      return
    }
    if (v !== video || media?.key !== m.key) {
      for (const e of events) video?.removeEventListener(e, onEvent)
      resetTrim()
      if (previous && previous !== m.key) dirty = true
      previous = m.key
      media = m
      video = v
      lastSeekAt = 0
      blocked = false
      loading = false
      applied = false
      first = true
      ignore.clear()
      resetNetflix()
      pausedPosition = remoteSeek = undefined
      for (const e of events) v.addEventListener(e, onEvent)
      localUntil = 0
      clearTimeout(controlTimer)
      controlTimer = 0
    }
    verifyNetflixSeek(v)
    observePausedPosition()
    sample()
    if (!applied && target && v.readyState >= 1) apply()
  }
  function receive(
    a: { target: string; type: 'detach' } | (Target & { target: string; type: 'state' }),
  ) {
    if (disposed || a.target !== 'player') return
    if (source.dispose && (a.type === 'detach' || (source.allowed && !source.allowed())))
      return dispose()
    clearTimeout(scheduled)
    if (a.type === 'detach') {
      resetTrim()
      resetNetflix()
      target = undefined
      applied = false
      clearTimeout(controlTimer)
      controlTimer = 0
      pausedPosition = remoteSeek = undefined
      ignore.clear()
      localUntil = 0
      return
    }
    if (a.type !== 'state') return
    // Honor a distinct paused seek immediately, even if a previous correction just settled.
    if (
      target?.state.media.key !== a.state.media.key ||
      target?.state.playing !== a.state.playing ||
      (!a.state.playing && target.state.position !== a.state.position)
    )
      lastSeekAt = 0
    if (!a.shared && !a.lead) localUntil = 0
    target = a
    source.select?.(a)
    tick()
    apply()
  }
  chrome.runtime.onMessage.addListener(receive)
  const timer = setInterval(tick, 300)
  tick()
  return Object.assign(receive, {
    netflixDetail: () => netflixDetail,
    waitingForControls: () => netflixPending?.waitingSince !== undefined,
    seekFailed: () => netflixPending?.op === 'seek' && netflixPending.failed === true,
  })
}
