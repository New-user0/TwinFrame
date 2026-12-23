import { api as chrome } from './api'
import { Avatar, Chat, Preferences, Batch, Waiting, popChat, usePreferences } from './Social'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Settings,
  Video,
  Share2,
  MonitorPlay,
  FolderOpen,
  Copy,
  ChevronLeft,
  Play,
  Pause,
  RefreshCcw,
  Users,
  LogOut,
  ListPlus,
  MessageCircle,
  Library,
  Check,
  X,
  Crown,
  Plus,
} from 'lucide-react'
import { Brand, send, useView, time } from './common'
import { siteOrigins, playableOrigin } from '../shared/media'
import { Matinee } from './Matinee'
import { invitation, internet, joinLink, qualityNames, driftText } from '../shared/connection'

const icon = 16
function App() {
  const v = useView(),
    a = v.account,
    r = v.room,
    s = v.sync,
    state = s?.state
  const [section, setSection] = useState('Chat'),
    [error, setError] = useState(''),
    [code, setCode] = useState(''),
    [destination, setDestination] = useState(''),
    [purpose, setPurpose] = useState('')
  const [name, setName] = useState(''),
    [invite, setInvite] = useState(''),
    [share, setShare] = useState(''),
    [copy, copied] = useState(false)
  const review = invite.startsWith('https://')
  const [checking, setChecking] = useState(false)
  const [reachable, setReachable] = useState('')
  const lead = !!s && s.leader === v.self,
    owner = !!a && a.id === r?.owner,
    online = v.status === 'Online'
  const [pref] = usePreferences(),
    [read, mark] = useState(0)
  const last = v.messages.at(-1)?.id || 0
  useEffect(() => {
    if (section === 'Chat') mark(last)
  }, [last, section])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!r || !e.altKey || e.ctrlKey || e.shiftKey) return
      const dest: Record<string, string> = { c: 'Chat', p: 'People', l: 'Library' }
      const k = e.key.toLowerCase()
      if (k === 'r') cmd('resync')
      else if (dest[k]) setSection(dest[k])
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [r?.id])
  useEffect(() => {
    setSection('Chat')
    setCode('')
    mark(0)
    setName('')
    setInvite('')
  }, [r?.id])
  const self = s?.peers.find((p) => p.id === v.self)
  const quality = v.quality || 0
  const submitting = ['Connecting', 'Comparing', 'Approval'].includes(v.status)
  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      copied(true)
    } catch {
      setError('Select the link below and copy it manually.')
    }
  }
  async function cmd(type: string, data: object = {}) {
    setError('')
    try {
      const res = await send(type, data)
      if (res?.error) {
        setError(res.error)
        return false
      }
      if (res?.code) {
        const dest = internet(res.endpoint) ? res.endpoint : v.endpoint
        const text =
          type === 'invite'
            ? joinLink(dest, res.code, res.alternate, res.session)
            : invitation(dest, res.code)
        setShare(text)
        setDestination(dest)
        setCode(res.code)
        setPurpose(type)
        copied(false)
        if (type === 'invite') await copyText(text)
      }
      return true
    } catch (e) {
      setError(String(e))
      return false
    }
  }
  const [site, setSite] = useState('')
  const [grants, setGrants] = useState<string[]>([])
  useEffect(() => {
    const update = async () => setGrants((await chrome.permissions.getAll()).origins || [])
    void update()
    chrome.permissions.onAdded.addListener(update)
    chrome.permissions.onRemoved.addListener(update)
    return () => {
      chrome.permissions.onAdded.removeListener(update)
      chrome.permissions.onRemoved.removeListener(update)
    }
  }, [])
  const [detected, detect] = useState('')
  async function current() {
    const [t] = await chrome.tabs.query({ active: true, currentWindow: true })
    if (
      t?.url === location.href ||
      t?.id === (await chrome.tabs.getCurrent())?.id ||
      (!chrome.runtime.getManifest().side_panel && !(globalThis as any).browser?.sidebarAction)
    ) {
      const { launcherTab } = await chrome.storage.session.get('launcherTab')
      if (typeof launcherTab === 'number') return chrome.tabs.get(launcherTab)
    }
    return t
  }
  useEffect(() => {
    let active = true
    const update = async () => {
      const t = await current().catch(() => null)
      if (!active) return
      const found = playableOrigin(t?.url)
      const origin = found && grants.includes(found + '/*') ? found : ''
      detect(origin)
      if (origin) setSite(origin)
    }
    void update()
    chrome.tabs.onActivated.addListener(update)
    chrome.tabs.onUpdated.addListener(update)
    return () => {
      active = false
      chrome.tabs.onActivated.removeListener(update)
      chrome.tabs.onUpdated.removeListener(update)
    }
  }, [grants])
  const picker = detected ? (
    <small>Ready · {new URL(detected).hostname}</small>
  ) : (
    <select
      aria-label="Video site"
      value={site}
      onChange={(e) => setSite(e.target.value)}
      className="site-select"
    >
      <option value="">Choose video site…</option>
      {siteOrigins().map((origin: string) => (
        <option value={origin} key={origin}>
          {new URL(origin).hostname}
          {grants.includes(origin + '/*') ? '  ·  Approved' : ''}
        </option>
      ))}
    </select>
  )
  const target = playableOrigin(state?.media.url)
  async function openEpisode() {
    if (!target) return
    try {
      const origins = [target + '/*']
      if (!grants.includes(origins[0]) && !(await chrome.permissions.request({ origins })))
        return setError('Site access declined.')
      await cmd('openEpisode', { origin: target, key: state?.media.key })
    } catch {
      setError('Check site access and try again.')
    }
  }
  async function attach(start = false) {
    setError('')
    if (!siteOrigins().includes(site)) return setError('Choose the site for this video first.')
    try {
      const origins = [site + '/*']
      const granted = grants.includes(origins[0])
      if (!granted && !(await chrome.permissions.request({ origins })))
        return setError('Site access declined.')
      const t = await current()
      if (!t?.id || playableOrigin(t.url) !== site) {
        if (!granted) await chrome.permissions.remove({ origins })
        return setError('Open a playing video on ' + new URL(site).hostname + ' and try again.')
      }
      if (start && !r && !(await createRoom())) return
      if (
        (await cmd('attach', { tab: t.id, lead: start || lead, origin: site })) &&
        start &&
        !locked
      )
        await cmd('invite')
    } catch {
      setError('Could not connect this tab. Check browser site access.')
    }
  }
  const [locked, lock] = useState(false),
    [shared, shareControl] = useState(false),
    [chatEnabled, allowChat] = useState(true),
    [reactEnabled, allowReact] = useState(true)
  async function createRoom() {
    if (
      !(await cmd('create', {
        name: name.trim() || 'Movie night',
        locked,
        shared,
        chat: chatEnabled,
        reactions: reactEnabled,
      }))
    )
      return false
    return true
  }
  const go = (x: string) => {
    setSection(x)
    setError('')
  }
  const options = (
    <>
      <h2>{a?.name}</h2>
      <Preferences v={v} cmd={cmd} />
      {online && <small>Encrypted to host · Device approval required</small>}
      <small className="endpoint">{v.endpoint}</small>
      {online && (
        <div className="meter">
          <div className="line">
            <b>{v.route}</b>
            <span>{qualityNames[quality]}</span>
          </div>
          <div className="samples" aria-label="Recent round-trip times">
            {v.samples?.map((n, i) => (
              <i key={i} style={{ height: Math.max(3, Math.min(38, n / 6)) }} title={n + ' ms'} />
            ))}
          </div>
          <div className="line">
            <small>Ping {v.latency ?? '—'} ms</small>
            <small>Jitter {v.jitter ?? '—'} ms</small>
          </div>
          {v.trials?.map((t) => (
            <small key={t.route} className="block">
              {t.route} · {t.score} ms join score
            </small>
          ))}
          {v.trials && (
            <small>Join score combines median round trip and jitter. Lower is better.</small>
          )}
        </div>
      )}
      <button onClick={() => cmd('link')} disabled={!online}>
        Pair another device
      </button>
      {a?.devices.map((d) => (
        <div className="line" key={d.id}>
          <span>
            {d.label} {d.id === a.device ? '· This device' : ''}
          </span>
          {d.id !== a.device && <button onClick={() => cmd('revoke', { id: d.id })}>Revoke</button>}
        </div>
      ))}
      {lead && s && (
        <>
          <h3>Room controls</h3>
          <label>
            <input
              type="checkbox"
              checked={s.shared}
              onChange={() => cmd('settings', { shared: !s.shared, wait: s.wait })}
            />{' '}
            Everyone can control playback
          </label>
          <label>
            <input
              type="checkbox"
              checked={s.wait}
              onChange={() => cmd('settings', { wait: !s.wait, shared: s.shared })}
            />{' '}
            Pause together when buffering
          </label>
        </>
      )}
      <h3>Approved video sites</h3>
      {!grants.length && <small>No sites approved.</small>}
      {grants.map((pattern) => (
        <div key={pattern} className="line">
          <span>{pattern.slice(8, -2)}</span>
          <button
            onClick={async () => {
              await chrome.permissions.remove({ origins: [pattern] })
            }}
          >
            Remove
          </button>
        </div>
      ))}
      <button
        onClick={async () => {
          if (v.tab) await cmd('release')
          const { origins = [] } = await chrome.permissions.getAll()
          if (origins.length) await chrome.permissions.remove({ origins })
          setError('Cleared video site access. Choose Sync this tab to grant it again.')
        }}
      >
        Clear video site access
      </button>
      {v.tab && <button onClick={() => cmd('release')}>Disconnect video tab</button>}
      {r && (
        <button onClick={() => cmd('leave')}>
          <LogOut size={icon} /> Leave room
        </button>
      )}
      <button className="danger" onClick={() => cmd('forget')}>
        Sign out on this device
      </button>
    </>
  )
  const notice = error || v.notice
  return (
    <main
      className={[
        'panel',
        pref.still && 'tf-still',
        pref.contrast && 'tf-contrast',
        pref.large && 'tf-large',
        pref.focus && section === 'Chat' && r && 'tf-focus',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <header>
        <Brand />
        <div className="flex items-center gap-2">
          <button
            className={'quality q' + quality}
            title="Network details"
            onClick={() => {
              if (a) go(section === 'Settings' ? 'Chat' : 'Settings')
            }}
            disabled={!a}
          >
            <i aria-hidden="true">
              <b />
              <b />
              <b />
            </i>
            {online && v.latency != null
              ? qualityNames[quality] + ' · ' + v.latency + ' ms'
              : v.status}
          </button>
          {a && (
            <button
              title="Settings"
              className="bare"
              onClick={() => {
                if (online) cmd('refresh')
                go(section === 'Settings' ? 'Chat' : 'Settings')
              }}
            >
              <Settings size={18} />
            </button>
          )}
        </div>
      </header>
      {a && !online && !submitting && (
        <div className="notice">
          Start the Windows host and check its connection.{' '}
          {v.fallback && <button onClick={() => cmd('fallback')}>Use alternate route</button>}
        </div>
      )}
      {notice && (
        <div className="notice">
          {notice}
          <button
            className="bare"
            onClick={() => {
              setError('')
              send('dismiss')
            }}
          >
            <X size={15} />
          </button>
        </div>
      )}
      {code && (
        <div className="invite stack">
          <b>
            {purpose === 'link'
              ? 'Private device link · Do not share'
              : internet(destination)
                ? 'Guest link · One use · 5 min'
                : 'Local link · One use · 5 min'}
          </b>
          {purpose === 'invite' && copy && (
            <small role="status">Link copied. Send it privately to one friend.</small>
          )}
          <input readOnly value={share} onFocus={(e) => e.target.select()} />
          {purpose === 'invite' && !internet(destination) && (
            <small>
              Different networks? Enable Internet guests in the desktop app and create a new invite.
            </small>
          )}
          <div className="flex gap-2">
            <button
              onClick={async () => {
                await copyText(share)
              }}
            >
              {copy ? <Check size={icon} /> : <Copy size={icon} />}{' '}
              {copy ? 'Copied' : purpose === 'link' ? 'Copy code' : 'Copy link'}
            </button>
            <button
              onClick={() => {
                cmd('cancel', { code })
                setCode('')
              }}
            >
              Revoke
            </button>
            <button onClick={() => setCode('')}>Hide</button>
          </div>
        </div>
      )}
      {!a ? (
        <div className="scroll stack welcome">
          {chrome.runtime.getURL('') !== 'chrome-extension://kmcodejeophehoglponofcnalfimmakd/' && (
            <label>
              Ask the host to allow this browser origin under Security for this session.
              <input
                readOnly
                value={chrome.runtime.getURL('').replace(/\/$/, '')}
                onFocus={(e) => e.target.select()}
              />
            </label>
          )}
          {v.status !== 'Approval' && <Matinee />}
          <div>
            <h1>{review ? 'You’re invited.' : 'Take a seat.'}</h1>
            <p>
              {review
                ? 'Choose the name your friends will see.'
                : 'Join a room with a link or pair your own browser.'}
            </p>
          </div>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              cmd('pair', { name, invite })
            }}
          >
            <label>
              Your name
              <input
                value={name}
                required
                maxLength={32}
                placeholder="Display name"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              Invite link or private code
              <input
                required
                maxLength={512}
                value={invite}
                autoComplete="off"
                placeholder="Paste the code from your host"
                onChange={(e) => {
                  setInvite(e.target.value)
                }}
              />
            </label>
            {invite.includes('.trycloudflare.com') && (
              <small>
                Room data is encrypted to the host. The relay can see connection metadata.
              </small>
            )}
            <button className="primary" disabled={submitting}>
              {submitting ? v.status + '…' : review ? 'Join watch party' : 'Connect to Twinframe'}
            </button>
            {v.status === 'Approval' && (
              <button type="button" onClick={() => cmd('forget')}>
                Cancel pairing
              </button>
            )}
            {invite.trim() && !submitting && (
              <button
                type="button"
                disabled={checking}
                onClick={async () => {
                  setChecking(true)
                  if (await cmd('checkHost', { invite })) setReachable(invite)
                  else setReachable('')
                  setChecking(false)
                }}
              >
                {checking
                  ? 'Checking host…'
                  : reachable === invite
                    ? 'Host reachable'
                    : 'Check connection'}
              </button>
            )}
          </form>
          <small>
            {review
              ? 'Only accept links from a host you trust.'
              : 'Hosting? Use Copy private code in Twinframe Studio.'}
          </small>
        </div>
      ) : section === 'Settings' ? (
        <div className="scroll stack">
          <button className="bare self-start" onClick={() => go('Chat')}>
            <ChevronLeft size={16} /> Back
          </button>
          {options}
        </div>
      ) : !r ? (
        <div className="scroll stack">
          <h1>Your rooms</h1>
          <p>Signed in as {a.name}</p>
          {a.rooms.map((room) => (
            <button key={room.id} onClick={() => cmd('join', { id: room.id })}>
              <Play size={icon} />
              {room.name}
            </button>
          ))}
          {a.admin === 1 && (
            <>
              <h3>Create a room</h3>
              {picker}
              <button disabled={!online} className="primary" onClick={() => attach(true)}>
                {locked ? 'Start locked party' : 'Start party & copy invite'}
              </button>
              <details>
                <summary>Party options</summary>
                <div className="stack">
                  <label>
                    <input
                      type="checkbox"
                      checked={shared}
                      onChange={() => shareControl(!shared)}
                    />{' '}
                    Everyone controls playback
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={chatEnabled}
                      onChange={() => allowChat(!chatEnabled)}
                    />{' '}
                    Allow chat
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={reactEnabled}
                      onChange={() => allowReact(!reactEnabled)}
                    />{' '}
                    Allow reactions
                  </label>
                  <label>
                    <input type="checkbox" checked={locked} onChange={() => lock(!locked)} /> Start
                    locked
                  </label>
                </div>
              </details>
              <form
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault()
                  createRoom()
                }}
              >
                <input
                  placeholder="Room name"
                  required
                  maxLength={60}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                <button className="primary">
                  <Plus size={icon} /> Create room
                </button>
              </form>
            </>
          )}
          <h3>Have an invite?</h3>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              cmd('redeem', { invite })
            }}
          >
            <input
              maxLength={512}
              placeholder="Paste invite"
              required
              value={invite}
              onChange={(e) => setInvite(e.target.value)}
            />
            <button>Join room</button>
          </form>
        </div>
      ) : (
        <>
          <div className="roomline line px-4 pt-4">
            <h2 className="truncate">{r.name}</h2>
            <button title="Pop out chat" onClick={() => popChat()}>
              <MessageCircle size={16} />
            </button>
            {a.admin === 1 && (owner || lead) && (
              <button
                className="inviteButton"
                title="Copy a single-use invite link"
                disabled={!online || r.rules?.locked}
                onClick={() => cmd('invite')}
              >
                <Share2 size={icon} /> Invite
              </button>
            )}
          </div>
          <div className="now stack">
            {state && (
              <>
                <div className="line">
                  <small>
                    {s?.held ? 'Waiting for players' : state.playing ? 'Playing' : 'Paused'} ·{' '}
                    {time(state.position)}
                  </small>
                  <small>{state.media.site.toUpperCase()}</small>
                </div>
                <div className="line">
                  <strong className="truncate">{state.media.title}</strong>
                  {(lead || s?.shared) && (
                    <button
                      className="bare"
                      title="Toggle playback"
                      onClick={() =>
                        cmd('control', {
                          key: state.media.key,
                          position:
                            state.position +
                            (state.playing && !s?.held
                              ? (Math.max(0, Date.now() - (v.received ?? Date.now())) *
                                  state.rate) /
                                1000
                              : 0),
                          rate: state.rate,
                          playing: !state.playing,
                        })
                      }
                    >
                      {state.playing ? <Pause size={18} /> : <Play size={18} />}
                    </button>
                  )}
                  <button className="bare" title="Resync" onClick={() => cmd('resync')}>
                    <RefreshCcw size={15} />
                  </button>
                </div>
              </>
            )}
            {!state && (
              <small>
                {lead
                  ? 'Choose a screen to start watching'
                  : 'Waiting for the leader to pick a title'}
              </small>
            )}
            {state && (
              <div className="readings">
                <span title="Player position relative to the room">
                  {self?.status === 'ready' ? driftText(self?.drift) : self?.status || 'Waiting'}
                </span>
                <span>Jitter {v.jitter != null ? v.jitter + ' ms' : '—'}</span>
              </div>
            )}
            <Waiting v={v} cmd={cmd} />
            {target &&
              (!v.tab ||
                v.boundOrigin !== target ||
                self?.status === 'missing' ||
                self?.status === 'blocked') && (
                <button onClick={openEpisode}>Open episode · {new URL(target).hostname}</button>
              )}
            {self?.live && (
              <div className="line">
                <small>
                  Live · {s?.edge == null ? 'checking delay' : s.edge.toFixed(1) + ' s behind'}
                </small>
                {lead &&
                  [3, 8, 15].map((delay) => (
                    <button key={delay} onClick={() => cmd('liveDelay', { delay })}>
                      {delay} s
                    </button>
                  ))}
              </div>
            )}
            {lead && target && v.tab && !self?.live && (
              <button onClick={() => cmd('skip')}>Skip intro or recap</button>
            )}
            {picker}
            <div className="flex gap-2">
              <button className="primary grow" onClick={() => attach()}>
                <MonitorPlay size={icon} />
                {lead && v.tab ? 'Change title' : 'Sync this tab'}
              </button>
              <button onClick={() => cmd('local')}>
                <FolderOpen size={icon} /> Local
              </button>
            </div>
            {s?.peers.find((p) => p.id === v.self)?.status === 'blocked' && (
              <small>
                {state?.media.site === 'netflix'
                  ? 'Netflix control unavailable. Use the Netflix player to match the room position, then resync.'
                  : 'Press play on the video to allow playback.'}
              </small>
            )}
          </div>
          <nav>
            {[
              ['Chat', MessageCircle],
              ['People', Users],
              ['Library', Library],
            ].map(([text, Icon]) => (
              <button
                key={String(text)}
                className={section === text ? 'active' : ''}
                onClick={() => go(String(text))}
              >
                <Icon size={15} />
                {String(text)}
                {text === 'Chat' && !pref.quiet && last !== read
                  ? ' · ' + v.messages.slice(v.messages.findIndex((m) => m.id === read) + 1).length
                  : ''}
                {text === 'People' ? ' ' + (s?.peers.length || 0) : ''}
              </button>
            ))}
          </nav>
          {section === 'Chat' ? (
            <Chat key={r.id} v={v} cmd={cmd} />
          ) : section === 'People' ? (
            <div className="scroll stack">
              <button
                onClick={() => chrome.tabs.create({ url: chrome.runtime.getURL('call.html') })}
              >
                <Video size={icon} /> Open voice & video
              </button>
              {owner && a.admin === 1 && !r.rules?.locked && <Batch v={v} cmd={cmd} />}
              {s?.peers.map((p) => (
                <div key={p.id} className="line person">
                  <Avatar person={r.roster.find((u) => u.id === p.uid)} />
                  <div className="min-w-0">
                    <b>
                      {p.name} {p.id === v.self ? '(you)' : ''}
                    </b>
                    <small className="block">
                      {p.status}
                      {p.route ? ' · ' + p.route : ''}
                      {' · ' + qualityNames[p.quality || 0]}
                      {p.call ? ' · In call' : ''}
                    </small>
                    <small className="block">
                      Ping {p.latency ?? '—'} ms · Jitter {p.jitter ?? '—'} ms
                    </small>
                    <small className="drift">{driftText(p.drift)}</small>
                  </div>
                  {p.id === s.leader ? (
                    <Crown size={18} color="#ffad80" />
                  ) : (
                    (lead || owner) && (
                      <button onClick={() => cmd('transfer', { id: p.id })}>Make leader</button>
                    )
                  )}
                </div>
              ))}
              {owner && (
                <>
                  <h3>Room members</h3>
                  {r.roster
                    .filter((u) => u.id !== a.id)
                    .map((u) => (
                      <div key={u.id} className="line">
                        {u.name}
                        <button
                          onClick={() =>
                            cmd('mute', { id: u.id, on: !r.rules?.muted.includes(u.id) })
                          }
                        >
                          {r.rules?.muted.includes(u.id) ? 'Unmute' : 'Mute'}
                        </button>
                        <button onClick={() => cmd('remove', { id: u.id })}>Remove</button>
                      </div>
                    ))}
                </>
              )}
            </div>
          ) : (
            <div className="scroll stack">
              {r.rules?.days === -1 && (
                <small>The watchlist and viewing history are paused during private sessions.</small>
              )}
              {state && r.rules?.days !== -1 && (
                <button onClick={() => cmd('queue', { media: state.media })}>
                  <ListPlus size={icon} /> Add current title to watchlist
                </button>
              )}
              {(
                [
                  ['Watchlist', v.shelf?.queue],
                  ['Continue watching', v.shelf?.history],
                ] as const
              ).map(([title, items]) =>
                items?.length ? (
                  <div key={title} className="stack">
                    <h3>{title}</h3>
                    {items.map((m) => (
                      <div className="line" key={m.key}>
                        <div className="min-w-0">
                          <div className="truncate">{m.title}</div>
                          <small>
                            {m.site} · {time(m.position || 0)}
                          </small>
                        </div>
                        {title === 'Watchlist' && (
                          <button
                            title="Vote"
                            aria-pressed={m.votes?.includes(a.id) || false}
                            onClick={() =>
                              cmd('vote', { key: m.key, on: !m.votes?.includes(a.id) })
                            }
                          >
                            ↑ {m.votes?.length || 0}
                          </button>
                        )}
                        {lead && m.together != null && (
                          <button
                            title="Resume together"
                            onClick={() => cmd('play', { media: m, position: m.together })}
                          >
                            All · {time(m.together)}
                          </button>
                        )}
                        {lead && (
                          <button
                            title="Watch next"
                            onClick={() => cmd('play', { media: m, position: m.position })}
                          >
                            <Play size={16} />
                          </button>
                        )}
                        {title === 'Watchlist' && (
                          <button
                            title="Remove"
                            onClick={() => cmd('queue', { media: m, remove: true })}
                          >
                            <X size={15} />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                ) : null,
              )}
              <small>
                Open the matching website or select your own video files. Only the leader changes
                titles.
              </small>
            </div>
          )}
        </>
      )}
    </main>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
