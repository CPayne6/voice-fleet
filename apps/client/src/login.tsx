import { createRoot } from 'react-dom/client'
import { useAccount } from './account'
import './index.css'

function LoginPortal() {
  const account = useAccount()
  return <>
    <header className="topbar">
      <div className="header-inner">
        <span className="brand"><span className="brand-mark" aria-hidden="true"><i/><i/><i/></span>Voice Fleet</span>
      </div>
    </header>
    <main className="account-page">
      <section className="account-panel" aria-labelledby="account-heading">
        <h1 id="account-heading">Fleet account</h1>
        {account.state === 'authenticated' ? <>
          <p className="account-summary">Signed in as <strong>{account.email}</strong></p>
          <div className="account-actions">
            <a className="button account-continue" href="/">Continue to Fleet</a>
            <a className="secondary-button account-link" href="/cdn-cgi/access/logout">Sign out</a>
          </div>
        </> : <p className="account-summary" role="status">
          {account.state === 'loading' ? 'Checking your session…' : 'No verified owner session is available.'}
        </p>}
      </section>
    </main>
  </>
}

createRoot(document.getElementById('root')!).render(<LoginPortal />)
