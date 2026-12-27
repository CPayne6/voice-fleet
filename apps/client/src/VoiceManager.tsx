import {useEffect, useState} from 'react'

type Snapshot = {id:string; deviceId:string; sessionId:string; generation:string}
export type Device = Snapshot & {provider:string; displayName:string; status:string; grant:string; automatic?:boolean}
type Launcher = {project:string;provider:string;revision:string;version:string|null;active:boolean;shareAnswers:boolean}
type Grant = {version:string|null; bindings:Snapshot[];launchers?:Launcher[]}
const same = (a:Snapshot,b:Snapshot) => a.id===b.id && a.deviceId===b.deviceId &&
  a.sessionId===b.sessionId && a.generation===b.generation
const snapshot = ({id,deviceId,sessionId,generation}:Device):Snapshot => ({id,deviceId,sessionId,generation})

export function providerName(provider:string) {
  return provider==='codex'?'Codex':provider==='claude'?'Claude Code':provider
}

export function managerName(device:Device,devices:Device[]) {
  // The API lists newest first. Number older sessions first so a newly linked namesake
  // does not relabel an existing chat. Grant checks still use the exact snapshot.
  const siblings=devices.filter(d=>d.displayName===device.displayName&&d.provider===device.provider).reverse()
  return device.displayName+(siblings.length>1?' · Session '+(siblings.indexOf(device)+1):'')
}

export function VoiceManager({devices,request,refresh,local=false,demo=false,onSaved}:{
  local?:boolean
  demo?:boolean
  onSaved?:()=>void
  devices:Device[]
  request:<T>(path:string,body?:object)=>Promise<T>
  refresh:()=>Promise<unknown>
}) {
  const [grant,setGrant]=useState<Grant|null>(null)
  const [saving,setSaving]=useState(false)
  const [notice,setNotice]=useState('')
  useEffect(()=>{
    let active=true
    void request<Grant>('/api/manager').then(next=>{
      if(active) setGrant(next)
    }).catch(()=>{if(active) setGrant(null)})
    return ()=>{active=false}
  },[devices,request])
  const eligible=devices.filter(device=>!device.automatic && device.status==='claimed' && device.grant==='followup')
  if(!grant || !eligible.length) return null
  return <><Options key={grant.version??'off'} grant={grant} eligible={eligible} local={local} demo={demo}
    notice={notice} saving={saving}
    save={async bindings=>{
      setSaving(true)
      setNotice('')
      let saved=false
      try {
        await request('/api/manager',{version:grant.version,bindings})
        saved=!!bindings.length
        setNotice(saved?(local?'':'Saved. Reconnect your headset call to use the manager.'):'Voice manager disabled.')
      } catch { setNotice('Could not save. Review the current settings and try again.') }
      finally { await refresh();setSaving(false);if(saved)onSaved?.() }
    }} />
    {!!grant.launchers?.length && grant.bindings.length>0 && <section className="pairing-review manager" aria-labelledby="launcher-title">
      <h3 id="launcher-title">Future agents</h3>
      <p className="pairing-copy">Let your saved manager instruct new agents from a trusted project launcher.
        They can read the project and cannot edit files. Changing the saved manager settings disconnects these agents.</p>
      {grant.launchers.map(scope=><LauncherConsent key={[grant.version,scope.revision,scope.version].join('/')}
        scope={scope} saving={saving} change={async shareAnswers=>{
          setSaving(true)
          setNotice('')
          try {
            await request('/api/manager/launchers',{managerVersion:grant.version,revision:scope.revision,
              version:scope.version,allow:!scope.active,shareAnswers})
            setNotice(scope.active?'Launcher access revoked.':'Launcher approved.')
          } catch { setNotice('Could not change launcher access. Review the current settings and try again.') }
          finally { await refresh();setSaving(false) }
        }} />)}
    </section>}
  </>
}

