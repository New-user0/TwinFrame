import { api as chrome } from './api'
import { connectSecure } from '../shared/secure'
import { deviceSecret } from './identity'
import { engine } from './engine'
import { cache, read, clearCache } from './cache'
import { validMedia, playableOrigin, platform } from '../shared/media'
import { address, baseUrl, internet, provider, jitter, chooseRoute } from '../shared/connection'
const root = chrome.runtime.getURL('')
const local = chrome.storage.local
local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })
if (chrome.runtime.getManifest().side_panel && chrome.sidePanel?.setPanelBehavior)
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
else
  chrome.action.onClicked.addListener(async (t) => {
    if (globalThis.browser?.sidebarAction) {
      await globalThis.browser.sidebarAction.open()
      return
    }
    if (t.id) await chrome.storage.session.set({ launcherTab: t.id })
    await chrome.windows.create({
      type: 'popup',
      url: root + 'index.html',
      width: 410,
      height: 760,
    })
  })
async function badge(t) {
  if (!t?.id || !chrome.action?.setBadgeText) return
  const text = playableOrigin(t.url) ? '▶' : ''
  await chrome.action.setBadgeText({ tabId: t.id, text }).catch(() => {})
}
chrome.tabs.onActivated.addListener(({ tabId }) =>
  chrome.tabs
    .get(tabId)
    .then(badge)
    .catch(() => {}),
)
let stats,
  episode = '',
  overrideEdition = '',
  lastRetry = 0,
  chatEpoch = 0
function measure(sync) {
  const current = sync.state?.media.key
  if (!stats || stats.room !== sync.id) {
    stats = {
      room: sync.id,
      start: Date.now(),
      samples: 0,
      episodes: 0,
      holds: 0,
      rejoins: 0,
      peak: 0,
      total: 0,
    }
    episode = ''
  }
  if (current && episode !== current) {
    stats.episodes++
    episode = current
    stats.recovering = Date.now()
  }
  if (sync.held && !view.sync?.held) {
    stats.holds++
    stats.recovering = Date.now()
  }
  if (view.sync?.held && !sync.held) stats.recovering = Date.now()
  if (
    stats.recovering &&
    !sync.held &&
    sync.peers.some((p) => p.id !== sync.leader) &&
    sync.peers.every(
      (p) =>
        p.status === 'ready' &&
        (p.id === sync.leader || (Number.isFinite(p.drift) && Math.abs(p.drift) < 1000)),
    )
  ) {
    stats.recovery = Date.now() - stats.recovering
    stats.longest = Math.max(stats.longest || 0, stats.recovery)
    stats.recovering = 0
  }
  if (!sync.held && sync.state?.playing && Date.now() - (stats.last || 0) > 900) {
    for (const p of sync.peers)
      if (p.id !== sync.leader && p.status === 'ready' && Number.isFinite(p.drift)) {
        stats.samples++
        stats.total += Math.abs(p.drift)
        stats.peak = Math.max(stats.peak, Math.abs(p.drift))
        stats.last = Date.now()
      }
  }
  return { ...stats }
}
let socket,
  config = {},
  tab,
  frame = 0,
  armed = false,
  lastURL = '',
  watching = '',
  callTab,
  localTab,
  localPort
let view = { status: 'Offline', messages: [] }
let offset = NaN,
  probeTimer
const tell = (msg) => chrome.runtime.sendMessage(msg).catch(() => {})
const refresh = (delta = {}) => {
  Object.assign(view, delta)
  tell({ event: 'view', view: { ...view, messages: undefined } })
}
const action = (a) =>
  new Promise((resolve) => {
    if (a.media) {
      if (!validMedia(a.media)) return resolve({ error: 'Invalid video' })
      const { site, key, title, url } = a.media
      a = { ...a, media: { site, key, title, url } }
    }
    if (!socket?.connected) return resolve({ error: 'Connect to the host first' })
    if (a.type === 'control' && Number.isFinite(offset)) {
      a = { ...a, sentAt: Math.round(Date.now() + offset), schedule: a.source !== 'player' }
    }
    socket
      .timeout(8000)
      .emit('action', a, (e, r) => resolve(e ? { error: 'Host did not respond' } : r))
  })
