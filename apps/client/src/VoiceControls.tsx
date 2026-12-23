import { useEffect, useRef, useState } from 'react'
import { Announcements, parseCommand, taskStatus } from '@fleet/core'
import { CommandBar } from './CommandBar'
import './voice.css'

type Job = { id: string; goal: string; status: string; taskNumber:number }
type Kind = 'queued' | 'started' | 'running' | 'verified' | 'completed' | 'cancelled' | 'blocked' | 'approval' | 'failed'
const kinds = new Set<string>(['queued', 'started', 'running', 'verified', 'completed', 'cancelled', 'blocked', 'approval', 'failed'])

export function VoiceControls({ jobs, ready, queue, steer }: { jobs: Job[]; ready: boolean; queue: (goal:string)=>Promise<string>; steer: (id:string, message:string)=>Promise<void> }) {
  const policy = useRef(new Announcements())
  const previous = useRef<Map<string, string> | null>(null)
  const serial = useRef(0)
  const [enabled, setEnabled] = useState(false)
  const enabledRef = useRef(false)
  const [mode, setMode] = useState<'live' | 'digest'>('live')
  const [pending, setPending] = useState(0)
  const [message, setMessage] = useState('Waiting for new activity')
  const [snoozed, setSnoozed] = useState(false)
  const snoozeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  function announce(text: string) {
    setMessage(text)
    if (!enabledRef.current || !('speechSynthesis' in window)) return
    const voice = window.speechSynthesis.getVoices().find(item => item.localService && /^en(-|$)/i.test(item.lang))
    if (!voice) { setMessage(text + ' No local voice available.'); return }
    const utterance = new SpeechSynthesisUtterance(text)
    utterance.voice = voice
    window.speechSynthesis.speak(utterance)
  }
  useEffect(() => {
    if (!ready) return
    const current = new Map<string, string>()
    for (const job of jobs) {
      current.set(job.id, job.status)
      const kind = job.status === 'waiting' ? 'approval' : job.status
      if (previous.current && previous.current.get(job.id) !== job.status && kinds.has(kind)) {
        const text = policy.current.receive({ id: String(++serial.current), task: job.taskNumber, kind: kind as Kind })
        if (text) announce(text)
      }
    }
    previous.current = current
    setPending(policy.current.pendingCount)
  }, [jobs, ready])
  useEffect(() => () => { if (snoozeTimer.current) clearTimeout(snoozeTimer.current); window.speechSynthesis?.cancel() }, [])

  function toggleVoice() {
    const next = !enabledRef.current
    enabledRef.current = next; setEnabled(next)
    if (!next) window.speechSynthesis?.cancel()
  }
  function readUpdates() {
    const updates = policy.current.drain(3)
    setPending(policy.current.pendingCount)
    const response = updates.length ? updates.join(' ') : 'No queued updates.'
    announce(response)
    return response
  }
  function snooze() {
    policy.current.snooze()
    setSnoozed(true)
    clearTimeout(snoozeTimer.current)
    snoozeTimer.current = setTimeout(() => setSnoozed(false), 900000)
    window.speechSynthesis?.cancel()
  }
  async function command(text: string) {
    const action = parseCommand(text)
    let response: string
    switch (action.kind) {
      case 'stop':
        window.speechSynthesis?.cancel()
        setMessage('Speech stopped.')
        return 'Speech stopped.'
      case 'queue':
        response = action.project ? 'Use the native headset call for named projects.' : await queue(action.goal)
        break
      case 'steer': {
        if (action.project) { response = 'Use the native headset call for named projects.'; break }
        const eligible = jobs.filter(job => job.status === 'queued' || job.status === 'running')
        const target = action.task === undefined ? (eligible.length === 1 ? eligible[0] : undefined) : eligible.find(job => job.taskNumber === action.task)
        if (!target) {
          const available = eligible.map(job => job.taskNumber)
          response = available.length ? 'Choose a task number. Available tasks: ' + available.join(', ') + '.' : 'No queued or running tasks available.'
          break
        }
        try { await steer(target.id, action.message); response = 'Instruction queued for task ' + target.taskNumber + '.' }
        catch { response = 'Could not queue the instruction. Please try again.' }
        break
      }
      case 'digest': return readUpdates()
      case 'snooze': snooze(); response = 'Routine updates paused for fifteen minutes.'; break
      case 'live':
      case 'batch':
        policy.current.mode = action.kind === 'live' ? 'live' : 'digest'
        setMode(policy.current.mode)
        response = action.kind === 'live' ? 'Live updates selected.' : 'Digest mode selected.'
        break
      case 'ambiguous-project': response = 'Choose a task number or use the native headset call for named projects.'; break
      case 'plugin-list':
      case 'plugin-describe':
      case 'plugin-query':
        response = 'Use Join voice or the native headset call for voice plugins.'
        break
      case 'connector-session-list':
      case 'connector-session-status':
      case 'connector-session-steer':
        response = 'Use Join voice or the native headset call for configured connector sessions.'
        break
      case 'session-start':
      case 'session-list':
      case 'session-status':
      case 'session-steer':
        response = 'Use Join voice or the native headset call for named sessions.'
        break
      case 'status': {
        if (action.task !== undefined) {
          response = taskStatus(action.task, jobs)
          break
        }
        const counts = ['running','queued','waiting','verifying','publishing','completed','failed','cancelled']
          .map(status => ({status, count:jobs.filter(job=>job.status===status).length}))
          .filter(item=>item.count)
        response = counts.map(item=>item.count+' '+item.status).join(', ') || 'No jobs yet.'
        break
      }
      default: response = 'Command unclear. Try check status.'
    }
    announce(response)
    return response
  }
  return <><CommandBar onCommand={command}/><section className="card voice-controls" aria-labelledby="voice-title">
    <details>
    <summary id="voice-title">Voice updates <span className="voice-state">{snoozed ? 'Snoozed' : mode === 'digest' ? 'Digest' : 'Live'} Â· {enabled ? 'Sound on' : 'Muted'}{pending ? ' Â· ' + pending + ' waiting' : ''}</span></summary>
    <p>Optional local voice for job status updates. Your job descriptions are never read aloud.</p>
    <div className="voice-actions"><button type="button" className="button" onClick={toggleVoice} aria-pressed={enabled}>Voice {enabled ? 'on' : 'off'}</button><button type="button" onClick={() => announce('Task 1 is finished.')}>Preview update</button><button type="button" onClick={() => { window.speechSynthesis?.cancel(); setMessage('Speech stopped.') }}>Stop speech</button></div>
    <fieldset><legend>Update mode</legend><label><input type="radio" name="voice-mode" checked={mode === 'live'} onChange={() => { policy.current.mode = 'live'; setMode('live') }} /> Live</label><label><input type="radio" name="voice-mode" checked={mode === 'digest'} onChange={() => { policy.current.mode = 'digest'; setMode('digest') }} /> Digest</label></fieldset>
    <div className="voice-actions"><button type="button" onClick={snooze}>Snooze 15 minutes</button><button type="button" onClick={readUpdates}>Hear or read queued updates ({pending})</button></div>
    {snoozed && <p className="voice-note">Snoozed for 15 minutes. Approval requests and blockers still appear.</p>}
    </details>
    <div className="voice-preview" role="status" aria-live="polite"><span>Latest update</span><p>{message}</p></div>
  </section></>
}
