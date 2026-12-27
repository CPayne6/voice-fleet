import { useEffect, useRef, useState } from 'react'
import { io } from 'socket.io-client'
import { VoiceManager } from './VoiceManager'

type Binding = { provider: string; displayName: string; sessionId: string; generation: string }
type Preview = { id: string; bindings: Binding[]; expiresAt: string }
type Device = Binding & { deviceId: string; id: string; grant: 'read' | 'followup'; status: 'approved' | 'claimed'; connectorOnline?: boolean | null }
type Status = { sessionId:string; generation:string; state:string; canFollowUp:boolean; summary?:string }
type Receipt = { sessionId:string; generation:string; requestId:string; status:'accepted'; reply?:string }
const same=(a:Device,b:Device)=>a.deviceId===b.deviceId&&a.id===b.id&&a.sessionId===b.sessionId&&a.generation===b.generation&&a.grant===b.grant
const current=(item:Device)=>item.status==='claimed'
export async function request<T>(path: string, body?: object): Promise<T> {
  const controller=new AbortController(), timer=window.setTimeout(()=>controller.abort(),path.includes('/status?')||body?15000:8000)
  try {
    const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal:controller.signal, ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) })
    if (!response.ok) throw new Error('The request is unavailable or expired. Check your session and try again.')
    return response.status === 204 ? undefined as T : await response.json() as T
  } finally {window.clearTimeout(timer)}
}