function notice(text) {
  refresh({ notice: text })
}
const playerURL = root + 'player.html'
const inRoom = () => view.status === 'Online' && view.room && view.sync
const isLead = () => inRoom() && view.sync.leader === socket.id
const roomKey = () => view.account.id + ':' + view.room.id
async function save() {
  await local.set({ config, profile: view.account, room: view.room })
}
function resetPlayer() {
  toPlayer({ type: 'detach' })
  armed = false
  watching = ''

  lastURL = ''
  tab = undefined
  frame = 0
  chrome.storage.session.remove(['tab', 'boundOrigin'])
  refresh({
    tab: null,
    notice: '',
    edition: null,
    candidate: null,
    previousKey: null,
    boundOrigin: null,
  })
}
function clearRoom() {
  resetPlayer()
  chatEpoch++
  stats = undefined
  episode = ''
  refresh({
    invitations: {},
    stats: null,
    edition: null,
    sync: null,
    room: null,
    shelf: null,
    messages: [],
  })
  tell({ event: 'chat', messages: [] })
}
async function loadChat() {
  const key = roomKey(),
    epoch = ++chatEpoch
  const days = view.room.rules?.days || 0
  if (days === -1) {
    await clearCache(key).catch(() => {})
    return
  }
  const history = await read(key, days).catch(() => [])
  if (epoch !== chatEpoch || !view.room || roomKey() !== key) return
  const rows = new Map(history.map((m) => [m.id, m]))
  let after = history.at(-1)?.id || 0
  while (socket?.connected) {
    const res = await action({ type: 'messages', after })
    if (epoch !== chatEpoch || !view.room || roomKey() !== key) return
    if (res.error?.includes('slow down')) {
      await new Promise((r) => setTimeout(r, 5100))
      continue
    }
    if (!res.messages?.length || res.messages.at(-1).id <= after) break
    await cache(key, res.messages).catch(() => {})
    for (const m of res.messages) rows.set(m.id, m)
    after = res.messages.at(-1).id
    if (res.messages.length < 200) break
  }
  if (epoch !== chatEpoch || !view.room || roomKey() !== key) return
  for (const m of view.messages) rows.set(m.id, m)
  view.messages = [...rows.values()].sort((a, b) => a.id - b.id)
  tell({ event: 'chat', messages: view.messages })
}
let pairing = false
function connect(auth = {}) {
  clearInterval(probeTimer)
  socket?.removeAllListeners()
  socket?.disconnect()
  view.endpoint = config.endpoint
  refresh({
    status: 'Connecting',
    notice: '',
    route: provider(config.endpoint),
    trials: config.trials,
  })
  const pin = config.pin
  const s = (socket = connectSecure(
    baseUrl(config.endpoint),
    config.device ? { device: config.device } : auth,
    pin,
    () => deviceSecret(pin, Boolean(auth.code)),
  ))
  s.on('approval', (data) =>
    refresh({
      status: 'Approval',
      notice:
        'Match ' + data.match + ' with the host in Studio → Security. Waiting up to 2 minutes.',
    }),
  )
  s.on('connect', () => {
    if (stats && view.room) stats.rejoins++
    engine.reset()
    offset = NaN
    refresh({
      status: 'Online',
      self: s.id,
      fallback: null,
      latency: null,
      jitter: null,
      quality: 0,
      samples: [],
      notice: '',
    })
    const samples = []
    let pending = false
    const probe = async () => {
      if (pending) return
      pending = true
      const sid = s.id,
        sent = Date.now()
      const reply = await action({
        type: 'clock',
        rtt: view.latency,
        jitter: view.jitter,
        route: view.route,
      })
      pending = false
      const now = Date.now()
      if (socket !== s || !s.connected || sid !== s.id) return
      if (!Number.isFinite(reply?.hostTime) || now < sent || now - sent > 5000) {
        samples.length = 0
        refresh({ latency: null, jitter: null, quality: 0, samples: [] })
        return
      }
      offset = engine.measure(sent, now, reply.hostTime)
      const latency = now - sent
      samples.push(latency)
      if (samples.length > 12) samples.shift()
      const variation = jitter(samples)
      refresh({
        latency,
        jitter: variation,
        quality: engine.quality(latency, variation ?? -1),
        samples: [...samples],
      })
    }
    probe()
    clearInterval(probeTimer)
    probeTimer = setInterval(probe, 2500)
  })
  function unpair() {
    clearInterval(probeTimer)
    config = {}
    local.remove(['config', 'profile', 'room'])
    clearRoom()
    refresh({ account: null, endpoint: '', latency: null, quality: 0 })
  }
  s.on('connect_error', (e) => {
    if (!s.active) unpair()
    if (s.active && config.alternate) refresh({ fallback: config.alternate })
    refresh({
      status: 'Offline',
      notice: s.active
        ? internet(config.endpoint)
          ? 'Host unreachable. Ask your host to keep Internet guests enabled. Retrying…'
          : 'Host unreachable. Check the private network or ask for a new internet guest link. Retrying…'
        : e.message,
    })
  })
  s.on('disconnect', (reason) => {
    if (stats) stats.recovering = Date.now()
    if (view.room?.rules?.days === -1) {
      view.messages = []
      tell({ event: 'chat', messages: [] })
    }
    if (reason === 'io server disconnect') unpair()
    clearInterval(probeTimer)
    offset = NaN
    toPlayer({ type: 'detach' })

    watching = ''
    refresh({
      status: 'Offline',
      notice:
        reason === 'io server disconnect'
          ? 'Device disconnected by host'
          : 'Connection lost. Retrying…',
      sync: null,
    })
  })
  s.on('paired', (a) => {
    config.device = a.device
    config.room = a.room
    s.auth = { device: a.device }
    save()
  })
  let first = '',
    joined = ''
  s.on('account', (account) => {
    if (config.room && !account.rooms.some((r) => r.id === config.room)) {
      clearRoom()
      config.room = null
    }
    refresh({ account })
    save()
    if (first !== s.id && config.room && account.rooms.some((r) => r.id === config.room))
      action({ type: 'join', id: config.room }).then((result) => {
        if (result.error && s === socket && s.connected) {
          clearRoom()
          config.room = null
          save()
          notice(result.error)
        }
      })
    first = s.id
  })
  s.on('joined', (room) => {
    const changed = room.id !== view.room?.id,
      privacy = room.rules?.days !== view.room?.rules?.days
    if (changed) clearRoom()
    else if (privacy && view.room?.rules?.days === -1) resetPlayer()
    if (privacy) {
      chatEpoch++
      view.messages = []
      tell({ event: 'chat', messages: [] })
    }
    config.room = room.id
    refresh({ room })
    save()
    if (joined !== s.id && tab && view.boundOrigin) void inject(tab)
    if (changed || privacy || joined !== s.id) loadChat()
    joined = s.id
  })
  s.on('left', () => {
    config.room = null
    clearRoom()
    save()
  })
  s.on('shelf', (shelf) => refresh({ shelf }))
  s.on('message', (m) => {
    if (!view.room) return
    if (!m.private && view.room.rules?.days !== -1) cache(roomKey(), [m]).catch(() => {})
    view.messages.push(m)
    tell({ event: 'chat', messages: view.messages })
  })
  s.on('invitation', (data) => {
    const invitations = Object.fromEntries(
      [...Object.entries(view.invitations || {}), [data.tag, data]].slice(-32),
    )
    refresh({ invitations })
  })
  s.on('activity', (data) => {
    if (view.room) tell({ event: 'activity', data })
  })
  s.on('signal', (signal) => tell({ event: 'signal', signal }))
  s.on('sync', (sync) => {
    if (view.room?.id !== sync.id) return
    const arrival = Date.now()
    const received =
      Number.isFinite(sync.at) && Number.isFinite(sync.hostTime)
        ? engine.local_time(sync.at, sync.hostTime, arrival, offset)
        : arrival
    refresh({ sync, received, stats: measure(sync) })
    if (sync.state && !tab && sync.peers.some((p) => p.id === s.id && p.status === 'loading'))
      ready('idle')
    if (
      view.room.rules?.days > 0 &&
      view.messages[0]?.at < Date.now() - view.room.rules.days * 86400000
    ) {
      const since = Date.now() - view.room.rules.days * 86400000
      view.messages = view.messages.filter((m) => m.at >= since)
      tell({ event: 'chat', messages: view.messages })
      void read(roomKey(), view.room.rules.days).catch(() => {})
    }
    if (tab && sync.state && !armed) {
      const key = sync.state.media.key
      if (key !== watching) {
        watching = key
        view.edition = null
        overrideEdition = ''

        lastURL = ''
        follow().catch((e) => {
          notice(e.message)
          ready('missing')
        })
      } else if (view.candidate?.key !== key && tab !== localTab && Date.now() - lastRetry > 9000) {
        lastRetry = Date.now()
        void inject(tab)
        if (!lastURL) void follow().catch(() => {})
      } else deliver()
    }
  })
}
function toPlayer(data) {
  if (tab == null) return Promise.resolve()
  if (tab === localTab) {
    try {
      localPort?.postMessage({ target: 'player', ...data })
    } catch {}
    return Promise.resolve()
  }
  return chrome.tabs
    .sendMessage(tab, { target: 'player', ...data }, { frameId: frame })
    .catch(() => {})
}
function deliver() {
  const sync = view.sync
  if (!sync?.state || !tab) return
  if (!validMedia(sync.state.media)) return
  const { state, held, shared } = sync
  if (view.edition) return
  return toPlayer({
    type: 'state',
    state,
    held,
    shared,
    edge: sync.edge,
    received: view.received,
    lead: isLead(),
  })
}
async function follow() {
  if (!tab || !inRoom()) return
  const m = view.sync.state?.media
  if (!validMedia(m)) return
  const bound = tab
  const stale = () => tab !== bound || view.sync?.state?.media.key !== m.key
  const current = await chrome.tabs.get(bound)
  if (stale()) return
  if (tab !== localTab && (!view.boundOrigin || playableOrigin(current.url) !== view.boundOrigin))
    return detachSite()
  if (tab === localTab && m.site !== 'file') {
    notice('Open the website in a video tab and connect it to follow this title')
    return ready('missing')
  }
  if (m.site === 'html5' && view.candidate && view.candidate.key !== m.key)
    notice('Check that you opened the same video page as the leader.')
  if (m.site === 'file') {
    if (tab !== localTab) {
      notice('Open the local player to follow this video')
      return ready('missing')
    }
  } else if (m.url && validMedia(m) && view.candidate?.key !== m.key && lastURL !== m.url) {
    const origin = new URL(m.url).origin
    // A delayed update from the preceding service must never navigate a
    // newly attached tab away from the site the viewer selected.
    if (!view.boundOrigin || view.boundOrigin !== origin || playableOrigin(m.url) !== origin) {
      notice('Waiting for the room to match this site. Check that you opened the same service.')
      return ready('missing')
    }
    if (!(await chrome.permissions.contains({ origins: [origin + '/*'] }))) {
      notice('Open this service and select Sync this tab to allow it')
      return ready('missing')
    }
    if (stale()) return
    if (current.url !== m.url && lastURL !== m.url) {
      lastURL = m.url
      frame = 0
      await chrome.tabs.update(bound, { url: m.url })
      return
    }
  }
  deliver()
}
function ready(status) {
  if (view.sync?.state) return action({ type: 'ready', key: view.sync.state.media.key, status })
}
function detachSite() {
  resetPlayer()
  ready('idle')
  notice('Video disconnected. Choose an approved video page to sync again.')
}
async function bind(id, lead = false, selected = '') {
  const t = await chrome.tabs.get(id)
  const isLocal = !!localPort && id === localTab && localPort.sender?.url === playerURL
  const origin = isLocal ? '' : playableOrigin(t.url)
  if (
    !isLocal &&
    (!origin ||
      origin !== selected ||
      !(await chrome.permissions.contains({ origins: [origin + '/*'] })))
  )
    throw Error('Choose an approved site and open its video page first.')
  if (id !== tab) resetPlayer()
  overrideEdition = ''
  view.edition = null
  tab = id
  armed = lead
  frame = 0
  refresh({ tab, notice: '', candidate: null, boundOrigin: origin })
  if (!isLocal) {
    await chrome.storage.session.set({ tab, boundOrigin: origin })
    await inject(id)
  }
  if (!lead) await follow()
}
async function inject(id) {
  if (tab !== id || !view.boundOrigin || !view.room || view.status !== 'Online') return
  try {
    const t = await chrome.tabs.get(id)
    if (tab !== id) return
    if (
      !view.boundOrigin ||
      playableOrigin(t.url) !== view.boundOrigin ||
      !(await chrome.permissions.contains({ origins: [view.boundOrigin + '/*'] }))
    )
      return detachSite()
    if (tab !== id) return
    await chrome.scripting.executeScript({
      target: { tabId: id, frameIds: [0] },
      files: ['content.js'],
    })
  } catch {
    if (tab === id) detachSite()
  }
}
// Without the tabs or webNavigation permissions, unrelated page URLs are unavailable.
chrome.tabs.onUpdated.addListener((id, change, t) => {
  if (change.url || change.status === 'complete') void badge(t)
  if (id !== tab || (!change.status && !change.url)) return
  if (tab === localTab) return // The extension-owned port disconnects on navigation.
  if (!view.boundOrigin || playableOrigin(t.url) !== view.boundOrigin) return detachSite()
  if (change.status === 'loading') {
    if (isLead() && !lastURL && view.sync?.state?.media.key === view.candidate?.key)
      view.previousKey = view.candidate?.key
    ready('loading')
  }
  if (change.status === 'complete' || change.url) void inject(id)
})
chrome.permissions.onRemoved.addListener(({ origins }) => {
  if (view.boundOrigin && origins?.includes(view.boundOrigin + '/*')) detachSite()
})
chrome.tabs.onRemoved.addListener((id) => {
  if (id === localTab) localTab = null
  if (id === tab) {
    resetPlayer()
    ready('idle')
  }
  if (id === callTab) {
    callTab = null
    action({ type: 'call', on: false })
  }
})
async function report(a, sender) {
  if (!tab || sender.tab?.id !== tab || sender.frameId !== 0 || !inRoom()) return {}
  if (tab === localTab) {
    if (sender.url !== playerURL || a.media?.site !== 'file') return {}
  } else if (
    !view.boundOrigin ||
    playableOrigin(sender.url) !== view.boundOrigin ||
    a.media?.site !== platform(new URL(view.boundOrigin).hostname)
  )
    return {}
  const media = a.media
  if (!validMedia(media)) return {}
  if (a.type === 'unavailable' && view.sync.state) {
    const status = view.sync.peers.find((p) => p.id === socket.id)?.status
    if (a.status === 'ad' && status !== 'ad') ready('ad')
    else if (a.status === 'loading' && !['loading', 'missing'].includes(status)) ready('loading')
    return {}
  }
  if (a.type === 'sample') {
    if (a.status === 'ad' && view.sync.state) {
      if (view.sync.peers.find((p) => p.id === socket.id)?.status !== 'ad') ready('ad')
      return {}
    }
    if (view.candidate?.key !== media.key || sender.frameId !== frame) {
      if (sender.frameId !== frame && view.candidate && a.area < view.area) return {}
      frame = sender.frameId
      refresh({ candidate: media, area: a.area })
    }
    const current = view.sync.state?.media
    if (
      isLead() &&
      a.status === 'ready' &&
      (armed ||
        (current &&
          current.key !== media.key &&
          (a.changed || view.previousKey === current.key) &&
          !lastURL))
    ) {
      armed = false
      view.previousKey = null
      const r = await action({ ...a, type: 'source' })
      if (r.error) notice(r.error)
    } else if (current) {
      if (media.key === current.key) {
        const leader = view.sync.peers.find((p) => p.id === view.sync.leader)
        const different =
          !isLead() &&
          a.duration &&
          leader?.duration &&
          !a.live &&
          Math.abs(leader.duration - a.duration) > Math.max(12, leader.duration * 0.02)
        if (different && overrideEdition !== current.key) {
          refresh({ edition: Math.round(Math.abs(leader.duration - a.duration)) })
          if (view.sync.peers.find((p) => p.id === socket.id)?.status !== 'edition')
            ready('edition')
          return {}
        }
        if (view.edition) refresh({ edition: null })
        // The local player's signed displacement against the synchronized room clock.
        const at = a.sampleAt ?? Date.now()
        const elapsed = at - view.received
        if (
          a.status === 'ready' &&
          Number.isFinite(elapsed) &&
          elapsed >= 0 &&
          Number.isFinite(a.position)
        ) {
          const state = view.sync.state
          const target = engine.project(
            state.position,
            state.rate,
            state.playing && !view.sync.held ? elapsed : 0,
          )
          const drift = Math.round(
            (a.live && Number.isFinite(view.sync.edge) && Number.isFinite(a.edge)
              ? view.sync.edge - a.edge
              : a.position - target) * 1000,
          )
          action({
            type: 'sample',
            key: current.key,
            drift,
            position: a.position,
            duration: a.duration,
            live: a.live,
            edge: a.edge,
          })
        }
        view.previousKey = null
        if (
          view.notice?.startsWith('Check that') ||
          view.notice?.startsWith('Waiting for the room')
        )
          notice('')
        lastURL = ''
        const self = view.sync.peers.find((p) => p.id === socket.id)
        if (self?.status !== a.status) ready(a.status)
        if (a.first) deliver()
      } else {
        if (isLead() && armed) return {}
        if (a.status === 'ad') ready('ad')
        else {
          ready('missing')
          if (a.first || a.changed) follow().catch(() => ready('missing'))
        }
      }
    }
    return {}
  }
  if (frame !== sender.frameId || view.sync.state?.media.key !== media.key) return {}
  if (view.edition) return {}
  if (a.type === 'control' && (isLead() || view.sync.shared))
    return action({ ...a, key: media.key })
  if (a.type === 'ended' && isLead()) {
    return action({
      type: 'control',
      key: media.key,
      rate: a.rate,
      position: a.position,
      playing: false,
    })
  }
  if (a.type === 'control') deliver()
  return {}
}
async function player() {
  if (localPort && localTab != null) {
    const id = localTab
    const t = await chrome.tabs.update(id, { active: true })
    if (tab !== id && localTab === id) await bind(id, false)
    return t
  }
  return chrome.tabs.create({ url: playerURL })
}
async function play(media, position) {
  if (!isLead()) throw Error('Only the leader can change the title')
  if (!validMedia(media)) throw Error('Invalid source')
  if (media.site === 'file') await player()
  else if (!tab) throw Error('Choose a video tab first')
  armed = false
  watching = ''
  return action({ type: 'source', media, position: position || 0, rate: 1, playing: true })
}
async function handle(a, sender) {
  if (a.source === 'player') return report(a, sender)
  if (sender.frameId && sender.frameId !== 0) return {}
  if (
    sender.url === root + 'companion.html' &&
    !['view', 'react', 'typing', 'chat'].includes(a.type)
  )
    return {}
  if (
    ![root + 'index.html', root + 'companion.html', playerURL, root + 'call.html'].includes(
      sender.url,
    )
  )
    return {}
  if (sender.url === playerURL && !['view', 'play', 'missing', 'resync'].includes(a.type)) return {}
  if (sender.url === playerURL && a.type !== 'view' && sender.tab?.id !== localTab) return {}
  if (sender.url === root + 'call.html' && !['view', 'call', 'signal'].includes(a.type)) return {}
  switch (a.type) {
    case 'view':
      return view
    case 'checkHost': {
      const chosen = await chooseRoute(address(a.invite), true)
      return { ok: true, route: provider(chosen.endpoint) }
    }
    case 'pair': {
      if (pairing) throw Error('Already connecting')
      const invite = address(a.invite)
      pairing = true
      try {
        if (invite.alternate) refresh({ status: 'Comparing', notice: '' })
        const { endpoint, results } = await chooseRoute(invite)
        config = {
          endpoint,
          alternate: [invite.endpoint, invite.alternate].find((x) => x && x !== endpoint),
          pin: invite.code.split('.')[1],
          trials: results?.map((t) => ({ route: provider(t.endpoint), score: t.score })),
        }
        clearRoom()
        view.account = null
        connect({ code: invite.code, name: a.name })
        return {}
      } catch (e) {
        refresh({ status: 'Offline' })
        throw e
      } finally {
        pairing = false
      }
    }
    case 'forget':
      if (socket?.connected) await action({ type: 'logout' }).catch(() => {})
      clearInterval(probeTimer)
      socket?.removeAllListeners()
      socket?.disconnect()
      socket = null
      config = {}
      await clearCache().catch(() => {})
      await local.clear()
      await local.set({ sitePolicy: 1 })
      clearRoom()
      refresh({ account: null, status: 'Offline', endpoint: '' })
      return {}
    case 'redeem': {
      const { code, endpoint, alternate } = address(a.invite)
      if (code.split('.')[1] !== config.pin || ![endpoint, alternate].includes(config.endpoint))
        throw Error('Invite belongs to a different host')
      return action({ type: 'redeem', code })
    }
    case 'clearCache': {
      chatEpoch++
      await clearCache()
      view.messages = []
      tell({ event: 'chat', messages: [] })
      return {}
    }
    case 'fallback': {
      if (!config.device || !internet(config.alternate) || socket?.connected)
        throw Error('Alternate route unavailable')
      const endpoint = config.endpoint
      config.endpoint = config.alternate
      config.alternate = endpoint
      await save()
      connect()
      return {}
    }
    case 'liveDelay': {
      if (!isLead() || !tab || tab === localTab || ![3, 8, 15].includes(a.delay))
        throw Error('Choose a live delay')
      const res = await chrome.tabs
        .sendMessage(tab, { target: 'liveDelay', delay: a.delay }, { frameId: 0 })
        .catch(() => null)
      if (!res?.ok) throw Error('This live broadcast has no usable seek window.')
      return {}
    }
    case 'skip': {
      if (!isLead() || !tab || tab === localTab) throw Error('Connect the leader’s video first.')
      const res = await chrome.tabs
        .sendMessage(tab, { target: 'intro' }, { frameId: 0 })
        .catch(() => null)
      if (!res?.ok) throw Error('No visible intro or recap control. Try the service’s skip button.')
      return {}
    }
    case 'edition':
      overrideEdition = view.sync?.state?.media.key
      refresh({ edition: null })
      return ready('ready')
    case 'openEpisode': {
      const m = view.sync?.state?.media
      if (!validMedia(m) || !m.url || !playableOrigin(m.url))
        throw Error('Choose a supported video')
      const origin = playableOrigin(m.url)
      if (origin !== a.origin || m.key !== a.key)
        throw Error('The title changed. Confirm the new episode.')
      if (!(await chrome.permissions.contains({ origins: [origin + '/*'] })))
        throw Error('Grant access first')
      const matches = (await chrome.tabs.query({ url: origin + '/*' })).filter(
        (t) => playableOrigin(t.url) === origin,
      )
      const current =
        matches.find((t) => t.url === m.url) || matches.find((t) => t.id === tab) || matches[0]
      const t = current
        ? await chrome.tabs.update(current.id, {
            active: true,
            ...(current.url === m.url ? {} : { url: m.url }),
          })
        : await chrome.tabs.create({ url: m.url })
      if (t.windowId && chrome.windows?.update)
        await chrome.windows.update(t.windowId, { focused: true }).catch(() => {})
      for (let attempt = 0; attempt < 70; attempt++) {
        const loaded = await chrome.tabs.get(t.id)
        if (loaded.status === 'complete' && playableOrigin(loaded.url) === origin) {
          await bind(t.id, false, origin)
          return {}
        }
        await new Promise((r) => setTimeout(r, 200))
      }
      throw Error('Finish sign-in or open the episode, then sync this tab.')
    }
    case 'attach':
      await bind(a.tab, a.lead, a.origin)
      return {}
    case 'release':
      resetPlayer()
      await ready('idle')
      return {}
    case 'local':
      await player()
      return {}

    case 'missing':
      return ready('missing')
    case 'play':
      return play(a.media, a.position)
    case 'resync':
      lastURL = ''
      await follow()
      return {}
    case 'call':
      if (
        sender.url !== root + 'call.html' ||
        !sender.tab?.id ||
        (callTab && callTab !== sender.tab.id)
      )
        return { error: 'Use your existing call window' }
      callTab = a.on ? sender.tab.id : null
      return action(a)
    case 'signal':
      if (sender.url !== root + 'call.html' || sender.tab?.id !== callTab)
        return { error: 'Join the call first' }
      return action(a)
    case 'dismiss':
      notice('')
      return {}
    default:
      return action(a)
  }
}
const init = (async () => {
  const data = await local.get(['profile', 'config', 'room', 'sitePolicy'])
  if (data.sitePolicy !== 1) {
    // An upgrade requires fresh site consent, including previously granted streaming sites.
    const optional = chrome.runtime.getManifest().optional_host_permissions || []
    const { origins = [] } = await chrome.permissions.getAll()
    const stale = origins.filter((p) => optional.includes(p))
    if (stale.length) await chrome.permissions.remove({ origins: stale })
    await chrome.storage.session.remove(['tab', 'boundOrigin'])
    await local.set({ sitePolicy: 1 })
  }
  if (data.config?.token) {
    await local.remove(['config', 'profile', 'room'])
    notice('Security update. Pair again with a new private code or guest link.')
  }
  if (data.config?.device && data.config?.pin) {
    config = data.config
    const saved = await chrome.storage.session.get(['tab', 'boundOrigin'])
    if (saved.tab && saved.boundOrigin) {
      const t = await chrome.tabs.get(saved.tab).catch(() => null)
      if (t && playableOrigin(t.url) === saved.boundOrigin) {
        tab = saved.tab
        view.boundOrigin = saved.boundOrigin
      }
    }
    if (data.profile) delete data.profile.library
    view.account = data.profile
    view.room = data.room
    view.tab = tab
    if (view.room && view.account)
      view.messages = await read(roomKey(), view.room.rules?.days).catch(() => [])
    connect()
  }
})()
chrome.runtime.onConnect.addListener((port) => {
  const sender = port.sender
  if (
    port.name !== 'local-player' ||
    sender?.id !== chrome.runtime.id ||
    sender.url !== playerURL ||
    sender.frameId !== 0 ||
    !sender.tab?.id
  )
    return port.disconnect()
  const id = sender.tab.id
  if (localPort && localTab !== id) resetPlayer()
  localPort = port
  localTab = id
  port.onDisconnect.addListener(() => {
    if (localPort !== port) return
    localPort = undefined
    localTab = undefined
    if (tab === id) {
      resetPlayer()
      ready('idle')
    }
  })
  init
    .then(() => {
      if (localPort === port) return bind(id, false)
    })
    .catch(() => notice('Reopen the local player.'))
})
chrome.runtime.onMessage.addListener((a, sender, reply) => {
  if (!a || sender.id !== chrome.runtime.id || typeof a.type !== 'string' || a.target || a.event)
    return
  init.then(() => handle(a, sender)).then(reply, (e) => reply({ error: e.message }))
  return true
})
