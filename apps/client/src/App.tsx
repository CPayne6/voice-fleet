import { useCallback, useEffect, useRef, useState } from 'react'
import { io } from 'socket.io-client'
import { VoiceControls } from './VoiceControls'
import { RoomCall } from './RoomCall'
import { ApprovalPanel } from './ApprovalPanel'
import { ConnectedApps } from './ConnectedApps'
import { useAccount } from './account'

type Provider = 'fixture' | 'claude' | 'codex'
type Job = {
  id: string; goal: string; status: string; createdAt: string; taskNumber: number
  project?: string | null; agentProvider?: Provider | null
}
type Approval = { id: string; jobId: string; operation: string; expiresAt: string }
type Event = { sequence: string; kind: string; createdAt: string; detail?: string | null; evidence?: { provider: 'fixture' | 'claude' | 'codex'; elapsedMs: number; checks: string[]; changes: 'discarded' | 'retained' | 'none'; outcome: 'completed' | 'failed' } | null }
type Worker = { mode: 'disabled' | 'fixture' | 'claude' | 'codex'; runners: {provider:Provider;slots:number}[] }

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  if (!response.ok) throw new Error(response.status === 503 ? 'Jobs are unavailable. Configure the database and access settings on the server to get started.' : `Request failed (${response.status}). Please try again.`)
  return response.json() as Promise<T>
}
const date = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const providerLabel = { fixture: 'Fixture', claude: 'Claude', codex: 'Codex' }
const recentLimit = 5
const finalStatuses = new Set(['completed', 'failed', 'cancelled', 'blocked'])
const activePriority: Record<string, number> = { waiting: 0, running: 1, verifying: 1, publishing: 1, queued: 2 }

