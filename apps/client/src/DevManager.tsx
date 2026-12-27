import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react'
import {createRoot} from 'react-dom/client'
import '@fleet/theme/theme.css'
import './pairing.css'
import './dev-manager.css'
import {useLocalVoice,localVoice,demo} from './useLocalVoice'
import {FleetHeader} from './FleetHeader'
import {VoiceManager, managerName, providerName, type Device} from './VoiceManager'

type Settings = {version:string|null; bindings:{id:string}[]}
type Turn = {id:string; text:string; time:string; reply?:string; notice?:string; error?:boolean}
async function request<T>(path:string,body?:object):Promise<T> {
  const response=await fetch(path,{method:body?'POST':'GET',redirect:'error',cache:'no-store',
    ...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})})
  if(!response.ok) throw Error(String(response.status))
  return response.status===204 ? undefined as T : response.json()
}

const glyphs={
  back:'M20 12H4m7-7-7 7 7 7',
  settings:'M3 7h6m4 0h8M3 17h10m4 0h4M9 4h4v6H9zM13 14h4v6h-4z',
  send:'M12 20V4m-7 7 7-7 7 7',
  mic:'M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 10v1a7 7 0 0 0 14 0v-1M12 18v4M9 22h6',
  stop:'M6 6h12v12H6z',
  lock:'M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3m-4 4v3',
}
function Icon({name}:{name:keyof typeof glyphs}){
  return <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={glyphs[name]}/></svg>
}

function Conversation({agent,name,version,settings}:{agent:Device;name:string;version:string;settings:()=>void}){
  const [text,setText]=useState('')
  const [turns,setTurns]=useState<Turn[]>([])
  const [busy,setBusy]=useState(false)
  const voice=useLocalVoice(version,setText)
  const active=voice.phase!=='idle'
  const log=useRef<HTMLDivElement>(null)
  const field=useRef<HTMLTextAreaElement>(null)
  const tail=useRef(true)
  useLayoutEffect(()=>{
    const node=log.current!
    const follow=()=>{if(tail.current)node.scrollTop=node.scrollHeight}
    follow()
    const observer=new ResizeObserver(follow)
    observer.observe(node)
    return ()=>observer.disconnect()
  },[turns])
  useLayoutEffect(()=>{
    const node=field.current!
    node.style.height='auto'
    node.style.height=node.scrollHeight+'px'
  },[text])
  async function submit(){
    const message=text.trim().replace(/[\r\n]+/g,' ')
    if(busy||active||!message)return
    voice.end()
    const id=crypto.randomUUID()
    const time=new Date().toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})
    tail.current=true
    setTurns(prev=>[...prev.slice(-49),{id,text:message,time}])
    setBusy(true)
    setText('')
    let result:Partial<Turn>
    try{
      const {reply}=await request<{reply:string}>('/dev/manager/turn',{version,text:message,requestId:id})
      const prefix='Manager '+agent.displayName+': '
      if(reply.startsWith(prefix))result={reply:reply.slice(prefix.length)}
      else if(reply==='Manager '+agent.displayName+' replied without sharing the answer.')
        result={notice:'Answer sharing is off. Read the reply in the linked chat.'}
      else result={error:true,notice:reply.startsWith('Voice manager unavailable.')
        ?'Manager unavailable. Start listening in your chat and check manager settings.':reply}
    }catch(error){
      const invalid=error instanceof Error&&error.message==='422'
      result={error:true,notice:invalid?'Not sent. Start with “Fleet,” and ask the manager directly. Built-in commands are unavailable here.':
        'No confirmed reply. Check the linked chat before retrying.'}
      if(invalid)setText(message)
    }finally{setBusy(false)}
    setTurns(prev=>prev.map(turn=>turn.id===id?{...turn,...result}:turn))
  }
  return <>
    <FleetHeader identity={<span className="chat-identity"><strong>{name}</strong>
      <small>{demo?'Demo':providerName(agent.provider)} · Local Fleet</small></span>}>
      <button className="touch-icon" type="button" aria-label="Manager settings" disabled={busy||active} onClick={settings}><Icon name="settings"/></button>
    </FleetHeader>
    <main className="conversation">
      <h1 className="sr-only" tabIndex={-1} data-pane-title>Conversation with {name}</h1>
      <div ref={log} className="chat-history" role="log" aria-label="Conversation" aria-live="polite" tabIndex={0}
        onScroll={e=>{const node=e.currentTarget;tail.current=node.scrollHeight-node.scrollTop-node.clientHeight<60}}>
        {!turns.length&&<div className="chat-empty">
          <h2>Message {name}</h2>
          <p>{demo?'This local demo echoes your request and takes no action. Begin with the word Fleet.':'Start listening in the linked chat, then begin each request with the word Fleet.'}</p>
        </div>}
        {turns.map(turn=><article key={turn.id} className="chat-turn">
          <div className="chat-sent"><span className="sr-only">You</span><p>{turn.text}</p><time>{turn.time}</time></div>
          {turn.reply?<div className="chat-received"><strong>{name}</strong><p>{turn.reply}</p>
            {localVoice&&<button type="button" className="chat-play" disabled={busy||active} onClick={()=>void voice.start(turn.reply)}>Play reply</button>}</div>
            :<p className={turn.error?'chat-error':'chat-notice'}>{turn.notice??'Waiting for '+name+'…'}</p>}
        </article>)}
      </div>
      <form className="chat-composer" onSubmit={e=>{e.preventDefault();void submit()}}>
        {voice.notice&&<p className="chat-audio" role="status">{voice.notice}</p>}
        <div>
          {localVoice&&!active&&!text.trim()&&<button type="button" className="touch-icon" aria-label="Record message" disabled={busy} onClick={()=>void voice.start()}><Icon name="mic"/></button>}
          {active&&<button type="button" className="secondary-button" onClick={()=>voice.end()}>{['playing','preparing'].includes(voice.phase)?'Stop playback':'Cancel'}</button>}
          <textarea ref={field} rows={1} id="turn" aria-label={'Message '+name} maxLength={2000} required
            value={text} readOnly={busy||active} enterKeyHint="send" autoComplete="off" spellCheck={false}
            placeholder={active?'':localVoice?'Fleet, …':'Fleet, summarize your last task'} onChange={e=>setText(e.target.value)}
            onKeyDown={e=>{
              if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();void submit()}
            }}/>
          {voice.phase==='listening'?<button type="button" className="button touch-icon" aria-label="Stop recording" onClick={voice.stop}><Icon name="stop"/></button>
            :<button type="submit" className="button touch-icon" aria-label="Send" disabled={busy||active||!text.trim()}><Icon name="send"/></button>}
        </div>
        <small><Icon name="lock"/>{demo?'Local echo demo · No coding agent':'Only shared answers appear here'}</small>
      </form>
    </main>
  </>
}

