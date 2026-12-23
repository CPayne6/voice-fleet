import { useEffect, useState } from 'react'
import { io } from 'socket.io-client'

type Binding = { provider: string; displayName: string; sessionId: string; generation: string }
type Preview = { id: string; bindings: Binding[]; expiresAt: string }
type Device = Binding & { deviceId: string; id: string; grant: 'read' | 'followup' }

async function request<T>(path: string, body?: object): Promise<T> {
  const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store', redirect: 'error', ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) })
  if (!response.ok) throw new Error('The request is unavailable or expired. Check your session and try again.')
  return response.status === 204 ? undefined as T : response.json() as Promise<T>
}

export function DeviceSetup() {
  const [enabled, setEnabled] = useState(false)
  const [code, setCode] = useState(() => {
    if (location.pathname !== '/device') return ''
    const params = new URLSearchParams(location.search)
    const values = params.getAll('code')
    const value = values.length === 1 && /^[A-Za-z0-9-]{1,128}$/.test(values[0]) ? values[0] : ''
    history.replaceState(null, '', location.pathname)
    return value
  })
  const [preview, setPreview] = useState<Preview | null>(null)
  const [devices, setDevices] = useState<Device[]>([])
  const [grant, setGrant] = useState<'read' | 'followup'>('read')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  async function refresh() { setDevices((await request<{bindings: Device[]}>('/api/devices')).bindings) }
  useEffect(() => { let alive = true; request<{hosted?: {enabled?: boolean}}>('/api/capabilities').then(async capability => {
    if (!alive || capability.hosted?.enabled !== true) return
    const list = await request<{bindings: Device[]}>('/api/devices')
    if (alive) { setDevices(list.bindings); setEnabled(true) }
  }).catch(() => { /* Older and unconfigured servers do not expose hosted setup. */ }); return () => { alive = false } }, [])
  useEffect(() => {
    if (!enabled) return
    const socket = io({withCredentials:true})
    let active = true
    let revision = 0
    const reload = () => { const ticket = ++revision; void request<{bindings: Device[]}>('/api/devices').then(data => { if (active && ticket === revision) setDevices(data.bindings) }).catch(() => { if (active && ticket === revision) setError('Could not refresh connected sessions.') }) }
    socket.on('connect', reload); socket.on('changed', reload)
    return () => { active = false; socket.disconnect() }
  }, [enabled])
  async function inspect(event: React.FormEvent) {
    event.preventDefault(); if (!code.trim() || busy) return
    setBusy(true); setError(''); setNotice(''); setPreview(null)
    try { setPreview(await request<Preview>('/api/devices/preview', { code: code.trim() })); setCode(''); setGrant('read') }
    catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  async function approve() {
    if (!preview || busy) return
    setBusy(true); setError(''); setNotice('')
    try { await request(`/api/devices/${encodeURIComponent(preview.id)}/approve`, { grant }); setPreview(null); setNotice('Access granted.'); await refresh() }
    catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  async function revoke(device: Device) {
    if (busy) return
    setBusy(true); setError(''); setNotice('')
    try { await request(`/api/devices/${encodeURIComponent(device.deviceId)}/bindings/${encodeURIComponent(device.id)}/revoke`, {}); setNotice('Session access revoked.'); await refresh() }
    catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  if (!enabled) return null
  return <section className="pairing" aria-labelledby="device-title">
    <p className="pairing-kicker">OWNER ACCESS</p><h2 id="device-title">Connect agents</h2>
    <p className="pairing-copy">Open the link from your agent, or enter its temporary code. Review every session before granting access.</p>
    {error && <p className="pairing-error" role="alert">{error}</p>}{notice && <p className="pairing-notice" role="status">{notice}</p>}
    <form onSubmit={inspect} className="pairing-form"><label htmlFor="device-code">Temporary code</label><div className="pairing-input-row"><input id="device-code" value={code} onChange={e => setCode(e.target.value)} autoComplete="off" maxLength={128} /><button className="secondary-button" disabled={busy || !code.trim()}>Review</button></div></form>
    {preview && <div className="pairing-review"><h3>Review requested sessions</h3><p className="pairing-copy">These details were supplied by the agent. Verify each session before granting access. This approval applies only to the sessions shown.</p>
      {preview.bindings.map((binding, index) => <dl key={index}><dt>Provider</dt><dd>{binding.provider}</dd><dt>Agent</dt><dd>{binding.displayName}</dd><dt>Session</dt><dd>{binding.sessionId}</dd><dt>Generation</dt><dd>{binding.generation}</dd></dl>)}
      <p className="pairing-copy">Expires {new Date(preview.expiresAt).toLocaleString()}</p><fieldset><legend>Access</legend><label><input type="radio" name="device-grant" checked={grant === 'read'} onChange={() => setGrant('read')} /> Read-only</label><label><input type="radio" name="device-grant" checked={grant === 'followup'} onChange={() => setGrant('followup')} /> Read and send follow-up instructions</label></fieldset>
      <div className="pairing-actions"><button type="button" className="button" disabled={busy || preview.bindings.length === 0} onClick={() => void approve()}>Grant access</button><button type="button" className="secondary-button" disabled={busy} onClick={() => setPreview(null)}>Cancel</button></div></div>}
    <h3 className="pairing-list-title">Connected sessions</h3>{devices.length ? <ul className="pairing-list">{devices.map(device => <li key={device.id}><div><strong>{device.displayName}</strong><span>{device.provider} · {device.sessionId} · {device.generation}</span><span>{device.grant === 'followup' ? 'Read and follow-up' : 'Read-only'}</span></div><button type="button" className="secondary-button" disabled={busy} onClick={() => void revoke(device)}>Revoke</button></li>)}</ul> : <p className="pairing-copy">No connected sessions.</p>}
  </section>
}
