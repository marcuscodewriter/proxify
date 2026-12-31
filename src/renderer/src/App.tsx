import { AppWindow, CreditCard, Gauge, Network, Settings as SettingsIcon } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { AccountControl } from './components/Account'
import { Logo } from './components/Logo'
import { Button, Callout, Spinner, Toasts } from './components/ui'
import { api } from './api'
import { AcceptTerms } from './pages/AcceptTerms'
import { Applications } from './pages/Applications'
import { Dashboard } from './pages/Dashboard'
import { onPayg, planLabel, Plans } from './pages/Plans'
import { Proxies } from './pages/Proxies'
import { Settings } from './pages/Settings'
import { SignIn } from './pages/SignIn'
import { VerifyEmail } from './pages/VerifyEmail'
import { useApp } from './state'
import { formatBytes } from './util'

export type Page = 'dashboard' | 'apps' | 'proxies' | 'plans' | 'settings'

const NAV: { id: Page; label: string; icon: ReactNode; section?: string }[] = [
  { id: 'dashboard', label: 'Dashboard', icon: <Gauge size={18} /> },
  { id: 'apps', label: 'Applications', icon: <AppWindow size={18} /> },
  { id: 'proxies', label: 'My Proxies', icon: <Network size={18} /> },
  { id: 'plans', label: 'Plans & Billing', icon: <CreditCard size={18} />, section: 'Account' },
  { id: 'settings', label: 'Settings', icon: <SettingsIcon size={18} /> }
]

export function App(): ReactNode {
  const { ready, signedIn, apps, runtime, account, accountChecked, auth, intent, takeIntent, update, run } = useApp()
  const [page, setPage] = useState<Page>('dashboard')
  const verified = !!account?.user.emailVerified

  // After signing in from an action (e.g. "Choose Pro"), go where the user was headed. Checkout itself is
  // picked up by the Plans page.
  useEffect(() => {
    if (!signedIn || !verified || !intent) return
    setPage(intent.page)
    if (!intent.checkout) takeIntent()
  }, [signedIn, verified, intent, takeIntent])

  if (!ready || (signedIn && !accountChecked)) {
    return (
      <div className="center-screen">
        <div className="window-drag" />
        <Spinner size={28} />
      </div>
    )
  }

  if (account && !account.user.emailVerified) {
    return (
      <>
        <div className="window-drag" />
        <VerifyEmail />
        <Toasts />
      </>
    )
  }

  const activeCount = apps.filter((a) => runtime[a.id]?.active).length
  const t = account?.traffic
  const pct = t?.limit ? Math.min(100, (t.used / t.limit) * 100) : 0

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <Logo />
          <div className="brand-wordmark">Proxify</div>
        </div>
        <nav>
          {NAV.map((n) => (
            <div key={n.id}>
              {n.section && <div className="nav-section">{n.section}</div>}
              <button className={`nav-item ${page === n.id ? 'active' : ''}`} onClick={() => setPage(n.id)}>
                {n.icon}
                <span>{n.label}</span>
                {n.id === 'apps' && activeCount > 0 && <span className="nav-count">{activeCount}</span>}
              </button>
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <button className="balance-chip clickable-chip" onClick={() => setPage('plans')}>
            {signedIn ? (
              <>
                <div className="muted small">{account && onPayg(account) ? 'Pay as you go' : planLabel(account) ? `${planLabel(account)} plan` : 'Traffic left'}</div>
                <div className="balance-value">{t ? formatBytes(t.remaining, 2) : account ? 'No plan' : '—'}</div>
                {t && (
                  <div className={`meter thin ${pct > 90 ? 'warn' : ''}`}>
                    <div style={{ width: `${pct}%` }} />
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="muted small">Not signed in</div>
                <div className="balance-value">See plans</div>
              </>
            )}
          </button>
        </div>
      </aside>
      <main className="content">
        <header className="topbar">
          <div className={`protect-state ${activeCount ? 'on' : ''}`}>
            <span className="pulse" />
            {!signedIn
              ? 'Browsing without an account'
              : activeCount
                ? `${activeCount} application${activeCount > 1 ? 's' : ''} protected`
                : 'No applications are using a proxy'}
          </div>
          <AccountControl go={setPage} />
        </header>
        <div className="page">
          {update?.phase === 'ready' && (
            <div className="page-banner">
              <Callout>
                <div className="row between">
                  <span>
                    <b>Proxify {update.version} is ready to install.</b> Restarting closes proxied browsers; system-wide and local proxy addresses resume
                    automatically.
                  </span>
                  <Button size="sm" variant="primary" onClick={() => void run(() => api.installUpdate())}>
                    Restart now
                  </Button>
                </div>
              </Callout>
            </div>
          )}
          {account && !account.canConnect && account.termsAccepted && page !== 'plans' && (
            <div className="page-banner">
              <Callout tone="warn">
                <div className="row between">
                  <span>{account.reason}</span>
                  <Button size="sm" variant="primary" onClick={() => setPage('plans')}>
                    {account.subscription.status === 'none' ? 'See plans' : 'Fix it'}
                  </Button>
                </div>
              </Callout>
            </div>
          )}
          {page === 'dashboard' && <Dashboard go={setPage} />}
          {page === 'apps' && <Applications go={setPage} />}
          {page === 'proxies' && <Proxies />}
          {page === 'plans' && <Plans />}
          {page === 'settings' && <Settings />}
        </div>
      </main>
      {auth && !signedIn && <SignIn />}
      {signedIn && account && !account.termsAccepted && <AcceptTerms />}
      <Toasts />
    </div>
  )
}
