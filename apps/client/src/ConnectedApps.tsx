import { useEffect, useRef, useState } from 'react'

type Plugin = {
  name: string
  actions: { name: string; targets: string[] }[]
  binding: string
  linked: boolean
}

const isAlias = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 32 && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value)

function isPlugin(value: unknown): value is Plugin {
  if (!value || typeof value !== 'object') return false
  const plugin = value as Partial<Plugin>
  return isAlias(plugin.name) && typeof plugin.binding === 'string' && Boolean(plugin.binding) &&
    typeof plugin.linked === 'boolean' && Array.isArray(plugin.actions) && plugin.actions.every(action =>
      action && isAlias(action.name) && Array.isArray(action.targets) && action.targets.every(isAlias))
}

async function listPlugins(signal?: AbortSignal): Promise<Plugin[]> {
  const response = await fetch('/api/plugins', { credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal })
  if ([401, 403, 404].includes(response.status)) return []
  if (!response.ok) throw new Error('Could not load connected apps')
  const body: { plugins?: unknown } = await response.json()
  if (!Array.isArray(body?.plugins) || !body.plugins.every(isPlugin) ||
    new Set(body.plugins.map(plugin => plugin.name)).size !== body.plugins.length) throw new Error('Invalid connected apps response')
  return body.plugins
}

export function ConnectedApps() {
  const [plugins, setPlugins] = useState<Plugin[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [needsRefresh, setNeedsRefresh] = useState(false)
  const pending = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    void listPlugins(controller.signal).then(items => {
      if (!controller.signal.aborted) setPlugins(items)
    }).catch(() => { /* The feature is optional. */ })
    return () => controller.abort()
  }, [])

  async function changeLink(plugin: Plugin) {
    if (pending.current || needsRefresh) return
    pending.current = true
    setBusy(plugin.name)
    setNotice('')
    const operation = plugin.linked ? 'unlink' : 'link'
    try {
      const response = await fetch(`/api/plugins/${encodeURIComponent(plugin.name)}/${operation}`, {
        method: 'POST',
        credentials: 'same-origin',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ binding: plugin.binding }),
      })
      if ([401, 403, 404].includes(response.status)) {
        setPlugins([])
        return
      }
      if (!response.ok) throw new Error()
      const result: { linked?: unknown } = await response.json()
      if (typeof result?.linked !== 'boolean' || result.linked !== !plugin.linked) throw new Error()
      const { linked } = result
      setPlugins(items => items.map(item => item.name === plugin.name ? { ...item, linked } : item))
      setNotice(linked ? 'App connected.' : 'App disconnected.')
    } catch {
      setNeedsRefresh(true)
      setNotice('Connection change could not be confirmed. Refresh before trying again.')
    } finally {
      pending.current = false
      setBusy(null)
    }
  }

  async function refresh() {
    if (pending.current) return
    pending.current = true
    setBusy('')
    try {
      setPlugins(await listPlugins())
      setNeedsRefresh(false)
      setNotice('')
    } catch {
      setNotice('Could not refresh connected apps. Try again.')
    } finally {
      pending.current = false
      setBusy(null)
    }
  }

  if (!plugins.length) return null

  return <section className="connected-apps" aria-labelledby="connected-apps-heading">
    <h2 id="connected-apps-heading">Connected apps</h2>
    <ul className="agent-list">
      {plugins.map(plugin => <li className="connected-app" key={plugin.name}>
        <div>
          <div className="connected-app-name"><strong>{plugin.name}</strong>
            <span className={plugin.linked ? 'status status-completed' : 'status'}>{plugin.linked ? 'Connected' : 'Disconnected'}</span>
          </div>
          <ul className="connected-app-actions" aria-label={`Approved actions for ${plugin.name}`}>
            {plugin.actions.map(action => <li key={action.name}><strong>{action.name}</strong> <span>{action.targets.join(', ')}</span></li>)}
          </ul>
        </div>
        <button type="button" className="secondary-button" disabled={busy !== null || needsRefresh}
          aria-label={`${plugin.linked ? 'Disconnect' : 'Connect'} ${plugin.name}`}
          onClick={() => void changeLink(plugin)}>
          {busy === plugin.name ? 'Updating…' : plugin.linked ? 'Disconnect' : 'Connect'}
        </button>
      </li>)}
    </ul>
    {notice && <p className="connected-app-feedback" role="status">{notice}</p>}
    {needsRefresh && <button type="button" className="text-button" disabled={busy !== null} onClick={() => void refresh()}>Refresh connections</button>}
  </section>
}
