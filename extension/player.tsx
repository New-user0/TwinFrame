import { useState, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { Brand, useView, send } from './common'
import { startController, type Media } from './controller'
import { Subtitles } from 'lucide-react'

type Entry = { media: Media; file: File }
let files: Entry[] = [],
  active: Media | undefined,
  video: HTMLVideoElement,
  blob = '',
  subtitles = ''
let show: (title: string) => void
let selection = 0,
  missing = ''
function clearFiles() {
  missing = ''
  selection++
  files = []
  active = undefined
  video.pause()
  video.querySelector('track')?.remove()
  video.removeAttribute('src')
  video.load()
  if (blob) URL.revokeObjectURL(blob)
  if (subtitles) URL.revokeObjectURL(subtitles)
  blob = subtitles = ''
}
function open(media: Media) {
  const entry = files.find((e) => e.media.key === media.key)
  if (!entry) {
    if (missing === media.key) return
    missing = media.key
    video.pause()
    show('Different file · choose the matching copy of ' + media.title)
    send('missing')
    return
  }
  missing = ''
  const url = URL.createObjectURL(entry.file)
  if (blob.startsWith('blob:')) URL.revokeObjectURL(blob)
  if (active?.key !== media.key) video.querySelector('track')?.remove()
  active = media
  show(entry.file.name)
  blob = url
  video.src = url
  video.load()
}
async function identify(file: File): Promise<Entry> {
  const sample = await new Blob([file.slice(0, 65536), file.slice(-65536)]).arrayBuffer()
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', sample)), (v) =>
    v.toString(16).padStart(2, '0'),
  ).join('')
  return {
    file,
    media: {
      site: 'file',
      key: 'file:' + file.size + '-' + hash,
      title: 'Local video ' + (files.length + 1),
      url: '',
    },
  }
}
function App() {
  const v = useView(),
    t = v.sync?.state?.media,
    lead = v.self === v.sync?.leader
  const [title, setTitle] = useState('Choose videos from this device'),
    [list, setList] = useState<Entry[]>([])
  const [error, setError] = useState('')
  const ref = useRef<HTMLVideoElement>(null)
  function forget() {
    clearFiles()
    setList([])
    setTitle('Choose videos from this device')
    setError('')
  }
  useEffect(() => {
    if (video) forget()
  }, [v.room?.id])
  useEffect(() => {
    video = ref.current!
    show = setTitle
    const receive = startController({
      player: () => video,
      ad: () => false,
      identity: () => active,
      select: (target) => {
        const m = target.state.media
        if (m.site === 'file' && active?.key !== m.key) open(m)
      },
      next: () => {
        if (active?.site !== 'file') return
        const next = files[files.findIndex((e) => e.media.key === active?.key) + 1]
        if (next) send('play', { media: next.media })
      },
    })
    const port = chrome.runtime.connect({ name: 'local-player' })
    port.onMessage.addListener(receive)
    port.onDisconnect.addListener(() => {
      video.pause()
      setError('Local connection closed. Reopen the player to reconnect.')
    })
    return () => port.disconnect()
  }, [])
  function move(i: number, d: number) {
    const order = [...files]
    const [entry] = order.splice(i, 1)
    order.splice(i + d, 0, entry)
    files = order.map((e, j) => ({ ...e, media: { ...e.media, title: 'Local video ' + (j + 1) } }))
    setList(files)
  }
  async function load(input: HTMLInputElement) {
    if ((input.files?.length || 0) > 100) {
      input.value = ''
      setError('Choose up to 100 videos at once.')
      return
    }
    const picked = Array.from(input.files || [])
      .filter((f) => /\.(webm|mp4|mov|mkv|ogv|m4v)$/i.test(f.name))
      .sort((a, b) =>
        a.name.localeCompare(b.name, undefined, {
          numeric: true,
        }),
      )
    input.value = ''
    if (!picked.length) {
      setError('No video files found')
      return
    }
    forget()
    const current = selection
    for (const file of picked) {
      const entry = await identify(file)
      if (current !== selection) return
      files.push(entry)
    }
    setList(files)
    setError('')
    if (t?.site === 'file' && files.some((e) => e.media.key === t.key)) {
      open(t)
      send('resync')
    } else if (lead && files.length > 1) setTitle('Review the order, then start the series')
    else if (lead) send('play', { media: files[0].media })
    else if (!v.room) open(files[0].media)
    else if (t?.site === 'file') open(t)
    else setTitle('Waiting for the leader to select a matching file')
    input.value = ''
  }
  async function subtitle(input: HTMLInputElement) {
    const file = input.files?.[0]
    if (!file) return
    input.value = ''
    const current = selection
    if (!active || !/[.](?:vtt|srt)$/i.test(file.name) || file.size > 2 * 1024 * 1024) {
      setError('Open a video and choose an SRT or VTT under 2 MB.')
      return
    }
    let text = await file.text()
    if (current !== selection) return
    if (!text.startsWith('WEBVTT'))
      text = 'WEBVTT\n\n' + text.replace(/(\d\d:\d\d:\d\d),(\d{3})/g, '$1.$2')
    video.querySelector('track')?.remove()
    if (subtitles) URL.revokeObjectURL(subtitles)
    const track = document.createElement('track')
    track.kind = 'subtitles'
    track.label = file.name
    track.default = true
    track.src = subtitles = URL.createObjectURL(new Blob([text], { type: 'text/vtt' }))
    video.append(track)
    track.track.mode = 'showing'
    input.value = ''
  }
  return (
    <main className="wide">
      <div className="line">
        <Brand />
        <small>
          {v.room?.name} · {v.status}
        </small>
      </div>
      <div className="bar">
        <label className="pick primary">
          Open videos
          <input
            hidden
            type="file"
            accept=".mp4,.mov,.m4v,.webm,.ogv,.mkv"
            multiple
            onChange={(e) => load(e.target)}
          />
        </label>
        <button
          disabled={!list.length}
          onClick={() => {
            forget()
            send('missing')
          }}
        >
          Clear files
        </button>
        <label className="pick">
          <Subtitles size={16} /> Subtitles
          <input hidden type="file" accept=".srt,.vtt" onChange={(e) => subtitle(e.target)} />
        </label>
        <small>
          Only the videos you pick are available. The room sees a matching ID, file size and episode
          number. Names and contents stay on this device.
        </small>
      </div>
      <video
        ref={ref}
        controls
        playsInline
        onLoadedData={() => setError('')}
        onError={() =>
          setError('Cannot play this file. Check the format or reconnect to the host.')
        }
      />
      <div className="bar">
        <h2>{title}</h2>
        {lead && list.length > 1 && !active && (
          <button className="primary" onClick={() => send('play', { media: files[0].media })}>
            Start series
          </button>
        )}
        {t?.site === 'file' && list.length > 0 && (
          <small>
            {list.some((x) => x.media.key === t.key)
              ? 'Matching copy selected'
              : 'Different copy · select the matching video'}
          </small>
        )}
        {v.sync?.held && <small>Waiting for players</small>}
      </div>
      {error && <div className="notice">{error}</div>}
      <div className="strip">
        {list.map((e, i) => (
          <div className="tf-file" key={i}>
            <button disabled={!i} title="Earlier" onClick={() => move(i, -1)}>
              ←
            </button>
            <button
              className={e.media.key === t?.key ? 'selected' : ''}
              disabled={!!v.room && !lead}
              onClick={() => (v.room ? send('play', { media: e.media }) : open(e.media))}
            >
              {i + 1} · {e.file.name}
            </button>
            <button title="Later" disabled={i + 1 === list.length} onClick={() => move(i, 1)}>
              →
            </button>
          </div>
        ))}
      </div>
    </main>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
