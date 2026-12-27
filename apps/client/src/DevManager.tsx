import {useCallback, useEffect, useState, type ComponentProps} from 'react'
import {createRoot} from 'react-dom/client'
import '@fleet/theme/theme.css'
import './index.css'
import './pairing.css'
import {FleetHeader} from './FleetHeader'
import {VoiceManager} from './VoiceManager'

type Devices = ComponentProps<typeof VoiceManager>['devices']
type Settings = {version:string|null; bindings:{id:string}[]}
async function request<T>(path:string,body?:object):Promise<T> {
  const response=await fetch(path,{method:body?'POST':'GET',redirect:'error',cache:'no-store',
    ...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})})
  if(!response.ok) throw Error(String(response.status))
  return response.status===204 ? undefined as T : response.json()
}

function DevManager(){
  const [state,setState]=useState<{devices:Devices;settings:Settings}|null>(null)
  const [status,setStatus]=useState('Loading…')
  const [text,setText]=useState('')
  const [busy,setBusy]=useState(false)
  const [answer,setAnswer]=useState('')
  const refresh=useCallback(async()=>{
    setAnswer('')
    try {
      const [{bindings},settings]=await Promise.all([request<{bindings:Devices}>('/api/devices'),request<Settings>('/api/manager')])
      setState({devices:bindings,settings})
      setStatus(bindings.some(b=>b.status==='claimed'&&b.grant==='followup')?'':'Waiting for a chat with permission to receive instructions. Refresh after linking.')
    } catch { setState(null);setStatus('Session unavailable. Approve a chat on this PC and reopen the manager.') }
  },[])
  useEffect(()=>{void refresh()},[refresh])
  const saved=state?.devices.find(d=>d.id===state.settings.bindings[0]?.id)
  return <><FleetHeader><button className="secondary-button" disabled={busy} onClick={()=>void refresh()}>Refresh</button></FleetHeader>
    <main><p className="pairing-kicker">LOCAL DEVELOPMENT</p><h1>Voice manager</h1>
      <p className="pairing-copy">Test the voice route with typed requests. Linked agents can take real actions using their own permissions.</p>
      {status&&<p role="status" className="pairing-notice">{status}</p>}
      {state&&<VoiceManager local devices={state.devices} request={request} refresh={refresh}/>}
      {saved&&<form className="pairing pairing-form" onSubmit={async e=>{
        e.preventDefault()
        if(busy||!text.trim())return
        setBusy(true);setAnswer('')
        try{
          const {reply}=await request<{reply:string}>('/dev/manager/turn',{
            version:state?.settings.version,text:text.trim(),requestId:crypto.randomUUID()})
          setText('');setAnswer(reply)
        } catch(error){
          setAnswer(error instanceof Error&&error.message==='422'?'Start with Fleet and use a free-form instruction. Built-in commands are unavailable here.':'No confirmed reply. Check the chat before retrying, then refresh the manager.')
        } finally {setBusy(false)}
      }}>
        <label htmlFor="turn">Send to {saved.displayName} · {saved.provider}</label>
        <div className="pairing-input-row"><input id="turn" maxLength={2000} required value={text} disabled={busy}
          autoComplete="off" spellCheck={false} placeholder="Fleet, summarize your last task" onChange={e=>setText(e.target.value)}/>
          <button className="button" disabled={busy||!text.trim()}>Send</button></div>
        <p className="pairing-copy">Start listening in the linked chat first. Only explicitly shared answers appear here.</p>
        <p role="status" className="pairing-notice">{busy?'Waiting for the manager…':answer}</p>
      </form>}
    </main></>
}

createRoot(document.getElementById('root')!).render(<DevManager/>)
