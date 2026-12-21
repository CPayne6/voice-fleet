import { useEffect, useRef, useState } from 'react'
import { listenLocal } from './local-speech'
import { WakeGate } from '@fleet/core'
import './command.css'

type Props = { onCommand: (text: string) => Promise<string> }

export function CommandBar({ onCommand }: Props) {
  const [text, setText] = useState('')
  const [result, setResult] = useState('')
  const [status, setStatus] = useState('Microphone off')
  const [continuous, setContinuous] = useState(false)
  const [phrase, setPhrase] = useState(() => localStorage.getItem('fleet.wake') || 'Fleet')
  const controller = useRef<AbortController | null>(null)
  const [listening, setListening] = useState(false)
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  const generation = useRef(0)
  const stop = useRef<(() => void) | null>(null)
  const continuousRef = useRef(false)
  const commandRef = useRef(onCommand)
  commandRef.current = onCommand
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const stopListening = () => {
    generation.current++
    controller.current?.abort()
    if (timer.current) clearTimeout(timer.current)
    stop.current?.(); stop.current = null
    if (alive.current) { setListening(false); setStatus('Microphone off') }
  }
  useEffect(() => { alive.current = true; return () => { alive.current = false; stopListening() } }, [])
  async function submit(value: string) {
    const command = value.trim()
    if (!command) return
    setBusy(true)
    try { const response = await commandRef.current(command); if (alive.current) setResult(response) }
    catch (e) { if (alive.current) setResult(e instanceof Error ? e.message : 'Command failed. Please try again.') }
    finally { if (alive.current) setBusy(false) }
  }
  async function start() {
    const gate = new WakeGate()
    const session = new AbortController()
    controller.current = session
    if (continuousRef.current) localStorage.setItem('fleet.wake',phrase.trim())
    const run = ++generation.current
    setListening(true); setStatus('Listening…')
    const next = () => {
      if (!alive.current || generation.current !== run || !continuousRef.current) { if (alive.current && generation.current === run) { setListening(false); setStatus('Microphone off') }; return }
      timer.current = setTimeout(() => void cycle(), 120)
    }
    const cycle = async () => {
      if (!alive.current || generation.current !== run) return
      setStatus(continuousRef.current ? 'Listening for ' + phrase.trim() : 'Listening…')
      let received = false
      let finished = false
      let processing = Promise.resolve()
      try {
        const cancel = await listenLocal(value => {
          if (received || generation.current !== run || !alive.current) return
          received = true
          const command = continuousRef.current ? gate.receive(value,phrase) : value
          if (command === null) return
          window.speechSynthesis?.cancel()
          if (!command) { setResult('Ready for a command for eight seconds.'); return }
          setText(command); setStatus('Processing…')
          processing = submit(command)
        }, () => {
          if (generation.current !== run || !alive.current) return
          stop.current = null; finished = true
          void processing.then(next)
        }, message => {
          if (generation.current !== run || !alive.current) return
          continuousRef.current = false; setContinuous(false); generation.current++
          stop.current = null; setListening(false); setStatus(message)
        }, session.signal)
        if (generation.current !== run || !alive.current || finished) cancel()
        else stop.current = cancel
      } catch (e) {
        if (generation.current === run && alive.current) { continuousRef.current = false; setContinuous(false); setListening(false); setStatus(e instanceof Error ? e.message : 'Microphone unavailable.'); generation.current++ }
      }
    }
    void cycle()
  }
  return <section className="command-bar" aria-label="Voice commands">
    <div className="command-header"><h2>Command</h2><span className="command-status" role="status">{status}</span></div>
    <form className="command-form" onSubmit={e => { e.preventDefault(); if (!busy) void submit(text) }}>
      <label className="command-label" htmlFor="fleet-command">Type a command</label>
      <div className="command-input-row"><input id="fleet-command" value={text} onChange={e => setText(e.target.value)} placeholder="Type a command…" autoComplete="off" /><button className="command-send" disabled={busy || !text.trim()} type="submit">Send</button><button className="command-mic" type="button" aria-pressed={listening} onClick={() => listening ? stopListening() : void start()}>{listening ? 'Stop listening' : 'Start microphone'}</button></div>
    </form>
    <div className="command-bottom"><label className="command-toggle"><input type="checkbox" disabled={listening} checked={continuous} onChange={e => { continuousRef.current = e.target.checked; setContinuous(e.target.checked) }} /> Continuous listening</label>
    {continuous && <label>Wake phrase <input className="wake" disabled={listening} value={phrase} maxLength={32} onChange={e=>setPhrase(e.target.value)} onBlur={()=>{if(!phrase.trim())setPhrase('Fleet')}}/></label>}
    <span>Try “{continuous ? phrase + ', ' : ''}check status” or “what finished”.</span></div>
    {result && <div className="command-result" role="status">{result}</div>}
  </section>
}
