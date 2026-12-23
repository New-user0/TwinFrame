import { api as chrome } from './api'
import { useEffect, useState } from 'react'
import './style.css'
import type { Media, Playback } from './controller'
export interface Peer {
  duration?: number
  position?: number
  live?: boolean
  jitter?: number
  drift?: number
  route?: string
  quality?: number
  latency?: number
  id: string
  uid: string
  name: string
  status: string
  call: boolean
}
export interface Named {
  avatar?: number
  color?: number
  id: string
  name: string
}
export interface Message {
  reply?: number
  spoiler?: boolean
  sticker?: number
  private?: boolean
  id: number
  uid: string
  name: string
  at: number
  body: string
}
type Item = Media & { position: number; votes?: string[]; together?: number }
export interface Rules {
  chat: boolean
  reactions: boolean
  locked: boolean
  slow: number
  days: number
  muted: string[]
}
export interface View {
  invitations?: Record<string, { name: string; status: string }>
  stats?: {
    recovery?: number
    longest?: number
    samples: number
    total: number
    peak: number
    holds: number
    episodes: number
    rejoins: number
    start: number
  }
  edition?: number
  fallback?: string
  boundOrigin?: string
  jitter?: number
  quality?: number
  samples?: number[]
  route?: string
  trials?: { route: string; score: number }[]
  latency?: number
  received?: number
  self: string
  tab?: number
  notice: string
  status: string
  endpoint: string
  account?: Named & {
    admin: number
    profile?: { avatar: number; color: number }
    device: string
    rooms: Named[]
    devices: { id: string; label: string }[]
  }
  room?: Named & { owner: string; roster: Named[]; rules?: Rules }
  sync?: {
    state: Playback
    leader: string
    peers: Peer[]
    edge?: number
    held: boolean
    wait: boolean
    shared: boolean
  }
  messages: Message[]
  shelf?: { history: Item[]; queue: Item[] }
}
export const send = (type: string, data: object = {}) =>
  chrome.runtime.sendMessage({ type, ...data })
export function useView() {
  const [view, set] = useState<View>({ status: 'Connecting', messages: [] } as unknown as View)
  useEffect(() => {
    const listener = (m: any) => {
      if (m.event === 'view') set((v) => ({ ...v, ...m.view, messages: v.messages }))
      if (m.event === 'chat') set((v) => ({ ...v, messages: m.messages }))
    }
    chrome.runtime.onMessage.addListener(listener)
    send('view').then((v) => set(v))
    return () => chrome.runtime.onMessage.removeListener(listener)
  }, [])
  return view
}
export function Brand() {
  return (
    <div className="flex items-center gap-2 brand">
      <span className="mark">
        <svg width="32" height="26" viewBox="0 0 32 26" fill="none" aria-hidden="true">
          <rect
            x="1.5"
            y="1.5"
            width="20"
            height="17"
            rx="3"
            stroke="currentColor"
            strokeWidth="2.6"
          />
          <rect x="9" y="7" width="22" height="18" rx="3" fill="currentColor" />
          <path d="M17 11l8 5-8 5z" fill="#122027" />
        </svg>
      </span>
      Twinframe
    </div>
  )
}
export function time(s: number) {
  const h = Math.floor(s / 3600),
    m = Math.floor(s / 60) % 60
  return (
    (h ? h + ':' : '') +
    String(m).padStart(2, '0') +
    ':' +
    String(Math.floor(s % 60)).padStart(2, '0')
  )
}
