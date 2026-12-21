import { useCallback, useEffect, useRef, useState } from 'react'
import { io } from 'socket.io-client'
import { VoiceControls } from './VoiceControls'
import { RoomCall } from './RoomCall'
import { ApprovalPanel } from './ApprovalPanel'

type Job = { id: string; goal: string; status: string; createdAt: string; taskNumber: number }
type Event = { sequence: string; kind: string; createdAt: string; detail?: string | null; evidence?: { provider: 'fixture' | 'claude' | 'codex'; elapsedMs: number; checks: string[]; changes: 'discarded' | 'retained' | 'none'; outcome: 'completed' | 'failed' } | null }
type Worker = { mode: 'disabled' | 'fixture' | 'claude' | 'codex'; runners: {provider:string;slots:number}[] }

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  if (!response.ok) throw new Error(response.status === 503 ? 'Jobs are unavailable. Configure the database and access settings on the server to get started.' : `Request failed (${response.status}). Please try again.`)
  return response.json() as Promise<T>
}
const date = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export default function App() {
  const [jobs, setJobs] = useState<Job[]>([])
  const [approvals, setApprovals] = useState<Array<{id:string; jobId:string; operation:string; expiresAt:string}>>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [events, setEvents] = useState<Event[]>([])
  const [worker, setWorker] = useState<Worker | null>(null)
  const [workerError, setWorkerError] = useState('')
  const workerVersion = useRef(0)
  const [goal, setGoal] = useState('')
  const [error, setError] = useState('')
  const [connection, setConnection] = useState<'connecting' | 'online' | 'offline'>('connecting')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const selectedRef = useRef<string | null>(null)
  const jobsVersion = useRef(0)
  const eventsVersion = useRef(0)
  const refresh = useCallback(async () => {
    const version = ++jobsVersion.current
    try {
      const [data, pending] = await Promise.all([request<Job[]>('/api/jobs'), request<typeof approvals>('/api/approvals')])
      if (version === jobsVersion.current) setApprovals(pending)
      if (version === jobsVersion.current) { setJobs(data); setError(''); setLoading(false) }
    } catch (e) { if (version === jobsVersion.current) { setError((e as Error).message); setLoading(false) } }
  }, [])
  const refreshWorker = useCallback(async () => {
    const version = ++workerVersion.current
    try { const data = await request<Worker>('/api/worker'); if (version === workerVersion.current) { setWorker(data); setWorkerError('') } }
    catch (e) { if (version === workerVersion.current) { setWorker(null); setWorkerError((e as Error).message) } }
  }, [])
  const refreshEvents = useCallback(async (id: string) => {
    const version = ++eventsVersion.current
    try {
      const data = await request<Event[]>(`/api/jobs/${encodeURIComponent(id)}/events`)
      if (version === eventsVersion.current && selectedRef.current === id) setEvents(data)
    } catch (e) { if (version === eventsVersion.current && selectedRef.current === id) setError((e as Error).message) }
  }, [])
  useEffect(() => {
    refresh(); refreshWorker()
    const socket = io()
    const heartbeat = setInterval(refreshWorker, 15000)
    const update = () => { refresh(); refreshWorker(); if (selectedRef.current) refreshEvents(selectedRef.current) }
    socket.on('connect', () => { setConnection('online'); update() })
    socket.on('disconnect', reason => {
      setConnection('offline')
      if (reason === 'io server disconnect') socket.connect()
    })
    socket.on('connect_error', () => {
      setConnection('offline')
      if (!socket.active) setError('Live session unavailable. Reload the page to sign in again.')
    })
    socket.on('jobs:changed', update)
    return () => { clearInterval(heartbeat); socket.disconnect(); jobsVersion.current++; eventsVersion.current++; workerVersion.current++ }
  }, [refresh, refreshEvents, refreshWorker])
  function select(id: string) { selectedRef.current = id; setSelected(id); setEvents([]); refreshEvents(id) }
  async function enqueue(description: string) {
    const job = await request<Job>('/api/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId: crypto.randomUUID(), goal: description.trim() }) })
    await refresh()
    return job
  }
  async function create(e: React.FormEvent) {
    e.preventDefault()
    if (!goal.trim() || busy) return
    setBusy(true); setError('')
    try {
      await enqueue(goal)
      setGoal('')
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  async function cancel(id: string) {
    setBusy(true); setError('')
    try { await request(`/api/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); await refresh(); await refreshEvents(id) }
    catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  const [filter,setFilter] = useState("")
  const active = jobs.find(job => job.id === selected)
  return <div className="shell">
    <header className="topbar"><a className="brand" href="/"><span className="mark">⌁</span> Voice Fleet</a><span className="path">/ Jobs</span><div className="topright"><span className={`connection ${connection}`}><i />{connection === 'online' ? 'Live' : connection === 'offline' ? 'Reconnecting' : 'Connecting'}</span></div></header>
    <main>
      <RoomCall />
      <VoiceControls jobs={jobs} ready={!loading} steer={async (id, message) => { await request(`/api/jobs/${encodeURIComponent(id)}/instructions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId: crypto.randomUUID(), message }) }) }} queue={async text => {
        if (!worker || worker.mode === 'claude' || worker.mode === 'codex' || worker.runners.some(r=>r.provider!=='fixture')) {
          setGoal(text)
          return 'Task drafted. Review it before submitting.'
        }
        const job = await enqueue(text)
        select(job.id)
        if (job.status === 'waiting') return 'Task '+job.taskNumber+' needs approval.'
        return worker.mode === 'fixture' || worker.runners.length ? 'Test job queued.' : 'Job queued. No runner is reporting in yet.'
      }} />
      {worker?.mode === 'fixture' && !approvals.length && <button onClick={async () => {
        try {
          await request('/api/approvals/sample',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})
          await refresh()
        } catch (e) { setError((e as Error).message) }
      }}>Test approval</button>}
      <ApprovalPanel approvals={approvals} onDecision={async (id,decision)=>{
        try {
          await request('/api/approvals/'+id,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({decision})})
        } finally { await refresh() }
      }}/>
      {workerError && <div className="alert" role="alert">Worker status unavailable: {workerError} <button className="text-button" onClick={refreshWorker}>Retry</button></div>}
      {error && <div className="alert" role="alert">{error} <button className="text-button" onClick={() => { refresh(); if (selectedRef.current) refreshEvents(selectedRef.current) }}>Retry</button></div>}
      {connection === 'offline' && <div className="notice">Live updates are disconnected. Reconnecting automatically; your view will refresh when connected.</div>}
      <div className="layout"><div className="primary"><section className="card create"><div className="worker">{worker?.mode === "fixture" ? "Test worker · temporary file check only" : worker?.mode === "disabled" ? (worker.runners.map(r=>r.provider+" ("+r.slots+")").join(", ") || "No active runner, queue only") : worker?.mode}</div><form onSubmit={create}><textarea aria-label="Job description" id="goal" value={goal} onChange={e => setGoal(e.target.value)} maxLength={2000} placeholder="Describe a task…" rows={2} onKeyDown={e=>{if ((e.ctrlKey || e.metaKey) && e.key==='Enter') e.currentTarget.form?.requestSubmit()}} /><div className="form-footer"><span>{goal.length} / 2000</span><button className="button" disabled={busy || !goal.trim()}>{busy ? 'Working…' : 'Queue job'} <kbd>Ctrl ↵</kbd></button></div></form></section>
      <section className="card list"><div className="section-heading"><div><h2>Queue <span className="count">{jobs.length}</span></h2></div><input type="search" aria-label="Filter jobs" placeholder="Filter jobs…" value={filter} onChange={e=>setFilter(e.target.value)}/><button className="text-button" onClick={refresh}>Refresh ↻</button></div>{loading ? <p className="empty">Loading jobs…</p> : jobs.length === 0 ? <div className="empty" role="status"><span className="empty-icon" aria-hidden="true">◇</span><strong>No jobs yet</strong><p>Describe a job above to add it to the queue.</p></div> : <div className="job-list">{jobs.filter(job => (job.goal+" "+job.status).toLowerCase().includes(filter.toLowerCase())).map(job => <button key={job.id} className={`job ${selected === job.id ? 'selected' : ''}`} aria-pressed={selected === job.id} onClick={() => select(job.id)}><span className="job-main"><strong>{job.goal}</strong><small>Task {job.taskNumber} · {date(job.createdAt)}</small></span><span className="job-end"><span className={`status status-${job.status}`}>{job.status}</span><span>›</span></span></button>)}</div>}</section></div>
      <aside className="card details"><p className="eyebrow">Inspector</p>{active ? <><h2>{active.goal}</h2><div className="detail-meta"><span className={`status status-${active.status}`}>{active.status}</span><span>{date(active.createdAt)}</span></div><p className="job-id">{active.id.slice(0,8)}</p>{active.status === 'queued' && <button className="cancel" disabled={busy} onClick={() => cancel(active.id)}>Cancel queued job</button>}<div className="divider" /><h3>Activity</h3>{events.length ? <ol className="timeline">{events.map(event => <li key={event.sequence}><strong>{event.kind}</strong><small>{date(event.createdAt)} · #{event.sequence}</small>{event.detail && <div className="event-detail">{event.evidence && event.evidence.provider !== 'fixture' && <small>Provider report</small>}<p>{event.detail}</p></div>}{event.evidence && <div className="evidence"><div><strong>Evidence</strong> · {event.evidence.provider} · {event.evidence.outcome} · {(event.evidence.elapsedMs / 1000).toFixed(1)}s</div><div>{event.evidence.changes === 'discarded' ? 'Changes discarded' : event.evidence.changes === 'retained' ? 'Patch saved on server' : 'No repository changes'}</div><div>{event.evidence.checks.length ? <>Check results: {event.evidence.checks.join(', ')}</> : 'No checks recorded'}</div></div>}</li>)}</ol> : <p className="muted">No events to show yet.</p>}</> : <div className="details-empty"><span className="empty-icon">↖</span><h2>Select a job</h2><p></p></div>}</aside></div>
    </main></div>
}