function LauncherConsent({scope,saving,change}:{
  scope:Launcher;saving:boolean;change:(shareAnswers:boolean)=>Promise<void>
}) {
  const [share,setShare]=useState(false)
  return <fieldset disabled={saving}>
    <legend>{scope.project} · {scope.provider}</legend>
    {scope.active
      ? <p className="pairing-copy">Connected agents share {scope.shareAnswers?'answers and status':'status only'}.
          Revoking disconnects them and prevents new connections.</p>
      : <label><input type="checkbox" checked={share} onChange={e=>setShare(e.target.checked)} />
          <span>Share answers with Fleet and my manager</span></label>}
    <div className="pairing-actions">
      <button type="button" className={scope.active?'secondary-button':'button'} onClick={()=>change(!scope.active && share)}>
        {scope.active?'Revoke launcher':'Allow future agents'}
      </button>
    </div>
  </fieldset>
}

function Options({grant,eligible,saving,save,notice,local,demo}:{
  demo:boolean
  local:boolean
  grant:Grant;eligible:Device[]
  saving:boolean;save:(bindings:Snapshot[])=>void;notice:string
}) {
  const [draft,setDraft]=useState<Snapshot[]|null>(null)
  const label=(device:Device)=><span>{managerName(device,eligible)} <small>{demo?'Simulated':providerName(device.provider)}</small></span>
  const selection=draft??grant.bindings
  const primary=selection[0]
  const saved=eligible.find(device=>grant.bindings[0] && same(device,grant.bindings[0]))
  const valid=selection.every(item=>eligible.some(device=>same(device,item)))
  const details=local?eligible.filter(d=>managerName(d,eligible)!==d.displayName):eligible
  return <section className="pairing-review manager" aria-labelledby={local?'settings-title':'voice-manager-title'}>
    {local?<p className="pairing-copy">{demo?'This demo repeats your request. No coding agent or repository is connected.':'Choose who receives your messages. Agents can take real actions with their existing permissions.'}</p>:<>
      <h3 id="voice-manager-title">Voice manager · {saved?managerName(saved,eligible):'Off'}</h3>
      <p className="pairing-copy">After your wake phrase, this agent receives requests outside Fleet’s built-in commands. Choose which other sessions it can instruct.</p>
    </>}
    {!!details.length&&<details><summary>Session details</summary>
      <p>Check these references before choosing between chats with the same name.</p>
      {details.map(d=><p key={d.id}>{managerName(d,eligible)} · {providerName(d.provider)}<br/>
        <code>Session {d.sessionId}<br/>Generation {d.generation}<br/>Device {d.deviceId}</code></p>)}
    </details>}
    <fieldset disabled={saving}>
      <legend>Primary agent</legend>
      {eligible.map(device=><label key={device.id}>
        <input type="radio" name="primary-agent" checked={!!primary && same(device,primary)}
          onChange={()=>setDraft([snapshot(device)])} />
        {label(device)}
      </label>)}
    </fieldset>
    {primary && eligible.some(device=>device.sessionId!==primary.sessionId) && <fieldset disabled={saving}>
      <legend>Allow delegation to</legend>
      {local&&<p className="pairing-copy">Only checked chats can receive instructions from your manager.</p>}
      {eligible.filter(device=>device.sessionId!==primary.sessionId).map(device=><label key={device.id}>
        <input type="checkbox" checked={selection.some(item=>same(device,item))}
          onChange={event=>setDraft(event.target.checked?[...selection,snapshot(device)]:selection.filter(item=>!same(item,device)))} />
        {label(device)}
      </label>)}
    </fieldset>}
    <div className="pairing-actions">
      <button type="button" className="button" disabled={saving || !draft || !valid || !primary || selection.length>21}
        onClick={()=>save(selection)}>Save voice manager</button>
      {saved && <button type="button" className="secondary-button" disabled={saving} onClick={()=>save([])}>Disable manager</button>}
    </div>
    {notice && <p role="status" className="pairing-copy">{notice}</p>}
  </section>
}
