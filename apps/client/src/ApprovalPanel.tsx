import { useEffect, useState } from 'react'
import './approvals.css'

type Approval = { id: string; jobId: string; operation: string; expiresAt: string }
type Props = { approvals: Approval[]; taskNumbers: Map<string, number>; fixture: boolean; onDecision: (id: string, decision: 'approved' | 'denied') => Promise<void> }

export function ApprovalPanel({ approvals, taskNumbers, fixture, onDecision }: Props) {
  const [confirming, setConfirming] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer) }, [])
  if (!approvals.length) return null
  async function decide(item: Approval, decision: 'approved' | 'denied') {
    if (busy || Date.parse(item.expiresAt) <= Date.now() || !Number.isFinite(Date.parse(item.expiresAt))) return
    setBusy(item.id); setError('')
    try { await onDecision(item.id, decision); setConfirming(null) }
    catch (e) { setError(e instanceof Error ? e.message : 'Decision failed. Please try again.'); setConfirming(null) }
    finally { setBusy(null) }
  }
  return <section className="approval-panel" aria-label="Pending approvals">
    <div className="approval-header"><h2>Pending approvals</h2><span>{approvals.length}</span></div>
    {fixture && <p className="approval-intro">Fixture approvals run a temporary file check when confirmed.</p>}
    {error && <p className="approval-error" role="alert">{error}</p>}
    <div className="approval-list">{approvals.map(item => {
      const time = Date.parse(item.expiresAt)
      const expired = !Number.isFinite(time) || time <= now
      return <article className="approval-item" key={item.id}>
        <div className="approval-meta"><span>{taskNumbers.has(item.jobId) ? "Task #" + taskNumbers.get(item.jobId) : "Task details unavailable"}</span><span>{expired ? 'Expired' : `Expires ${new Date(time).toLocaleString()}`}</span></div>
        <p className="approval-label">Requested operation</p><pre className="approval-operation">{item.operation}</pre>
        {confirming === item.id && !expired ? <div className="approval-confirm"><p>Approve this exact operation?</p><div className="approval-actions"><button type="button" disabled={!!busy} onClick={() => void decide(item, 'approved')}>Confirm approval</button><button type="button" disabled={!!busy} onClick={() => setConfirming(null)}>Back</button></div></div> : <div className="approval-actions"><button type="button" disabled={expired || !!busy} onClick={() => { setError(''); setConfirming(item.id) }}>Review approval</button><button type="button" disabled={expired || !!busy} onClick={() => void decide(item, 'denied')}>Deny</button></div>}
      </article>
    })}</div>
  </section>
}
