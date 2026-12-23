import type { ReactNode } from 'react'

export function FleetHeader({ brandLink = false, children }: { brandLink?: boolean; children?: ReactNode }) {
  const mark = <><span className="brand-mark" aria-hidden="true"><i/><i/><i/></span>Voice Fleet</>
  return <header className="topbar">
    <div className="header-inner">
      {brandLink ? <a className="brand" href="/">{mark}</a> : <span className="brand">{mark}</span>}
      {children}
    </div>
  </header>
}