export function DeviceSetup({onChange}: {onChange?: () => void}) {
  const [enabled, setEnabled] = useState(false)
  const [code, setCode] = useState(() => {
    if (location.pathname !== '/device') return ''
    const params = new URLSearchParams(location.search), values = params.getAll('code')
    const value = values.length === 1 && /^[A-Za-z0-9-]{1,128}$/.test(values[0]) ? values[0] : ''
    history.replaceState(null, '', location.pathname); return value
  })
  const [preview, setPreview] = useState<Preview | null>(null)
  const [devices, setDevices] = useState<Device[]>([])
  const [grant, setGrant] = useState<'read' | 'followup'>('read')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [fresh,setFresh]=useState(false), [selected,setSelected]=useState<Device|null>(null), [instruction,setInstruction]=useState(''), [controlBusy,setControlBusy]=useState(false), [controlError,setControlError]=useState(''), [receipt,setReceipt]=useState(''), [progress,setProgress]=useState<Status|null>(null)
  const mounted=useRef(false), revision=useRef(0), selection=useRef<Device|null>(null), selectionRevision=useRef(0), snapshot=useRef<Device[]>([]), inFlight=useRef(false), polling=useRef(false)
  function select(item:Device|null) {selection.current=item;selectionRevision.current++;setSelected(item);setInstruction('');setControlError('');setReceipt('');setProgress(null)}
  async function refresh():Promise<Device[]|null> {
    const ticket=++revision.current
    try {
      const list=(await request<{bindings:Device[]}>('/api/devices')).bindings
      if(!mounted.current||ticket!==revision.current)return null
      snapshot.current=list;setDevices(list);setFresh(true)
      const active=selection.current
      if(active&&!list.some(item=>current(item)&&same(item,active))){select(null);setNotice('The selected session is no longer available.')}
      return list
    } catch {
      if(mounted.current&&ticket===revision.current){setFresh(false);setReceipt('');setProgress(null);setError('Could not refresh connected sessions.')}
      return null
    }
  }
  useEffect(() => {
    mounted.current=true
    void request<{hosted?: {enabled?: boolean}}>('/api/capabilities').then(async capability => { if(!mounted.current||capability.hosted?.enabled!==true)return;setEnabled(true);await refresh() }).catch(()=>{})
    return ()=>{mounted.current=false;revision.current++;selectionRevision.current++}
  }, [])
  useEffect(() => {
    if (!enabled) return
    const socket=io({withCredentials:true})
    const poll=()=>{if(inFlight.current||polling.current)return;polling.current=true;void refresh().finally(()=>{polling.current=false})}
    const changed = () => { poll(); onChange?.() }
    socket.on('connect',changed);socket.on('changed',changed)
    const timer=window.setInterval(poll,5000)
    return ()=>{window.clearInterval(timer);socket.disconnect()}
  }, [enabled,onChange])
  async function inspect(event: React.FormEvent) {
    event.preventDefault(); if (!code.trim() || busy) return
    setBusy(true); setError(''); setNotice(''); setPreview(null)
    try { setPreview(await request<Preview>('/api/devices/preview', { code: code.trim() })); setCode(''); setGrant('read') }
    catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  async function approve() {
    if (!preview || busy) return
    setBusy(true); setError(''); setNotice('')
    try { await request(`/api/devices/${encodeURIComponent(preview.id)}/approve`, { grant }); setPreview(null); setNotice('Access granted. Waiting for the agent to connect.'); await refresh() }
    catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  async function revoke(device: Device) {
    if (busy||inFlight.current) return
    setBusy(true); setError(''); setNotice('')
    try { await request(`/api/devices/${encodeURIComponent(device.deviceId)}/bindings/${encodeURIComponent(device.id)}/revoke`, {}); if(selection.current&&same(selection.current,device))select(null);setNotice('Session access revoked.'); await refresh() }
    catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  async function control(operation:'status'|'send',event?:React.FormEvent) {
    event?.preventDefault();const target=selection.current, text=instruction.trim()
    if(!target||!fresh||busy||inFlight.current||!current(target)||operation==='send'&&(target.grant!=='followup'||!text||/[\x00-\x1f\x7f]/.test(text)))return
    inFlight.current=true;setControlBusy(true);setControlError('');if(operation==='send')setReceipt('');else setProgress(null)
    const chosen=selectionRevision.current
    try {
      const before=await refresh()
      if(!before||!before.some(item=>current(item)&&same(item,target)))throw Error('Session unavailable')
      if(!mounted.current||selectionRevision.current!==chosen||!selection.current||!same(selection.current,target))return
      const base=`/api/devices/${encodeURIComponent(target.deviceId)}/bindings/${encodeURIComponent(target.id)}`
      if(operation==='status') {
        const query=new URLSearchParams({sessionId:target.sessionId,generation:target.generation})
        const result=await request<Status>(`${base}/status?${query}`)
        const after=await refresh()
        if(!mounted.current||selectionRevision.current!==chosen||!selection.current||!same(selection.current,target))return
        if(!after||!after.some(item=>current(item)&&same(item,target))||result.sessionId!==target.sessionId||result.generation!==target.generation||!['idle','running','waiting','completed','failed','cancelled'].includes(result.state)||typeof result.canFollowUp!=='boolean'||(result.summary!==undefined&&(typeof result.summary!=='string'||result.summary.length>1000)))throw Error('Status unavailable')
        setProgress(result)
      } else {
        const requestId=crypto.randomUUID()
        const result=await request<Receipt>(`${base}/instructions`,{sessionId:target.sessionId,generation:target.generation,instruction:text,requestId})
        const after=await refresh()
        if(!mounted.current||selectionRevision.current!==chosen||!selection.current||!same(selection.current,target))return
        if(!after||!after.some(item=>current(item)&&same(item,target))||result.sessionId!==target.sessionId||result.generation!==target.generation||result.requestId!==requestId||result.status!=='accepted'||(result.reply!==undefined&&(typeof result.reply!=='string'||result.reply.length>500)))throw Error('Receipt unavailable')
        setReceipt(result.reply||'Instruction accepted. Check status for a later update.');setInstruction('')
      }
    } catch {
      if(mounted.current&&selectionRevision.current===chosen)setControlError(operation==='send'?'Delivery could not be confirmed. Check the session before sending again.':'Could not check this session. Try again when it is connected.')
    } finally {inFlight.current=false;if(mounted.current)setControlBusy(false)}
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
    <h3 className="pairing-list-title">Connected sessions</h3><p className="pairing-copy">Agent names are supplied by the devices. Choose an exact session; names do not reveal its local workspace. Connector online means a recent authenticated poll, not proof of provider sign-in.</p><button type="button" className="secondary-button" disabled={busy||controlBusy} onClick={()=>void refresh()}>Refresh sessions</button>{devices.length ? <ul className="pairing-list">{devices.map(device => <li key={device.id}><div><strong>{device.displayName}</strong><span>{device.provider} · {device.sessionId} · {device.generation}</span><span>{device.grant === 'followup' ? 'Read and follow-up' : 'Read-only'} · {current(device)?'Paired':'Waiting for agent'}</span>{current(device)&&<span>{device.connectorOnline===true?'Connector online':device.connectorOnline===false?'Connector offline':'Connector status unavailable'}</span>}</div><div className="pairing-item-actions">{current(device)&&<button type="button" className="secondary-button" disabled={busy||!fresh} onClick={()=>select(device)}>View session</button>}<button type="button" className="secondary-button" disabled={busy||controlBusy} onClick={() => void revoke(device)}>Revoke</button></div></li>)}</ul> : <p className="pairing-copy">No connected sessions.</p>}
    {selected&&<form className="pairing-instruction" onSubmit={e=>void control('send',e)} aria-labelledby="hosted-session-title"><h3 id="hosted-session-title">Session {selected.displayName}</h3><p className="pairing-copy">{selected.provider} · {selected.sessionId} · generation {selected.generation}</p><div className="pairing-actions"><button type="button" className="secondary-button" disabled={busy||controlBusy||!fresh} onClick={()=>void control('status')}>Check status</button><button type="button" className="secondary-button" onClick={()=>select(null)}>Close</button></div>{progress&&<div className="pairing-response"><h3>Session status</h3><p className="pairing-copy">This is the session state, not proof that a task is running. Agent updates may be delayed.</p><p>{progress.state}{!progress.canFollowUp?' · Follow-ups unavailable':''}</p>{progress.summary&&<><h3>Agent update</h3><p>{progress.summary}</p></>}</div>}{selected.grant==='followup'&&<><label htmlFor="hosted-instruction">Instruction</label><textarea id="hosted-instruction" value={instruction} onChange={e=>setInstruction(e.target.value)} maxLength={2000} rows={4} disabled={controlBusy} aria-describedby="hosted-instruction-help"/><p className="pairing-copy" id="hosted-instruction-help">Up to 2,000 characters on one line.</p><button className="button" disabled={busy||controlBusy||!fresh||!instruction.trim()||/[\x00-\x1f\x7f]/.test(instruction.trim())}>Send instruction</button></>}{controlBusy&&<p role="status" className="pairing-copy">Waiting for this agent…</p>}{controlError&&<p role="alert" className="pairing-error">{controlError}</p>}{receipt&&<div className="pairing-response"><h3>Agent receipt</h3><p>{receipt}</p></div>}</form>}
    {fresh && <VoiceManager devices={devices} request={request} refresh={refresh} />}
  </section>
}