export default function App() {
  const account = useAccount()
  const [jobs, setJobs] = useState<Job[]>([])
  const [approvals, setApprovals] = useState<Approval[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [events, setEvents] = useState<Event[]>([])
  const [worker, setWorker] = useState<Worker | null>(null)
  const [workerError, setWorkerError] = useState('')
  const workerVersion = useRef(0)
  const [goal, setGoal] = useState('')
  const [draftOpen, setDraftOpen] = useState(false)
  const draftField = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { if (draftOpen) draftField.current?.focus() }, [draftOpen])
  const [showHistory, setShowHistory] = useState(false)
  const [filter, setFilter] = useState('')
  const [eventsLoading, setEventsLoading] = useState(false)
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
    finally { if (version === eventsVersion.current && selectedRef.current === id) setEventsLoading(false) }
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
  function toggleActivity(id: string) {
    const next = selectedRef.current === id ? null : id
    selectedRef.current = next
    setSelected(next)
    setEvents([])
    setEventsLoading(Boolean(next))
    if (next) void refreshEvents(next)
  }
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
      setDraftOpen(false)
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  async function cancel(id: string) {
    setBusy(true); setError('')
    try { await request(`/api/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); await refresh(); await refreshEvents(id) }
    catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  const search = filter.trim().toLowerCase()
  const matching = jobs.filter(job => [job.goal, job.project, job.status, job.taskNumber, job.agentProvider]
    .filter(value => value != null).join(' ').toLowerCase().includes(search))
  const activeJobs = matching.filter(job => !finalStatuses.has(job.status))
    .sort((a, b) => (activePriority[a.status] ?? 3) - (activePriority[b.status] ?? 3))
  const recentJobs = matching.filter(job => finalStatuses.has(job.status))
  const pendingJobIds = new Set(approvals.map(item => item.jobId))
  const jobTaskNumbers = new Map(jobs.map(job => [job.id, job.taskNumber]))
  const runnerStatus = !worker ? workerError ? 'Runner status unavailable' : 'Checking runner…' :
    worker.mode === 'fixture' ? 'Simulation' :
    worker.runners.length ? worker.runners.map(runner => {
      const provider = providerLabel[runner.provider] ?? runner.provider
      return provider + ' · ' + runner.slots + (runner.slots === 1 ? ' slot' : ' slots')
    }).join(' / ') : worker.mode === 'disabled' ? 'No runner' : providerLabel[worker.mode] + ' · Embedded runner'

  function renderJob(job: Job) {
    const expanded = selected === job.id
    const status = pendingJobIds.has(job.id) && job.status === 'waiting' ? 'Needs approval' : job.status
    return <li className="agent-item" key={job.id}>
      <button className="agent-row" type="button" aria-expanded={expanded}
        aria-controls={expanded ? 'activity-' + job.id : undefined} onClick={() => toggleActivity(job.id)}>
        <span className="task-number"><span className="sr-only">Task </span>#{job.taskNumber}</span>
        <span className="agent-description">
          <strong>{job.goal}</strong>
          <span className="agent-meta">
            <span>{job.project || 'No project'}</span>
            {job.agentProvider && <span>{providerLabel[job.agentProvider]}</span>}
          </span>
        </span>
        <span className={'status status-' + job.status}>{status}</span>
        <span className="chevron" aria-hidden="true" />
      </button>
      {expanded && <div className="agent-activity" id={'activity-' + job.id}>
        <div className="activity-heading">
          <h3>Activity</h3>
          <time dateTime={job.createdAt}>{date(job.createdAt)}</time>
          {job.status === 'queued' && <button type="button" className="cancel" disabled={busy} onClick={() => void cancel(job.id)}>Cancel queued task</button>}
        </div>
        {eventsLoading ? <p className="muted">Loading activity…</p> : events.length ? <ol className="timeline">
          {events.map(event => <li key={event.sequence}>
            <strong>{event.kind.replaceAll('_', ' ')}</strong>
            <time dateTime={event.createdAt}>{date(event.createdAt)}</time>
            {event.detail && <p className="event-detail">{event.detail}</p>}
            {event.evidence && <div className="evidence">
              <div><strong>Evidence</strong> · {providerLabel[event.evidence.provider]} · {event.evidence.outcome} · {(event.evidence.elapsedMs / 1000).toFixed(1)}s</div>
              <div>{event.evidence.changes === 'discarded' ? 'Changes discarded' : event.evidence.changes === 'retained' ? 'Patch saved on server' : 'No repository changes'}</div>
              <div>{event.evidence.checks.length ? 'Check results: ' + event.evidence.checks.join(', ') : 'No checks recorded'}</div>
            </div>}
          </li>)}
        </ol> : <p className="muted">No activity yet.</p>}
      </div>}
    </li>
  }

  return <div className="shell">
    <header className="topbar">
      <div className="header-inner">
        <a className="brand" href="/"><span className="brand-mark" aria-hidden="true"><i/><i/><i/></span>Voice Fleet</a>
        <span className={`connection ${connection}`} role="status"><i />{connection === 'online' ? 'Live' : connection === 'offline' ? 'Reconnecting' : 'Connecting'}</span>
        {account.state === 'authenticated' && <a className="account-nav" href="/login.html">Account</a>}
        <RoomCall />
      </div>
    </header>
    <main>
      <div className="page-heading">
        <div><h1>Agents</h1><p className="runner-status">{runnerStatus}</p></div>
        <button type="button" className="secondary-button" onClick={() => setDraftOpen(open => !open)} aria-expanded={draftOpen} aria-controls={draftOpen ? 'new-task' : undefined}>
          {draftOpen ? 'Close draft' : 'New task'}
        </button>
      </div>
      {error && <div className="alert" role="alert">{error} <button className="text-button" onClick={() => { refresh(); if (selectedRef.current) refreshEvents(selectedRef.current) }}>Retry</button></div>}
      {connection === 'offline' && <p className="notice">Live updates paused. This view refreshes when reconnected.</p>}
      {draftOpen && <section className="draft-panel" id="new-task" aria-label="New task">
        <form onSubmit={create}>
          <label htmlFor="goal">Job description</label>
          <textarea id="goal" ref={draftField} value={goal} onChange={e => setGoal(e.target.value)} maxLength={2000} placeholder="Describe the work…" rows={3}
            onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') e.currentTarget.form?.requestSubmit() }} />
          <div className="form-footer"><small>{goal.length} / 2000</small><button type="submit" className="button" disabled={busy || !goal.trim()}>{busy ? 'Submitting…' : 'Queue job'}</button></div>
        </form>
      </section>}
      <ApprovalPanel approvals={approvals} taskNumbers={jobTaskNumbers} fixture={worker?.mode === 'fixture'} onDecision={async (id, decision) => {
        try {
          await request('/api/approvals/' + encodeURIComponent(id), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision }) })
        } finally { await refresh() }
      }}/>
      <section className="monitor-section" aria-labelledby="active-heading">
        <div className="section-heading"><h2 id="active-heading">Active tasks</h2><span className="section-count">{loading ? '' : activeJobs.length}</span></div>
        {loading ? <p className="empty" role="status">Loading tasks…</p> : activeJobs.length ?
          <ul className="agent-list">{activeJobs.map(renderJob)}</ul> :
          <p className="empty">{search ? 'No active tasks match your search.' : 'No active tasks.'}</p>}
      </section>
      {recentJobs.length > 0 && <section className="monitor-section" aria-labelledby="recent-heading">
        <div className="section-heading"><h2 id="recent-heading">Recent results</h2></div>
        <ul className="agent-list" id="recent-tasks">{(showHistory ? recentJobs : recentJobs.slice(0, recentLimit)).map(renderJob)}</ul>
        {recentJobs.length > recentLimit && <button className="text-button history-button" type="button" aria-expanded={showHistory} aria-controls="recent-tasks"
          onClick={() => setShowHistory(open => !open)}>{showHistory ? 'Show recent results' : 'Show task history'}</button>}
      </section>}
      <details className="tools">
        <summary>More tools{search && <span>Filter active</span>}</summary>
        <div className="tools-content">
          <div className="tools-row">
            <input type="search" aria-label="Filter jobs" placeholder="Filter tasks…" value={filter} onChange={e => setFilter(e.target.value)} />
            <button className="secondary-button" type="button" onClick={() => { refresh(); refreshWorker(); if (selectedRef.current) refreshEvents(selectedRef.current) }}>Refresh</button>
            {worker?.mode === 'fixture' && !approvals.length && <button className="secondary-button" type="button" onClick={async () => {
              try {
                await request('/api/approvals/sample', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
                await refresh()
              } catch (e) { setError((e as Error).message) }
            }}>Test approval</button>}
          </div>
          {workerError && <p className="alert" role="alert">Worker status unavailable: {workerError} <button className="text-button" onClick={refreshWorker}>Retry</button></p>}
          <ConnectedApps />
          <VoiceControls jobs={jobs} ready={!loading} steer={async (id, message) => {
            await request(`/api/jobs/${encodeURIComponent(id)}/instructions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId: crypto.randomUUID(), message }) })
          }} queue={async text => {
            if (!worker || worker.mode === 'claude' || worker.mode === 'codex' || worker.runners.some(runner => runner.provider !== 'fixture')) {
              setGoal(text)
              setDraftOpen(true)
              return 'Task drafted. Review it before submitting.'
            }
            const job = await enqueue(text)
            if (job.status === 'waiting') return 'Task ' + job.taskNumber + ' needs approval.'
            return worker.mode === 'fixture' || worker.runners.length ? 'Test job queued.' : 'Job queued. No runner is reporting in yet.'
          }} />
        </div>
      </details>
    </main>
  </div>
}