function DevManager(){
  const [state,setState]=useState<{devices:Device[];settings:Settings}|null>(null)
  const [status,setStatus]=useState('Loading…')
  const [editing,setEditing]=useState(false)
  const shell=useRef<HTMLDivElement>(null)
  const refresh=useCallback(async()=>{
    try {
      const [{bindings},settings]=await Promise.all([request<{bindings:Device[]}>('/api/devices'),request<Settings>('/api/manager')])
      const devices=bindings.filter(b=>!b.automatic&&b.status==='claimed'&&b.grant==='followup')
      setState({devices,settings})
      setStatus(devices.length?'':'Link a chat with permission to send instructions, then refresh.')
    } catch { setState(null);setStatus('Session unavailable. Approve a chat on this PC and reopen the manager.') }
  },[])
  useEffect(()=>{void refresh()},[refresh])
  useEffect(()=>{
    if(!state||state.devices.length)return
    // The plugin claims its approval asynchronously.
    const timer=window.setTimeout(()=>void refresh(),1500)
    return ()=>window.clearTimeout(timer)
  },[state,refresh])
  useLayoutEffect(()=>{
    const viewport=window.visualViewport
    if(!viewport)return
    const adjust=()=>{
      if(viewport.scale!==1)return
      shell.current!.style.height=viewport.height+'px'
      shell.current!.style.top=viewport.offsetTop+'px'
    }
    adjust()
    viewport.addEventListener('resize',adjust)
    viewport.addEventListener('scroll',adjust)
    return ()=>{viewport.removeEventListener('resize',adjust);viewport.removeEventListener('scroll',adjust)}
  },[])
  const saved=state?.devices.find(d=>d.id===state.settings.bindings[0]?.id)
  const chat=saved&&state?.settings.version
  const pane=chat&&!editing?'chat':'settings'
  useEffect(()=>{
    shell.current?.querySelector<HTMLElement>('.chat-screen:not([hidden]) [data-pane-title], .chat-settings [data-pane-title]')?.focus({preventScroll:true})
  },[pane,chat])
  return <div ref={shell} className="local-manager">
    {chat&&<div className="chat-screen" hidden={editing}>
      <Conversation key={chat} agent={saved} name={managerName(saved,state.devices)} version={chat} settings={()=>setEditing(true)}/>
    </div>}
    {(!chat||editing)&&<>
      <FleetHeader>
        {chat&&<button className="touch-icon" aria-label="Back to chat" onClick={()=>setEditing(false)}><Icon name="back"/></button>}
        <button className="secondary-button" onClick={()=>void refresh()}>Refresh</button>
      </FleetHeader>
      <main className="chat-settings">
        <p>{demo?'Local echo demo · No coding agent':'Local development'}</p>
        <h1 id="settings-title" tabIndex={-1} data-pane-title>{chat?'Manager settings':'Choose a manager'}</h1>
        {status&&<p role="status" className="pairing-notice">{status}</p>}
        {state&&<VoiceManager local demo={demo} devices={state.devices} request={request} refresh={refresh} onSaved={()=>setEditing(false)}/>}
      </main>
    </>}
  </div>
}

createRoot(document.getElementById('root')!).render(<DevManager/>)
