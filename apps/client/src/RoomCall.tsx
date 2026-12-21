import { useEffect, useRef, useState } from 'react'
import { ConnectionState, Room, RoomEvent } from 'livekit-client'
import './room.css'

export function RoomCall({ createRoom = () => new Room() }: { createRoom?: () => Room } = {}) {
  const [status, setStatus] = useState('Voice disconnected')
  const [joined, setJoined] = useState(false)
  const [muted, setMuted] = useState(false)
  const [agentReady, setAgentReady] = useState(false)
  const [sending, setSending] = useState(false)
  const inFlight = useRef(false)
  const sendSequence = useRef(0)
  const [response, setResponse] = useState('')
  const roomRef = useRef<Room | null>(null)
  const generation = useRef(0)
  const abort = useRef<AbortController | null>(null)
  const alive = useRef(true)
  const expiry = useRef<number | undefined>(undefined)
  function leave() {
    window.clearTimeout(expiry.current)
    generation.current++
    abort.current?.abort(); abort.current = null
    const room = roomRef.current; roomRef.current = null
    inFlight.current = false
    room?.localParticipant.setMicrophoneEnabled(false).catch(() => {})
    room?.disconnect()
    window.speechSynthesis?.cancel()
    if (alive.current) { setJoined(false); setMuted(false); setAgentReady(false); setSending(false); setStatus('Voice disconnected') }
  }
  useEffect(() => { alive.current = true; return () => { alive.current = false; leave() } }, [])
  async function join() {
    if (import.meta.env.DEV) { setStatus('Microphone unavailable in development.'); return }
    const run = ++generation.current
    sendSequence.current = 0
    const controller = new AbortController(); abort.current = controller
    setStatus('Joining…'); setResponse('')
    try {
      const reply = await fetch('/api/voice/token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tapOnly: true }), signal: controller.signal })
      if (!reply.ok) throw new Error(`Voice connection unavailable (${reply.status}).`)
      const { url, token, expiresAt } = await reply.json() as { url: string; token: string; expiresAt?: number }
      if (generation.current !== run || !alive.current) return
      if (expiresAt !== undefined) {
        const expire = () => {
          if (generation.current !== run || !alive.current) return
          const remaining = expiresAt-Date.now()
          if (remaining > 0) expiry.current = window.setTimeout(expire,Math.min(remaining,2147483647))
          else leave()
        }
        if (expiresAt <= Date.now()) throw new Error('Sign in again to reconnect.')
        expire()
      }
      const room = createRoom(); roomRef.current = room
      room.on(RoomEvent.DataReceived, (data, participant) => {
        if (participant?.identity !== 'voice-agent' || generation.current !== run) return
        try {
          const payload = JSON.parse(new TextDecoder().decode(data)) as { type?: unknown; text?: unknown }
          if (payload.type === 'interrupt') { window.speechSynthesis?.cancel(); return }
          if (payload.type !== 'response' || typeof payload.text !== 'string') return
          setResponse(payload.text)
          const voice = window.speechSynthesis?.getVoices().find(item => item.localService && /^en(-|$)/i.test(item.lang))
          if (voice) { window.speechSynthesis.cancel(); const utterance = new SpeechSynthesisUtterance(payload.text); utterance.voice = voice; window.speechSynthesis.speak(utterance) }
        } catch { /* Ignore malformed data. */ }
      })
      const connectionLost = () => {
        if (generation.current !== run || !alive.current) return
        leave()
        setStatus('Voice interrupted. Join again to start a fresh turn.')
      }
      room.on(RoomEvent.Disconnected, connectionLost)
      room.on(RoomEvent.SignalReconnecting, connectionLost)
      room.on(RoomEvent.Reconnecting, connectionLost)
      await room.connect(url, token)
      if (generation.current !== run || !alive.current) { room.disconnect(); return }
      await room.localParticipant.setMicrophoneEnabled(true)
      if (generation.current !== run || !alive.current) { await room.localParticipant.setMicrophoneEnabled(false); room.disconnect(); return }
      setJoined(true); setMuted(false)
      const present = room.remoteParticipants.has('voice-agent')
      setAgentReady(present)
      setStatus(present ? 'Speak, then tap Send' : 'Waiting for the voice agent')
      room.on(RoomEvent.ParticipantConnected, participant => {
        if (participant.identity === 'voice-agent' && generation.current === run) {
          setAgentReady(true)
          setStatus('Speak, then tap Send')
        }
      })
      room.on(RoomEvent.ParticipantDisconnected, participant => {
        if (participant.identity === 'voice-agent') connectionLost()
      })
    } catch (e) {
      if (generation.current !== run || !alive.current) return
      const room = roomRef.current; roomRef.current = null
      inFlight.current = false
      room?.disconnect()
      setJoined(false); setStatus(e instanceof Error ? e.message : 'Voice connection failed.')
    }
  }
  async function toggleMute() {
    const room = roomRef.current
    if (!room) return
    try { await room.localParticipant.setMicrophoneEnabled(muted); setMuted(!muted) }
    catch { setStatus('Could not change microphone state.') }
  }
  async function send() {
    const room = roomRef.current
    if (!room || !joined || muted || !agentReady || inFlight.current || room.state !== ConnectionState.Connected
      || !room.remoteParticipants.has('voice-agent')) return
    inFlight.current = true
    setSending(true)
    const run = generation.current
    try {
      window.speechSynthesis?.cancel()
      const payload = new TextEncoder().encode('commit:' + ++sendSequence.current)
      await room.localParticipant.publishData(payload, { reliable: true, destinationIdentities: ['voice-agent'] })
    } catch {
      if (generation.current === run && alive.current) setStatus('Could not send. Check your connection.')
    } finally {
      if (generation.current === run && alive.current) { inFlight.current = false; setSending(false) }
    }
  }
  return <section className="room-call" aria-label="Voice room">
    <div className="room-controls">
      <span className={status === 'Voice disconnected' ? 'sr-only' : 'call-status'} role="status">{status}</span>
      {joined ? <>
        <button className="join-voice" type="button" disabled={sending || muted || !agentReady} onClick={() => void send()}>{sending ? 'Sending…' : 'Send'}</button>
        <button type="button" onClick={toggleMute}>{muted ? 'Unmute' : 'Mute'}</button>
        <button type="button" onClick={leave}>Leave</button>
      </> : status === 'Joining…' ? <button type="button" onClick={leave}>Cancel</button> :
        <button className="join-voice" type="button" onClick={() => void join()}>
          <span className="voice-signal" aria-hidden="true"><i/><i/><i/><i/></span>Join voice
        </button>}
      {(joined || response) && <button type="button" onClick={() => window.speechSynthesis?.cancel()}>Stop speech</button>}
    </div>
    {response && <details className="room-reply"><summary>Last reply</summary><p className="room-response">{response}</p></details>}
  </section>
}