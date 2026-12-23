import { api as chrome } from './api'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Brand, send, useView } from './common'
const connections = new Map<string, RTCPeerConnection>()
function Tile({
  stream,
  name,
  muted = false,
}: {
  stream: MediaStream
  name: string
  muted?: boolean
}) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    ref.current!.srcObject = stream
  }, [stream])
  return (
    <div>
      <video autoPlay muted={muted} playsInline controls ref={ref} />
      <b>{name}</b>
    </div>
  )
}
function App() {
  const v = useView()
  const [local, setLocal] = useState<MediaStream>(),
    [remote, setRemote] = useState<Record<string, MediaStream>>({})
  const [error, setError] = useState(''),
    [mute, setMute] = useState(false)
  const [starting, setStarting] = useState(false)
  const camera = !!local?.getVideoTracks().some((t) => t.readyState === 'live')
  const session = useRef('')
  const active = useRef<MediaStream | undefined>(undefined)
  const peers = v.sync?.peers.filter((p) => p.call && p.id !== v.self) || []
  const joined = v.sync?.peers.some((p) => p.id === v.self && p.call)
  function leave() {
    session.current = ''
    active.current?.getTracks().forEach((t) => t.stop())
    active.current = undefined
    for (const pc of connections.values()) pc.close()
    connections.clear()
    setLocal(undefined)
    setRemote({})
    setMute(false)
    send('call', { on: false })
  }
  async function join(video: boolean) {
    if (starting || !v.room || v.status !== 'Online') return
    session.current = v.room.id
    setStarting(true)
    try {
      setError('')
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: video && {
          width: { ideal: 640 },
          height: { ideal: 360 },
          frameRate: { ideal: 20, max: 24 },
        },
      })
      if (!session.current) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      active.current = stream
      const result = await send('call', { on: true })
      if (!session.current) {
        stream.getTracks().forEach((t) => t.stop())
        send('call', { on: false })
        return
      }
      if (result.error) {
        stream.getTracks().forEach((t) => t.stop())
        throw Error(result.error)
      }
      setLocal(stream)
    } catch (e) {
      active.current?.getTracks().forEach((t) => t.stop())
      session.current = ''
      active.current = undefined
      setError(String(e))
    } finally {
      setStarting(false)
    }
  }
  useEffect(() => {
    function stop() {
      active.current?.getTracks().forEach((t) => t.stop())
      session.current = ''
      for (const pc of connections.values()) pc.close()
      connections.clear()
    }
    window.addEventListener('pagehide', stop)
    return () => {
      window.removeEventListener('pagehide', stop)
      stop()
    }
  }, [])
  useEffect(() => {
    if (session.current && (session.current !== v.room?.id || v.status !== 'Online')) {
      leave()
      return
    }
    if (!local) return
    if (!v.room || v.status !== 'Online') {
      leave()
      return
    }
    if (!joined) return
    const connect = (id: string) => {
      const prev = connections.get(id)
      if (prev) return prev
      const pc = new RTCPeerConnection({ iceServers: [] })
      connections.set(id, pc)
      for (const t of local.getTracks()) pc.addTrack(t, local)
      if (!local.getVideoTracks().length) pc.addTransceiver('video', { direction: 'recvonly' })
      pc.ontrack = (e) => setRemote((old) => ({ ...old, [id]: e.streams[0] }))
      let retried = false
      pc.onconnectionstatechange = () => {
        if (connections.get(id) !== pc) return
        if (pc.connectionState === 'connected') {
          setError('')
          for (const sender of pc.getSenders()) {
            if (sender.track?.kind !== 'video') continue
            const params = sender.getParameters()
            if (params.encodings?.length) {
              params.encodings[0].maxBitrate = 600000
              sender.setParameters(params).catch(() => {})
            }
          }
        }
        if (pc.connectionState !== 'failed') return
        if (!retried && v.self < id && pc.signalingState === 'stable') {
          retried = true
          setError('Reconnecting the call…')
          pc.restartIce()
          publish(pc, id).catch((e) => setError(String(e)))
          return
        }
        setError('A direct call connection could not be established. Chat and playback still work.')
      }
      return pc
    }
    const publish = async (pc: RTCPeerConnection, to: string) => {
      await pc.setLocalDescription()
      if (pc.iceGatheringState !== 'complete')
        await new Promise<void>((resolve) => {
          pc.onicegatheringstatechange = () => {
            if (pc.iceGatheringState === 'complete') resolve()
          }
          setTimeout(resolve, 3500)
        })
      await send('signal', { to, data: pc.localDescription?.toJSON() })
    }
    const handleSignal = async (m: any) => {
      try {
        const { from, data } = m.signal,
          pc = connect(from)
        await pc.setRemoteDescription(data)
        if (data.type === 'offer') await publish(pc, from)
      } catch (e) {
        setError(String(e))
      }
    }
    // Only the background worker answers commands. An async listener would
    // also answer unrelated requests with an empty result in some browsers.
    const listener = (m: any) => {
      if (m.event === 'signal') void handleSignal(m)
    }
    chrome.runtime.onMessage.addListener(listener)
    for (const [id, pc] of connections)
      if (!peers.some((p) => p.id === id)) {
        pc.close()
        connections.delete(id)
      }
    for (const p of peers)
      if (v.self < p.id && !connections.has(p.id))
        publish(connect(p.id), p.id).catch((e) => setError(String(e)))
    return () => chrome.runtime.onMessage.removeListener(listener)
  }, [local, v.status, v.room?.id, joined, peers.map((p) => p.id).join(',')])
  return (
    <main className="wide">
      <Brand />
      <p>
        {local
          ? 'Only participants in this call receive your media.'
          : 'Calls connect directly and may share your network address with participants. Choose which devices to use each time.'}
      </p>
      {local && (
        <div className="joined" role="status">
          Microphone {mute ? 'muted' : 'on'} · Camera {camera ? 'on' : 'off'}
        </div>
      )}
      <div className="bar">
        <h2>{v.room?.name || 'Join a room to call'}</h2>
        {!local ? (
          <>
            <button
              disabled={!v.room || starting || v.status !== 'Online'}
              className="primary"
              onClick={() => join(false)}
            >
              Join with audio
            </button>
            <button
              disabled={!v.room || starting || v.status !== 'Online'}
              onClick={() => join(true)}
            >
              Join with camera
            </button>
          </>
        ) : (
          <>
            <button
              onClick={() => {
                local.getAudioTracks().forEach((t) => (t.enabled = mute))
                setMute(!mute)
              }}
            >
              {mute ? 'Unmute' : 'Mute'}
            </button>
            {camera && (
              <button
                onClick={() => {
                  local.getVideoTracks().forEach((t) => t.stop())
                  setLocal(new MediaStream(local.getAudioTracks()))
                }}
              >
                Turn camera off
              </button>
            )}
            <button className="danger" onClick={leave}>
              Leave call
            </button>
          </>
        )}
      </div>
      {error && <p>{error}</p>}
      <div className="calls">
        {local && <Tile stream={local} name="You" muted />}
        {peers.map((p) =>
          remote[p.id] ? (
            <Tile key={p.id} stream={remote[p.id]} name={p.name} />
          ) : (
            <p key={p.id}>{p.name}</p>
          ),
        )}
      </div>
    </main>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
