import { useEffect, useState } from 'react'

type Setup = { deviceOrigin: string; archiveUrl: string; sha256: string }
function setupFrom(data: unknown): Setup | null {
  try {
    const hosted = (data as {hosted?: {enabled?: unknown; deviceOrigin?: unknown; connectArchive?: {url?: unknown; sha256?: unknown}}})?.hosted
    if (hosted?.enabled !== true || typeof hosted.deviceOrigin !== 'string' || typeof hosted.connectArchive?.url !== 'string' || typeof hosted.connectArchive.sha256 !== 'string') return null
    const device = new URL(hosted.deviceOrigin), archive = new URL(hosted.connectArchive.url)
    if (device.protocol !== 'https:' || device.origin !== hosted.deviceOrigin || device.username || device.password || device.pathname !== '/' || device.search || device.hash) return null
    if (archive.protocol !== 'https:' || archive.origin !== location.origin || archive.username || archive.password || archive.search || archive.hash || !/^\/[A-Za-z0-9._/-]+\.tgz$/.test(archive.pathname) || !/^[a-f0-9]{64}$/.test(hosted.connectArchive.sha256)) return null
    return {deviceOrigin:device.origin,archiveUrl:archive.href,sha256:hosted.connectArchive.sha256}
  } catch { return null }
}
export function LocalConnect() {
  const [setup,setSetup] = useState<Setup | null>(null)
  const [provider,setProvider] = useState<'codex'|'claude'>('codex')
  const [alias,setAlias] = useState('agent')
  useEffect(() => { const controller=new AbortController(); fetch('/api/capabilities',{credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal}).then(r=>r.ok?r.json():null).then(data=>setSetup(setupFrom(data))).catch(()=>{}); return ()=>controller.abort() },[])
  if (!setup) return null
  const valid=/^[a-z][a-z0-9-]{0,31}$/.test(alias)
  const command=valid ? `tmp=$(mktemp -d) && curl -fsS -- '${setup.archiveUrl}' -o "$tmp/fleet.tgz" && printf '%s  %s\\n' '${setup.sha256}' "$tmp/fleet.tgz" | sha256sum -c - && npx --yes --package "$tmp/fleet.tgz" fleet-connect connect '${setup.deviceOrigin}' '${location.origin}' ${provider} "$PWD" '${alias}'` : ''
  return <section className="pairing" aria-labelledby="connect-title"><p className="pairing-kicker">LOCAL AGENTS</p><h2 id="connect-title">Connect this computer</h2><p className="pairing-copy">Choose a provider and alias, then run this command in your project directory on Linux or macOS. Review the agent request in your browser before granting access.</p><div className="pairing-form"><label htmlFor="connect-provider">Provider</label><select id="connect-provider" value={provider} onChange={e=>setProvider(e.target.value as 'codex'|'claude')}><option value="codex">Codex</option><option value="claude">Claude Code</option></select><label htmlFor="connect-alias">Spoken alias</label><input id="connect-alias" value={alias} maxLength={32} onChange={e=>setAlias(e.target.value)} aria-describedby="connect-help"/><p id="connect-help" className="pairing-copy">Use lowercase letters, numbers and hyphens, starting with a letter.</p></div>{valid && <><label htmlFor="connect-command">Install and connect</label><textarea id="connect-command" className="connect-command" readOnly value={command} rows={5} onFocus={e=>e.currentTarget.select()}/><p className="pairing-copy">The command checks the operator-provided archive checksum before running it. Windows setup is not yet shown here.</p></>}</section>
}
