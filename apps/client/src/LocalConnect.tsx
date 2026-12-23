import { useEffect, useState } from 'react'

type Setup = { deviceOrigin: string; archiveUrl: string; sha256: string }
type Agent = {provider:'codex'|'claude'; alias:string; workspace:string}
function setupFrom(data: unknown): Setup | null {
  try {
    const hosted = (data as {hosted?: {enabled?: unknown; deviceOrigin?: unknown; connectArchive?: {url?: unknown; sha256?: unknown}}})?.hosted
    if (hosted?.enabled !== true || typeof hosted.deviceOrigin !== 'string' || typeof hosted.connectArchive?.url !== 'string' || typeof hosted.connectArchive.sha256 !== 'string') return null
    const device = new URL(hosted.deviceOrigin), archive = new URL(hosted.connectArchive.url)
    if (device.protocol !== 'https:' || device.origin !== hosted.deviceOrigin || device.username || device.password || device.pathname !== '/' || device.search || device.hash) return null
    if (archive.protocol !== 'https:' || archive.origin !== device.origin || archive.username || archive.password || archive.search || archive.hash || !/^\/[A-Za-z0-9._/-]+\.tgz$/.test(archive.pathname) || !/^[a-f0-9]{64}$/.test(hosted.connectArchive.sha256)) return null
    return {deviceOrigin:device.origin,archiveUrl:archive.href,sha256:hosted.connectArchive.sha256}
  } catch { return null }
}
const sh = (value:string) => `'${value.replace(/'/g, `'"'"'`)}'`
const ps = (value:string) => `'${value.replace(/'/g, "''")}'`
export function LocalConnect() {
  const [setup,setSetup] = useState<Setup | null>(null)
  const [agents,setAgents] = useState<Agent[]>([{provider:'codex',alias:'agent',workspace:'.'}])
  const [answers,setAnswers] = useState(false)
  const [platform,setPlatform] = useState<'posix'|'powershell'>('posix')
  useEffect(() => { const controller=new AbortController(); fetch('/api/capabilities',{credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal}).then(r=>r.ok?r.json():null).then(data=>setSetup(setupFrom(data))).catch(()=>{}); return ()=>controller.abort() },[])
  if (!setup) return null
  const valid=agents.every(a=>/^[a-z][a-z0-9-]{0,31}$/.test(a.alias) && a.workspace.length>0 && a.workspace.length<=512 && !/[\x00-\x1f\x7f]/.test(a.workspace)) && new Set(agents.map(a=>a.alias)).size===agents.length
  const update=(index:number,change:Partial<Agent>)=>setAgents(items=>items.map((item,i)=>i===index?{...item,...change}:item))
  const args=agents.flatMap(a=>[a.provider,a.workspace==='.' ? (platform==='posix'?'"$PWD"':'$PWD.Path') : (platform==='posix'?sh(a.workspace):ps(a.workspace)),platform==='posix'?sh(a.alias):ps(a.alias)]).join(' ')+(answers?' --share-answers':'')
  const command=!valid?'':platform==='posix'
    ? `tmp=$(mktemp -d) && code=$(curl -sS -o "$tmp/fleet.tgz" -w '%{http_code}' -- ${sh(setup.archiveUrl)}) && [ "$code" = 200 ] && printf '%s  %s\\n' ${sh(setup.sha256)} "$tmp/fleet.tgz" | sha256sum -c - && npx --yes --package "$tmp/fleet.tgz" fleet-connect connect ${sh(setup.deviceOrigin)} ${sh(location.origin)} ${args}`
    : `$f = Join-Path ([System.IO.Path]::GetTempPath()) ([System.Guid]::NewGuid().ToString() + '.tgz'); $status = & curl.exe -sS -o $f -w '%{http_code}' -- ${ps(setup.archiveUrl)}; if ($LASTEXITCODE -eq 0 -and $status -eq '200' -and (Get-FileHash -Algorithm SHA256 -LiteralPath $f).Hash.ToLowerInvariant() -eq ${ps(setup.sha256)}) { npx --yes --package $f fleet-connect connect ${ps(setup.deviceOrigin)} ${ps(location.origin)} ${args} } else { Write-Error 'Archive download or checksum failed' }`
  return <section className="pairing" aria-labelledby="connect-title"><p className="pairing-kicker">LOCAL AGENTS</p><h2 id="connect-title">Connect this computer</h2><p className="pairing-copy">Choose the exact sessions to request, then run the command on the computer that holds their workspaces. Review the group and permissions in your browser.</p>
    {agents.map((agent,index)=><fieldset className="pairing-form" key={index}><legend>Agent {index+1}</legend><label htmlFor={`provider-${index}`}>Provider</label><select id={`provider-${index}`} value={agent.provider} onChange={e=>update(index,{provider:e.target.value as Agent['provider']})}><option value="codex">Codex</option><option value="claude">Claude Code</option></select><label htmlFor={`workspace-${index}`}>Workspace path</label><input id={`workspace-${index}`} value={agent.workspace} onChange={e=>update(index,{workspace:e.target.value})}/><label htmlFor={`alias-${index}`}>Spoken alias</label><input id={`alias-${index}`} value={agent.alias} maxLength={32} onChange={e=>update(index,{alias:e.target.value})}/>{agents.length>1&&<button type="button" className="secondary-button" onClick={()=>setAgents(items=>items.filter((_,i)=>i!==index))}>Remove agent {index+1}</button>}</fieldset>)}
    <p className="pairing-copy">Use an absolute workspace path, or a dot for the current directory. Aliases must be distinct lowercase letters, numbers or hyphens, beginning with a letter.</p><div className="pairing-actions"><button type="button" className="secondary-button" disabled={agents.length>=10} onClick={()=>setAgents(items=>[...items,{provider:'codex',alias:'',workspace:'.'}])}>Add agent</button></div><label className="pairing-copy"><input type="checkbox" checked={answers} onChange={e=>setAnswers(e.target.checked)}/> Share bounded provider answers as progress updates (may contain sensitive information)</label><div className="pairing-form"><label htmlFor="connect-platform">Shell</label><select id="connect-platform" value={platform} onChange={e=>setPlatform(e.target.value as typeof platform)}><option value="posix">Linux / macOS with sha256sum</option><option value="powershell">Windows PowerShell</option></select></div>{valid && <><label htmlFor="connect-command">Install and connect</label><textarea id="connect-command" className="connect-command" readOnly value={command} rows={6} onFocus={e=>e.currentTarget.select()}/><p className="pairing-copy">The archive is downloaded without redirects and checked against the operator's checksum. npm may fetch declared dependencies.</p></>}</section>
}
