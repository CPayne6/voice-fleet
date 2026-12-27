import { useEffect, useRef, useState } from 'react'
import { request } from './DeviceSetup'

type Environment = {
  name: string
  driver: 'aoe-environment' | 'http-environment'
  projects: string[]
  canProvision: boolean
  revision: string
  version: string
  grant: null | { projects: string[]; canProvision: true }
}

const alias = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 32 && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value)

function valid(item: Environment) {
  return item && alias(item.name) && ['aoe-environment','http-environment'].includes(item.driver)
    && Array.isArray(item.projects) && item.projects.length && item.projects.every(alias)
    && typeof item.canProvision === 'boolean' && typeof item.revision === 'string' && typeof item.version === 'string'
    && (item.grant === null || (item.canProvision && item.grant.canProvision === true
      && Array.isArray(item.grant.projects) && item.grant.projects.length
      && item.grant.projects.every(project => item.projects.includes(project))))
}

function Manager({ item, refresh }: { item: Environment; refresh: () => void }) {
  const [selected, setSelected] = useState<string[]>([])
  const [project, setProject] = useState(item.grant?.projects[0] ?? '')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const pending = useRef(false)
  const attempts = useRef(new Map<string, string>())
  const target = item.name
  const inputId = 'session-name-' + target

  async function submit(action: 'approve' | 'provision' | 'revoke') {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    setNotice('')
    const base = '/api/environments/' + encodeURIComponent(target) + '/'
    const binding = { revision: item.revision, version: item.version }
    try {
      if (action === 'provision') {
        const key = project + '/' + name
        const idempotencyKey = attempts.current.get(key) ?? crypto.randomUUID()
        attempts.current.set(key, idempotencyKey)
        const receipt = await request<{accepted: boolean}>(base + action, { ...binding, project, name, idempotencyKey })
        if (receipt.accepted !== true) throw Error()
        const next = item.driver === 'aoe-environment'
          ? 'Open Fleet Connect in the new session to pair it.'
          : 'Using a trusted launcher? Check Paired agents for the new session. Otherwise open Fleet Connect in the new session to pair it.'
        setNotice('Creation requested for ' + name + '. ' + next)
        setName('')
      } else {
        await request(base + action, action === 'approve' ? { ...binding, projects: selected, canProvision: true } : binding)
        refresh()
      }
    } catch {
      setError(action === 'provision' ? 'Creation unconfirmed. Check the manager before requesting another session.'
        : 'Access change unconfirmed. Refresh and check your permissions.')
    } finally {
      setBusy(false)
      pending.current = false
    }
  }

  return <div className="pairing-review manager">
    <h3>{target}</h3>
    <p className="pairing-copy">{item.driver === 'aoe-environment' ? 'Agent of Empires' : 'HTTP manager'} · {item.grant ? 'Creation allowed' : 'Disconnected'}</p>
    {!item.canProvision ? <p className="pairing-copy">Creation disabled by the operator.</p> : item.grant ? <>
      <form className="pairing-form" onSubmit={event => {event.preventDefault(); if (alias(name)) void submit('provision')}}>
        <label htmlFor={'project-' + target}>Project</label>
        <select id={'project-' + target} disabled={busy} value={project} onChange={event => setProject(event.target.value)}>
          {item.grant.projects.map(value => <option key={value}>{value}</option>)}
        </select>
        <label htmlFor={inputId}>Session name</label>
        <input id={inputId} value={name} maxLength={32} disabled={busy} placeholder="e.g. build" autoComplete="off"
          autoCapitalize="none" onChange={event => setName(event.target.value.toLowerCase())} />
        {name && !alias(name) && <p className="pairing-copy">Start with a letter. Use letters, numbers and single hyphens between words.</p>}
        <div className="pairing-actions">
          <button className="button" disabled={busy || !alias(name)}>Create session</button>
          <button type="button" className="secondary-button" disabled={busy} onClick={() => void submit('revoke')}>Revoke access</button>
        </div>
      </form>
    </> : <>
      <fieldset disabled={busy}>
        <legend>Allow creation in these projects</legend>
        {item.projects.map(value => <label key={value}>
          <input type="checkbox" checked={selected.includes(value)} onChange={event => setSelected(
            event.target.checked ? [...selected,value] : selected.filter(project => project !== value))} /> {value}
        </label>)}
      </fieldset>
      <button className="button" disabled={busy || !selected.length} onClick={() => void submit('approve')}>Allow session creation</button>
    </>}
    {notice && <p role="status" className="pairing-notice">{notice}</p>}
    {error && <p role="alert" className="pairing-error">{error}</p>}
  </div>
}

export function EnvironmentSetup({ revision }: {revision: number}) {
  const [items, setItems] = useState<Environment[]>([])
  const [error, setError] = useState(false)
  const [reload, setReload] = useState(0)
  const refresh = () => setReload(value => value + 1)
  useEffect(() => {
    let current = true
    void request<{ environments: Environment[] }>('/api/environments').then(({environments}) => {
      if (!current) return
      if (!Array.isArray(environments) || !environments.every(valid)) throw Error()
      setItems(environments)
      setError(false)
    }).catch(() => { if (current) {setItems([]); setError(true)} })
    return () => { current = false }
  }, [revision, reload])
  if (!items.length && !error) return null
  return <section className="pairing" aria-labelledby="managers-title">
    <h2 id="managers-title">Session managers</h2>
    <p className="pairing-copy">Managers can create empty sessions only. To send instructions, pair each session or approve a trusted project launcher under Future agents.</p>
    {error && <p role="alert" className="pairing-error">Could not refresh managers.</p>}
    {items.map(item => <Manager key={item.name + '/' + item.revision + '/' + item.version} item={item} refresh={refresh} />)}
    <div className="pairing-actions"><button type="button" className="secondary-button" onClick={refresh}>Refresh managers</button></div>
  </section>
}
