import { api as chrome } from './api'
import { useEffect, useState, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { send, useView, View, Named, Message, Rules } from './common'
import { joinLink } from '../shared/connection'
import { Search, Send, Reply, Smile, EyeOff } from 'lucide-react'
type Command = (type: string, data?: object) => Promise<boolean>
const icons = ['🌙', '🎬', '🦊', '🐼', '🍿', '🐈', '🦉', '🐋', 'Initial'],
  colors = ['#ffca5c', '#9ee2d0', '#b4bcff', '#f6b3ca', '#ffb086', '#8fcaff']
const stickers = ['🍿', '❤️', '🎉', '🫣', '🥹', '🤣']
const descriptions = ['Popcorn', 'Heart', 'Confetti', 'Peek', 'Happy tears', 'Laughing']
function stickerPath(id: number) {
  return chrome.runtime.getURL('stickers/' + id + '.gif')
}
const quick = ['❤️', '😂', '😮', '👏', '🍿', '🔥', '🥹', '💯', '💔', '🎉', '🤯', '🤣']
const defaults = {
  large: false,
  contrast: false,
  still: false,
  quiet: false,
  hide: false,
  focus: false,
  favorites: quick.slice(0, 6),
}
export function usePreferences() {
  const [pref, set] = useState(defaults)
  useEffect(() => {
    chrome.storage.local
      .get('preferences')
      .then((x) => set({ ...defaults, ...(x.preferences as typeof defaults) }))
    const changed = (c: any) => {
      if (c.preferences) set({ ...defaults, ...c.preferences.newValue })
    }
    chrome.storage.onChanged.addListener(changed)
    return () => chrome.storage.onChanged.removeListener(changed)
  }, [])
  return [
    pref,
    (patch: Partial<typeof defaults>) => {
      const preferences = { ...pref, ...patch }
      set(preferences)
      chrome.storage.local.set({ preferences })
    },
  ] as const
}
export function Avatar({ person }: { person?: Named }) {
  return (
    <span className="tf-avatar" style={{ borderColor: colors[person?.color || 0] }}>
      {person?.avatar === 8
        ? Array.from(person.name)[0]?.toUpperCase()
        : icons[person?.avatar || 0]}
    </span>
  )
}
export function Preferences({ v, cmd }: { v: View; cmd: Command }) {
  const a = v.account!,
    r = v.room,
    rule = r?.rules
  const [pref, set] = usePreferences(),
    [name, rename] = useState(a.name),
    [avatar, face] = useState(a.profile?.avatar || 0),
    [color, tint] = useState(a.profile?.color || 0)
  const [note, result] = useState('')
  const stats = v.stats
  const rules = (patch: Partial<Rules>) => cmd('rules', patch)
  return (
    <>
      <details open>
        <summary>Profile</summary>
        <div className="stack">
          <div className="line">
            <Avatar person={{ id: a.id, name, avatar, color }} />
            <input
              maxLength={32}
              aria-label="Nickname"
              value={name}
              onChange={(e) => rename(e.target.value)}
            />
          </div>
          <div className="tf-palette">
            {icons.map((i, n) => (
              <button key={i} aria-pressed={avatar === n} onClick={() => face(n)}>
                {i}
              </button>
            ))}
          </div>
          <div className="tf-palette">
            {colors.map((i, n) => (
              <button
                aria-label={'Color ' + (n + 1)}
                style={{ color: i }}
                key={i}
                aria-pressed={color === n}
                onClick={() => tint(n)}
              >
                ●
              </button>
            ))}
          </div>
          <button
            onClick={async () => {
              if (await cmd('profile', { name, avatar, color })) result('Profile saved')
            }}
          >
            Save profile
          </button>
        </div>
      </details>
      {r && r.owner === a.id && rule && (
        <details open>
          <summary>Room privacy & moderation</summary>
          <div className="stack">
            {(
              [
                ['chat', 'Allow chat'],
                ['reactions', 'Allow reactions'],
                ['locked', 'Lock room to new arrivals'],
              ] as const
            ).map(([k, t]) => (
              <label key={k}>
                <input
                  type="checkbox"
                  checked={rule[k]}
                  onChange={() => rules({ [k]: !rule[k] })}
                />{' '}
                {t}
              </label>
            ))}
            <label>
              Slow mode
              <select
                className="site-select"
                value={rule.slow}
                onChange={(e) => rules({ slow: +e.target.value })}
              >
                {[0, 5, 15, 30].map((n) => (
                  <option key={n} value={n}>
                    {n ? n + ' seconds between messages' : 'Off'}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Keep messages & watch history
              <select
                className="site-select"
                value={rule.days}
                onChange={(e) => {
                  const days = +e.target.value
                  if (
                    days <= 0 ||
                    confirm(
                      'Permanently remove older messages and playback history from the host now?',
                    )
                  )
                    rules({ days })
                }}
              >
                {[0, -1, 1, 7, 30].map((n) => (
                  <option key={n} value={n}>
                    {n === 0
                      ? 'Until removed'
                      : n === -1
                        ? 'Private · no new history'
                        : n + ' day' + (n === 1 ? '' : 's')}
                  </option>
                ))}
              </select>
            </label>
            <small>
              Private mode hides saved history and pauses saving chat and playback. Leaving private
              mode disconnects the video. Other viewers may keep earlier copies. A lock cancels
              invitations and also prevents guests from reconnecting.
            </small>
          </div>
        </details>
      )}
      <details>
        <summary>Viewing & shortcuts</summary>
        <div className="stack">
          {(
            [
              ['large', 'Larger text'],
              ['contrast', 'High contrast'],
              ['still', 'Reduce motion'],
              ['quiet', 'Mute notifications'],
              ['hide', 'Hide reactions'],
              ['focus', 'Distraction-free chat'],
            ] as const
          ).map(([k, t]) => (
            <label key={k}>
              <input type="checkbox" checked={pref[k]} onChange={() => set({ [k]: !pref[k] })} />{' '}
              {t}
            </label>
          ))}
          <small>
            While focused in Twinframe use Alt+C for chat, Alt+R to resync, Alt+P for people or
            Alt+L for the library.
          </small>
          <b>Favorite reactions</b>
          <div className="tf-palette">
            {quick.map((x) => (
              <button
                key={x}
                aria-pressed={pref.favorites.includes(x)}
                onClick={() =>
                  set({
                    favorites: pref.favorites.includes(x)
                      ? pref.favorites.filter((v) => v !== x)
                      : [...pref.favorites.slice(-5), x],
                  })
                }
              >
                {x}
              </button>
            ))}
          </div>
        </div>
      </details>
      {stats && (
        <details>
          <summary>Playback test report</summary>
          <div className="stack">
            <small>
              Measures guest position against the room clock while playing. Excludes holds. Recovery
              starts at a title change, release from a hold or lost connection. It ends when all
              guests report under one second of drift. No titles, accounts or URLs.
            </small>
            <pre className="tf-report">
              {[
                Math.floor((Date.now() - stats.start) / 60000) +
                  ' min · ' +
                  stats.samples +
                  ' guest samples',
                stats.samples
                  ? 'Mean ' +
                    Math.round(stats.total / stats.samples) +
                    ' ms   Peak ' +
                    stats.peak +
                    ' ms'
                  : 'Waiting for guest playback',
                stats.episodes +
                  ' titles · ' +
                  stats.holds +
                  ' holds · ' +
                  stats.rejoins +
                  ' reconnects',
                stats.recovery != null
                  ? 'Recovery to <1 s · last ' +
                    stats.recovery +
                    ' ms · max ' +
                    stats.longest +
                    ' ms'
                  : 'No measured recovery yet',
              ].join('\n')}
            </pre>
            <button
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(
                    document.querySelector('.tf-report')?.textContent || '',
                  )
                  result('Report copied')
                } catch {
                  result('Select the report to copy it.')
                }
              }}
            >
              Copy test report
            </button>
          </div>
        </details>
      )}
      <button
        onClick={async () => {
          if (await cmd('clearCache'))
            result('Cache cleared on this device. Rejoining can download history again.')
        }}
      >
        Clear local chat cache
      </button>
      {note && <small role="status">{note}</small>}
    </>
  )
}
export function Batch({ v, cmd }: { v: View; cmd: Command }) {
  const [now, tick] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const [links, save] = useState<{ url: string; code: string; tag: string; expires: number }[]>([]),
    [count, num] = useState(2),
    [busy, setBusy] = useState(false),
    [note, setNote] = useState('')
  async function make() {
    setBusy(true)
    setNote('')
    try {
      for (let i = 0; i < Math.min(count, 6 - links.length); i++) {
        const x = await send('invite')
        if (!x?.code) {
          setNote(x?.error || 'Host unavailable')
          break
        }
        save((old) => [
          ...old,
          {
            tag: x.tag,
            expires: Date.now() + 300000,
            code: x.code,
            url: joinLink(x.endpoint || v.endpoint, x.code, x.alternate, x.session),
          },
        ])
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <details>
      <summary>Invite a group</summary>
      <div className="stack">
        <small>
          Send a different link to each person. Each expires in five minutes. Approve each browser
          in Studio.
        </small>
        <div className="line">
          <select className="site-select" value={count} onChange={(e) => num(+e.target.value)}>
            {[2, 3, 4, 5, 6].map((n) => (
              <option key={n} value={n}>
                {n} people
              </option>
            ))}
          </select>
          <button onClick={make} disabled={busy || links.length >= 6}>
            Create links
          </button>
        </div>
        {links.map((x, i) => {
          const record = v.invitations?.[x.tag],
            status =
              record?.status === 'Admitted'
                ? 'Admitted'
                : now >= x.expires
                  ? 'Expired'
                  : record?.status || 'Unused'
          const closed = ['Admitted', 'Expired', 'Revoked', 'Closed'].includes(status)
          return (
            <div key={x.code}>
              <small>
                {i + 1} · {record?.name} {status}
              </small>
              <div className="line">
                {!closed && (
                  <>
                    <input
                      readOnly
                      value={x.url}
                      aria-label={'Guest link ' + (i + 1)}
                      onFocus={(e) => e.target.select()}
                    />
                    <button
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(x.url)
                          setNote('Link ' + (i + 1) + ' copied')
                        } catch {
                          setNote('Select and copy the link.')
                        }
                      }}
                    >
                      Copy {i + 1}
                    </button>
                  </>
                )}
                <button
                  title={closed ? 'Dismiss' : 'Revoke'}
                  onClick={async () => {
                    if (!closed) await cmd('cancel', { code: x.code })
                    save((old) => old.filter((j) => j !== x))
                  }}
                >
                  ×
                </button>
              </div>
            </div>
          )
        })}
        <small>{note || 'See pending approvals and unused codes in Security.'}</small>
      </div>
    </details>
  )
}
export function Waiting({ v, cmd }: { v: View; cmd: Command }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if ((v.received || 0) <= Date.now()) return
    const t = setInterval(() => {
      setNow(Date.now())
      if (Date.now() >= (v.received || 0)) clearInterval(t)
    }, 100)
    return () => clearInterval(t)
  }, [v.received])
  const blockers = v.sync?.peers.filter((p) => !['ready', 'idle'].includes(p.status)) || []
  const steps: Record<string, string> = {
    ad: 'Watching an ad. The room will resume together.',
    buffering: 'Buffering',
    loading: 'Loading the episode',
    blocked: 'Press play once on the video',
    missing: 'Open the same episode and reconnect',
    edition: 'Different running time. Check the edition.',
  }
  if (v.edition)
    return (
      <div className="tf-hold">
        Running times differ by {v.edition} s. Check the cut before continuing.{' '}
        <button onClick={() => cmd('edition')}>Use this cut</button>
      </div>
    )
  if (blockers.length)
    return (
      <div className="tf-hold">
        {blockers.map((p) => (
          <div key={p.id}>
            <b>{p.name}</b> · {steps[p.status] || p.status}
          </div>
        ))}
      </div>
    )
  const left = (v.received || 0) - Math.max(now, Date.now())
  return v.sync?.state?.playing && left > 0 ? (
    <div className="tf-hold" role="status">
      Starting together in {(left / 1000).toFixed(1)} s
    </div>
  ) : null
}
export function Chat({ v, cmd }: { v: View; cmd: Command }) {
  const [pref] = usePreferences()
  const [reduced, reduce] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => reduce(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  const animate = !pref.still && !reduced
  const [draft, set] = useState(''),
    [query, filter] = useState(''),
    [reply, to] = useState<Message>(),
    [spoiler, hide] = useState(false),
    [shown, reveal] = useState<number[]>([])
  const [search, find] = useState(false),
    [extra, more] = useState(false),
    [typing, writing] = useState(''),
    [event, update] = useState(''),
    [burst, react] = useState('')
  const typed = useRef(0),
    bottom = useRef<HTMLDivElement>(null),
    input = useRef<HTMLInputElement>(null)
  const rule = v.room?.rules
  const muted = !!rule?.muted.includes(v.account?.id || '')
  const can = v.status === 'Online' && rule?.chat !== false && !muted
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'nearest' })
  }, [v.messages.length])
  useEffect(() => {
    let ta = 0,
      tb = 0,
      tc = 0
    const handler = (m: any) => {
      if (m.event !== 'activity') return
      const a = m.data
      if (a.kind === 'typing' && a.uid !== v.account?.id && !pref.quiet) {
        writing(a.name)
        clearTimeout(ta)
        ta = window.setTimeout(() => writing(''), 2300)
      }
      if (a.kind === 'event' && !pref.quiet) {
        update(a.name + ' ' + a.text)
        clearTimeout(tb)
        tb = window.setTimeout(() => update(''), 3000)
      }
      if (a.kind === 'reaction' && !pref.hide) {
        react(a.text)
        clearTimeout(tc)
        tc = window.setTimeout(() => react(''), 1700)
      }
    }
    chrome.runtime.onMessage.addListener(handler)
    return () => {
      chrome.runtime.onMessage.removeListener(handler)
      ;[ta, tb, tc].forEach(clearTimeout)
    }
  }, [v.account?.id, pref.quiet, pref.hide])
  async function post(body: string, sticker?: number) {
    if (!can || !body.trim()) return
    if (await cmd('chat', { body, reply: reply?.id, spoiler, sticker })) {
      to(undefined)
      hide(false)
      set('')
      more(false)
    }
  }
  return (
    <>
      {burst && (
        <div className="tf-burst" aria-live="polite">
          {burst}
        </div>
      )}
      {search && (
        <input
          autoFocus
          placeholder="Search this conversation"
          value={query}
          onChange={(e) => filter(e.target.value)}
        />
      )}
      <div className="scroll messages">
        {!v.messages.length && (
          <div className="empty">
            <b>{rule?.days === -1 ? 'Private conversation' : 'Say hello to the room'}</b>
            <small>
              {rule?.days === -1
                ? 'New messages are kept in memory only.'
                : 'Encrypted message history on the host PC.'}
            </small>
          </div>
        )}
        {v.messages
          .filter(
            (m) =>
              !query ||
              (!m.spoiler &&
                [m.name, m.body].join(' ').toLowerCase().includes(query.toLowerCase())),
          )
          .map((m) => {
            const person = v.room?.roster.find((p) => p.id === m.uid)
            const quoted = m.reply ? v.messages.find((x) => x.id === m.reply) : null
            return (
              <div
                key={m.id}
                className={
                  'message ' +
                  (m.uid === v.account?.id ? 'mine ' : '') +
                  (m.body.includes('@' + v.account?.name) ? 'mention' : '')
                }
              >
                <div className="byline">
                  <button
                    className="bare"
                    title="Mention"
                    onClick={() => {
                      set(draft + '@' + m.name + ' ')
                      input.current?.focus()
                    }}
                  >
                    <Avatar person={person} />
                    <b style={{ color: colors[person?.color || 0] }}>
                      {m.uid === v.account?.id ? 'You' : m.name}
                    </b>
                  </button>
                  <small>
                    {new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </small>
                  <button
                    title="Reply"
                    className="bare"
                    onClick={() => {
                      to(m)
                      input.current?.focus()
                    }}
                  >
                    <Reply size={13} />
                  </button>
                </div>
                {quoted && (
                  <small className="block">
                    ↳ {quoted.name} · {quoted.spoiler ? 'Spoiler' : quoted.body.slice(0, 48)}
                  </small>
                )}
                {m.spoiler && !shown.includes(m.id) ? (
                  <button onClick={() => reveal([...shown, m.id])}>Reveal spoiler</button>
                ) : m.sticker != null &&
                  Number.isInteger(m.sticker) &&
                  stickers[m.sticker] === m.body ? (
                  <span className="tf-sticker">
                    {animate ? (
                      <img
                        loading="lazy"
                        width="80"
                        height="80"
                        src={stickerPath(m.sticker)}
                        alt={descriptions[m.sticker]}
                      />
                    ) : (
                      m.body
                    )}
                  </span>
                ) : (
                  <span>{m.body}</span>
                )}
              </div>
            )
          })}
        <div ref={bottom} />
      </div>
      <footer>
        {(typing || event || reply || spoiler) && (
          <div className="line">
            <small>
              {reply ? 'Reply to ' + reply.name : typing ? typing + ' is typing…' : event}{' '}
              {spoiler ? ' · Spoiler' : ''}
            </small>
            {reply && (
              <button className="bare" onClick={() => to(undefined)}>
                ×
              </button>
            )}
          </div>
        )}
        <div className="line">
          {!pref.hide &&
            rule?.reactions !== false &&
            pref.favorites.map((x) => (
              <button
                key={x}
                className="emoji"
                disabled={muted}
                onClick={() => cmd('react', { text: x })}
              >
                {x}
              </button>
            ))}
          <button
            title="Search"
            className="bare"
            onClick={() => {
              find(!search)
              filter('')
            }}
          >
            <Search size={15} />
          </button>
        </div>
        {extra && (
          <div className="tf-palette">
            {stickers.map((x, i) => (
              <button title="Animated sticker" key={x} onClick={() => post(x, i)}>
                {animate ? (
                  <img width="28" height="28" alt={descriptions[i]} src={stickerPath(i)} />
                ) : (
                  x
                )}
              </button>
            ))}
          </div>
        )}
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            post(draft)
          }}
        >
          <button
            className="bare"
            title="Offline stickers"
            type="button"
            onClick={() => more(!extra)}
          >
            <Smile size={16} />
          </button>
          <input
            ref={input}
            maxLength={2000}
            placeholder={can ? 'Message the room…' : muted ? 'You are muted' : 'Chat unavailable'}
            disabled={!can}
            value={draft}
            onChange={(e) => {
              set(e.target.value)
              if (Date.now() - typed.current > 1700) {
                typed.current = Date.now()
                send('typing')
              }
            }}
          />
          <button
            className="bare"
            aria-pressed={spoiler}
            title="Spoiler"
            type="button"
            onClick={() => hide(!spoiler)}
          >
            <EyeOff size={16} />
          </button>
          <button className="primary" title="Send" disabled={!can}>
            <Send size={17} />
          </button>
        </form>
      </footer>
    </>
  )
}
export function Companion() {
  const v = useView(),
    [pref] = usePreferences(),
    [error, set] = useState('')
  const cmd: Command = async (type, data) => {
    const x = await send(type, data)
    set(x?.error || '')
    return !x?.error
  }
  return (
    <main
      className={[
        'panel companion',
        pref.still && 'tf-still',
        pref.large && 'tf-large',
        pref.contrast && 'tf-contrast',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <header>
        <b>{v.room?.name || 'Twinframe'}</b>
        <small>{v.status}</small>
      </header>
      {error && <small>{error}</small>}
      {v.room && <Chat key={v.room.id} v={v} cmd={cmd} />}
    </main>
  )
}
export async function popChat() {
  try {
    const win: Window = await (window as any).documentPictureInPicture.requestWindow({
      width: 345,
      height: 480,
    })
    for (const link of document.querySelectorAll('link[rel=stylesheet],style'))
      win.document.head.append(link.cloneNode(true))
    const root = createRoot(win.document.body)
    root.render(<Companion />)
    win.addEventListener('pagehide', () => root.unmount(), { once: true })
  } catch {
    await chrome.windows.create({
      url: chrome.runtime.getURL('companion.html'),
      type: 'popup',
      width: 360,
      height: 540,
    })
  }
}
