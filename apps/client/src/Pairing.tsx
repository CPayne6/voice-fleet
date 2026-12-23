import { useEffect, useRef, useState } from 'react'

type Pair = { id: string; displayName: string; sessionId: string; generation: string; grant: 'read' | 'followup'; status: string }
type PairList = { pairs: Pair[] }
type Preview = { id: string; displayName: string; sessionId: string; generation: string; expiresAt: string }
type Reply = { sessionId: string; generation: string; requestId: string; reply: string }
const eligible = (pair: Pair) => pair.status === 'claimed' && pair.grant === 'followup'
const same = (a: Pair, b: Pair) => a.id === b.id && a.sessionId === b.sessionId && a.generation === b.generation

async function api<T>(path: string, body?: object): Promise<T> {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), body ? 15000 : 8000)
  try {
    const response = await fetch(path, { credentials:'same-origin', cache:'no-store', redirect:'error', signal:controller.signal, ...(body ? {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)} : {}) })
    if (response.status === 503 || response.status === 404 && !body) throw new Error('Pairing is unavailable or not configured on this server.')
    if (!response.ok) throw new Error('Request failed or expired. Check the code and your session, then try again.')
    if (response.status === 204) return undefined as T
    return await response.json() as T
  } finally { window.clearTimeout(timer) }
}
export function Pairing() {
  const [code,setCode]=useState('')
  const [preview,setPreview]=useState<Preview | null>(null)
  const [pairs,setPairs]=useState<Pair[]>([])
  const [grant,setGrant]=useState<'read'|'followup'>('read')
  const [busy,setBusy]=useState(false)
  const [loaded,setLoaded]=useState(false)
  const [fresh,setFresh]=useState(false)
  const [error,setError]=useState('')
  const [pollError,setPollError]=useState('')
  const [notice,setNotice]=useState('')
  const [selected,setSelected]=useState<Pair | null>(null)
  const [instruction,setInstruction]=useState('')
  const [reply,setReply]=useState<string | null>(null)
  const [sendError,setSendError]=useState('')
  const [sending,setSending]=useState(false)
  const mounted=useRef(false), revision=useRef(0), selection=useRef<Pair | null>(null), selectionRevision=useRef(0), pairSnapshot=useRef<Pair[]>([]), inFlight=useRef(false), polling=useRef(false)
  function select(pair: Pair | null) {
    selection.current=pair; selectionRevision.current++; setSelected(pair);setInstruction('');setReply(null);setSendError('')
  }
  async function refresh(): Promise<Pair[] | null> {
    const ticket=++revision.current
    try {
      const rows=(await api<PairList>('/api/pairing')).pairs.filter(pair => pair.status === 'approved' || pair.status === 'claimed')
      if (!mounted.current || ticket!==revision.current) return null
      pairSnapshot.current=rows;setPairs(rows);setLoaded(true);setFresh(true);setPollError('')
      const active=selection.current
      if(active && !rows.some(pair=>eligible(pair)&&same(pair,active))) { select(null);setNotice('The selected session is no longer available for instructions.') }
      return rows
    } catch(e) {
      if(mounted.current && ticket===revision.current) {setFresh(false);setReply(null);setPollError((e as Error).name==='AbortError'?'Unable to refresh paired agents. Check your connection.':(e as Error).message)}
      return null
    }
  }
  useEffect(()=>{
    mounted.current=true
    const poll=()=>{if(inFlight.current||polling.current)return;polling.current=true;void refresh().finally(()=>{polling.current=false})}
    poll()
    const timer=window.setInterval(poll,3000)
    return ()=>{mounted.current=false;revision.current++;selectionRevision.current++;window.clearInterval(timer)}
  },[])
  async function inspect(e: React.FormEvent) {
    e.preventDefault(); if(!code.trim()||busy)return
    setBusy(true);setError('');setNotice('');setPreview(null)
    try { setPreview(await api<Preview>('/api/pairing/preview',{code:code.trim()})); setCode('');setGrant('read') }
    catch(e){setError((e as Error).message)} finally{setBusy(false)}
  }
  async function approve() {
    if(!preview||busy)return
    setBusy(true);setError('');setNotice('')
    try { await api(`/api/pairing/${encodeURIComponent(preview.id)}/approve`,{grant});setPreview(null);setNotice('Agent access granted. Waiting for the agent to connect.');await refresh() }
    catch(e){setError((e as Error).message)} finally{setBusy(false)}
  }
  async function revoke(id:string) {
    if(busy||inFlight.current)return
    setBusy(true);setError('');setNotice('')
    try { await api(`/api/pairing/${encodeURIComponent(id)}/revoke`,{});if(selection.current?.id===id)select(null);setNotice('Agent access revoked.');await refresh() }
    catch(e){setError((e as Error).message)} finally{setBusy(false)}
  }
  async function send(e: React.FormEvent) {
    e.preventDefault()
    const target=selection.current, text=instruction.trim()
    if(!target||!text||/[\x00-\x1f\x7f]/.test(text)||inFlight.current||busy||!fresh)return
    inFlight.current=true;setSending(true);setSendError('');setReply(null)
    const chosen=selectionRevision.current
    try {
      const latest=await refresh()
      if(!latest||!latest.some(pair=>eligible(pair)&&same(pair,target))) { if(mounted.current&&selectionRevision.current===chosen)setSendError('The session is unavailable. Refresh and try again.');return }
      if(!mounted.current||selectionRevision.current!==chosen||!selection.current||!same(selection.current,target))return
      const requestId=crypto.randomUUID()
      const result=await api<Reply>(`/api/pairing/${encodeURIComponent(target.id)}/instructions`,{sessionId:target.sessionId,generation:target.generation,instruction:text,requestId})
      const verified=await refresh()
      if(!mounted.current||selectionRevision.current!==chosen||!selection.current||!same(selection.current,target)||!pairSnapshot.current.some(pair=>eligible(pair)&&same(pair,target)))return
      if(!verified||!verified.some(pair=>eligible(pair)&&same(pair,target)))throw new Error('Session could not be verified')
      if(result.sessionId!==target.sessionId||result.generation!==target.generation||result.requestId!==requestId||typeof result.reply!=='string'||!result.reply.trim()||result.reply.length>500)throw new Error('Unexpected response')
      setReply(result.reply);setInstruction('')
    } catch {
      if(mounted.current&&selectionRevision.current===chosen)setSendError('Delivery could not be confirmed. Check the agent before sending again.')
    } finally {inFlight.current=false;if(mounted.current)setSending(false)}
  }
  return <section className="pairing" aria-labelledby="pairing-title"><div className="pairing-heading"><div><p className="pairing-kicker">OWNER ACCESS</p><h2 id="pairing-title">Paired agents</h2></div></div><p className="pairing-copy">Connect an agent with its temporary code. Review the details before granting access.</p>
    {(error||pollError) && <div className="pairing-error" role="alert">{error||pollError} <button type="button" onClick={()=>{setError('');void refresh()}}>Retry list</button></div>}
    {notice && <p className="pairing-notice" role="status">{notice}</p>}
    <form onSubmit={inspect} className="pairing-form"><label htmlFor="pairing-code">Temporary code</label><div className="pairing-input-row"><input id="pairing-code" value={code} onChange={e=>setCode(e.target.value)} autoComplete="off" maxLength={128} placeholder="Enter code" /><button className="secondary-button" disabled={busy||!code.trim()}>Review</button></div></form>
    {preview && <div className="pairing-review"><h3>Review agent</h3><p className="pairing-copy">The agent supplied these details. Verify them with the person or device you expect. Its name is a lowercase spoken alias.</p><dl><dt>Agent name</dt><dd>{preview.displayName}</dd><dt>Session</dt><dd>{preview.sessionId}</dd><dt>Generation</dt><dd>{preview.generation}</dd><dt>Code expires</dt><dd>{new Date(preview.expiresAt).toLocaleString()}</dd></dl><fieldset><legend>Access</legend><label><input type="radio" name="pairing-grant" checked={grant==='read'} onChange={()=>setGrant('read')} /> Read-only</label><label><input type="radio" name="pairing-grant" checked={grant==='followup'} onChange={()=>setGrant('followup')} /> Read and send follow-up instructions</label></fieldset><div className="pairing-actions"><button type="button" className="button" disabled={busy} onClick={()=>void approve()}>Grant access</button><button type="button" className="secondary-button" disabled={busy} onClick={()=>setPreview(null)}>Cancel</button></div></div>}
    <h3 className="pairing-list-title">Connected agents</h3>{pairs.length ? <ul className="pairing-list">{pairs.map(pair=><li key={pair.id}><div><strong>{pair.displayName}</strong><span>{pair.sessionId} - generation {pair.generation}</span><span>{pair.grant==='followup'?'Read and follow-up':'Read-only'} · {pair.status === 'claimed' ? 'Connected' : 'Waiting for agent'}</span></div><div className="pairing-item-actions">{eligible(pair)&&<button type="button" className="secondary-button" disabled={busy||!fresh} onClick={()=>select(pair)}>Message agent</button>}<button type="button" className="secondary-button" disabled={busy||sending} onClick={()=>void revoke(pair.id)}>Revoke</button></div></li>)}</ul> : loaded ? <p className="pairing-copy">No paired agents.</p> : null}
    {selected && <form className="pairing-instruction" onSubmit={send} aria-labelledby="pairing-instruction-title"><h3 id="pairing-instruction-title">Send an instruction</h3><p className="pairing-copy">To {selected.displayName} · {selected.sessionId} · generation {selected.generation}</p><label htmlFor="pairing-instruction">Instruction</label><textarea id="pairing-instruction" value={instruction} onChange={e=>setInstruction(e.target.value)} rows={4} maxLength={2000} disabled={sending} aria-describedby="pairing-instruction-help" /><p id="pairing-instruction-help" className="pairing-copy">Up to 2,000 characters on one line.</p><div className="pairing-actions"><button className="button" disabled={busy||sending||!fresh||!instruction.trim()||/[\x00-\x1f\x7f]/.test(instruction.trim())}>Send instruction</button><button type="button" className="secondary-button" onClick={()=>select(null)}>Close</button></div>{sending && <p role="status" className="pairing-copy">Waiting for the agent…</p>}{sendError && <p role="alert" className="pairing-error">{sendError}</p>}{reply!==null && <div className="pairing-response"><h3>Agent reply</h3><p>{reply}</p></div>}</form>}
  </section>
}
