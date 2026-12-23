import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import { useAccount } from './account'
import { FleetHeader } from './FleetHeader'
import { Pairing } from './Pairing'
import { DeviceSetup } from './DeviceSetup'
import { LocalConnect } from './LocalConnect'
import { CopilotSetup } from './CopilotSetup'
import '@fleet/theme/theme.css'
import './pairing.css'
import './account.css'

function LoginPortal() {
  const account = useAccount()
  const [hosted, setHosted] = useState<boolean | null>(null)
  const [copilot, setCopilot] = useState(false)
  useEffect(() => { const controller = new AbortController(); fetch('/api/capabilities', {credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal}).then(r=>r.ok?r.json():null).then(data=>{setHosted(data?.hosted?.enabled===true);setCopilot(data?.hosted?.enabled===true && data?.hosted?.copilot===true)}).catch(()=>{if(!controller.signal.aborted)setHosted(false)}); return ()=>controller.abort() },[])
  return <>
    <FleetHeader />
    <main className="account-page">
      <section className="account-panel" aria-labelledby="account-heading">
        <h1 id="account-heading">Fleet account</h1>
        {account.state === 'authenticated' ? <>
          <p className="account-summary">{account.email ? <>Signed in as <strong>{account.email}</strong></> : 'Signed in'}</p>
          <div className="account-actions">
            {hosted === false && <a className="button account-continue" href="/">Continue to Fleet</a>}
            <a className="secondary-button account-link" href="/cdn-cgi/access/logout">Sign out</a>
          </div>
        </> : <p className="account-summary" role="status">
          {account.state === 'loading' ? 'Checking your session…' : 'No verified owner session is available.'}
        </p>}
      </section>
      {account.state === 'authenticated' && <><DeviceSetup /><LocalConnect />{copilot && <CopilotSetup />}{hosted === false && <Pairing />}</>}
    </main>
  </>
}

createRoot(document.getElementById('root')!).render(<LoginPortal />)
