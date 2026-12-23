import { useEffect, useState } from 'react'

type Pair = { id: string; displayName: string; sessionId: string; generation: string; grant: 'read' | 'followup'; status: string }
type PairList = { pairs: Pair[] }
type Preview = { id: string; displayName: string; sessionId: string; generation: string; expiresAt: string }

async function api<T>(path: string, body?: object): Promise<T> {
  const response = await fetch(path, { credentials:'same-origin', cache:'no-store', redirect:'error', ...(body ? {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)} : {}) })
  if (response.status === 503 || response.status === 404 && !body) throw new Error('Pairing is unavailable or not configured on this server.')
  if (!response.ok) throw new Error('Request failed or expired. Check the code and your session, then try again.')
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}
export function Pairing() {
  const [code,setCode]=useState('')
  const [preview,setPreview]=useState<Preview | null>(null)
  const [pairs,setPairs]=useState<Pair[]>([])
  const [grant,setGrant]=useState<'read'|'followup'>('read')
  const [busy,setBusy]=useState(false)
  const [loaded,setLoaded]=useState(false)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  async function refresh() { setPairs((await api<PairList>('/api/pairing')).pairs.filter(pair => (pair.status === 'approved' || pair.status === 'claimed'))); setLoaded(true) }
  useEffect(()=>{ let alive=true; api<PairList>('/api/pairing').then(data=>{if(alive){setPairs(data.pairs.filter(pair => (pair.status === 'approved' || pair.status === 'claimed')));setLoaded(true)}}).catch(e=>{if(alive)setError((e as Error).message)}); return ()=>{alive=false} },[])
  async function inspect(e: React.FormEvent) {
    e.preventDefault(); if(!code.trim()||busy)return
    setBusy(true);setError('');setNotice('');setPreview(null)
    try { setPreview(await api<Preview>('/api/pairing/preview',{code:code.trim()})); setCode('');setGrant('read') }
    catch(e){setError((e as Error).message)} finally{setBusy(false)}
  }
  async function approve() {
    if(!preview||busy)return
    setBusy(true);setError('');setNotice('')
    try { await api(`/api/pairing/${encodeURIComponent(preview.id)}/approve`,{grant});setPreview(null);setNotice('Agent access granted.');await refresh() }
    catch(e){setError((e as Error).message)} finally{setBusy(false)}
  }
  async function revoke(id:string) {
    if(busy)return
    setBusy(true);setError('');setNotice('')
    try { await api(`/api/pairing/${encodeURIComponent(id)}/revoke`,{});setNotice('Agent access revoked.');await refresh() }
    catch(e){setError((e as Error).message)} finally{setBusy(false)}
  }
  return <section className="pairing" aria-labelledby="pairing-title"><div className="pairing-heading"><div><p className="pairing-kicker">OWNER ACCESS</p><h2 id="pairing-title">Paired agents</h2></div></div><p className="pairing-copy">Connect an agent with its temporary code. Review the details before granting access.</p>
    {error && <div className="pairing-error" role="alert">{error} <button type="button" onClick={()=>{setError('');void refresh().catch(e=>setError((e as Error).message))}}>Retry list</button></div>}
    {notice && <p className="pairing-notice" role="status">{notice}</p>}
    <form onSubmit={inspect} className="pairing-form"><label htmlFor="pairing-code">Temporary code</label><div className="pairing-input-row"><input id="pairing-code" value={code} onChange={e=>setCode(e.target.value)} autoComplete="off" maxLength={128} placeholder="Enter code" /><button className="secondary-button" disabled={busy||!code.trim()}>Review</button></div></form>
    {preview && <div className="pairing-review"><h3>Review agent</h3><p className="pairing-copy">The agent supplied these details. Verify them with the person or device you expect. Its name is a lowercase spoken alias.</p><dl><dt>Agent name</dt><dd>{preview.displayName}</dd><dt>Session</dt><dd>{preview.sessionId}</dd><dt>Generation</dt><dd>{preview.generation}</dd><dt>Code expires</dt><dd>{new Date(preview.expiresAt).toLocaleString()}</dd></dl><fieldset><legend>Access</legend><label><input type="radio" name="pairing-grant" checked={grant==='read'} onChange={()=>setGrant('read')} /> Read-only</label><label><input type="radio" name="pairing-grant" checked={grant==='followup'} onChange={()=>setGrant('followup')} /> Read and send follow-up instructions</label></fieldset><div className="pairing-actions"><button type="button" className="button" disabled={busy} onClick={()=>void approve()}>Grant access</button><button type="button" className="secondary-button" disabled={busy} onClick={()=>setPreview(null)}>Cancel</button></div></div>}
    <h3 className="pairing-list-title">Connected agents</h3>{pairs.length ? <ul className="pairing-list">{pairs.map(pair=><li key={pair.id}><div><strong>{pair.displayName}</strong><span>{pair.sessionId} - generation {pair.generation}</span><span>{pair.grant==='followup'?'Read and follow-up':'Read-only'}</span></div><button type="button" className="secondary-button" disabled={busy} onClick={()=>void revoke(pair.id)}>Revoke</button></li>)}</ul> : loaded ? <p className="pairing-copy">No paired agents.</p> : null}
  </section>
}
