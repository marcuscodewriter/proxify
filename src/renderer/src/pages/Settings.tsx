import { CreditCard, Download, LogIn, LogOut, RefreshCw, RotateCw } from 'lucide-react'
import type { ReactNode } from 'react'
import type { UpdateStatus } from '../../../shared/types'
import { api } from '../api'
import { useSignOut } from '../components/Account'
import { Badge, Button, Callout, Card, Toggle } from '../components/ui'
import { useApp } from '../state'
import { formatDate } from '../util'
import { planLabel, statusBadge } from './Plans'

function updateText(u: UpdateStatus | null, version: string): string {
  if (!u) return `Version ${version}`
  switch (u.phase) {
    case 'checking':
      return 'Checking for updates…'
    case 'available':
      return `Version ${u.version} is available.`
    case 'downloading':
      return `Downloading version ${u.version ?? ''}… ${u.percent}%`
    case 'ready':
      return `Version ${u.version} is downloaded and ready to install.`
    case 'latest':
      return `You're on the latest version (${version}).`
    case 'error':
      return u.error ?? "Couldn't check for updates."
    default:
      return `Version ${version}`
  }
}

export function Settings(): ReactNode {
  const { settings, setSettings, run, account, signedIn, openSignIn, update, setUpdate } = useApp()
  const signOut = useSignOut()
  if (!settings) return null

  const pref = async (patch: { minimizeToTray?: boolean; launchAtLogin?: boolean; autoUpdate?: boolean }): Promise<void> => {
    const s = await run(() => api.updateSettings(patch))
    if (s) setSettings(s)
  }

  return (
    <div className="stack-lg narrow-page">
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p className="muted">{signedIn ? 'Your account and app preferences.' : 'App preferences. These work without an account.'}</p>
        </div>
      </div>

      <Card title="Account">
        {!signedIn ? (
          <div className="stack">
            <div>
              <b>You're not signed in</b>
              <div className="muted small">Sign in to use proxies, see your plan and traffic, and sync your saved proxies across devices.</div>
            </div>
            <div className="row gap-sm">
              <Button variant="primary" icon={<LogIn size={16} />} onClick={() => openSignIn()}>
                Sign in
              </Button>
              <Button onClick={() => openSignIn({ mode: 'signup' })}>Create account</Button>
            </div>
          </div>
        ) : (
          <div className="stack">
            <div className="row between">
              <div className="min0">
                <b>{account?.user.name || settings.email}</b>
                <div className="muted small">{settings.email}</div>
                {account && <div className="muted small">Member since {formatDate(account.user.createdAt)}</div>}
              </div>
              <div className="row gap-xs">
                {account && statusBadge(account)}
                {planLabel(account) && <Badge tone="purple">{planLabel(account)}</Badge>}
              </div>
            </div>
            {!settings.sessionEncrypted && (
              <Callout tone="warn">
                Your system keychain isn't available, so your sign-in is saved without encryption. On Linux, installing a keyring (GNOME Keyring or KWallet) fixes this.
              </Callout>
            )}
            <div className="row gap-sm">
              {account && account.subscription.status !== 'none' && (
                <Button icon={<CreditCard size={16} />} onClick={() => void run(() => api.openBillingPortal())}>
                  Manage billing
                </Button>
              )}
              <Button variant="danger" icon={<LogOut size={16} />} onClick={() => void signOut()}>
                Sign out
              </Button>
            </div>
          </div>
        )}
      </Card>

      <Card title="Behaviour">
        <div className="stack">
          <div className="setting-row">
            <div>
              <b>Keep running in the tray when the window is closed</b>
              <div className="muted small">Proxies stay on while the window is hidden. Quit from the tray icon.</div>
            </div>
            <Toggle checked={settings.minimizeToTray} onChange={(v) => void pref({ minimizeToTray: v })} label="Minimize to tray" />
          </div>
          <div className="setting-row">
            <div>
              <b>Start when I sign in</b>
              <div className="muted small">Opens hidden in the tray and resumes your system-wide and endpoint proxies.</div>
            </div>
            <Toggle checked={settings.launchAtLogin} onChange={(v) => void pref({ launchAtLogin: v })} label="Launch at login" />
          </div>
        </div>
      </Card>

      <Card title="Updates">
        {update && !update.supported ? (
          <div className="stack-xs">
            <b>Version {settings.version}</b>
            <div className="muted small">{update.unsupportedReason}</div>
          </div>
        ) : (
          <div className="stack">
            <div className="setting-row">
              <div className="min0">
                <b>Version {settings.version}</b>
                <div className={`small ${update?.phase === 'error' ? 'field-error' : 'muted'}`}>{updateText(update, settings.version)}</div>
                {update?.phase === 'downloading' && (
                  <div className="meter thin update-progress">
                    <div style={{ width: `${update.percent}%` }} />
                  </div>
                )}
              </div>
              {update?.phase === 'ready' ? (
                <Button variant="primary" icon={<RotateCw size={16} />} onClick={() => void run(() => api.installUpdate())}>
                  Restart and update
                </Button>
              ) : update?.phase === 'available' ? (
                <Button variant="primary" icon={<Download size={16} />} onClick={() => void run(() => api.downloadUpdate())}>
                  Download update
                </Button>
              ) : (
                <Button
                  icon={<RefreshCw size={16} />}
                  loading={update?.phase === 'checking'}
                  disabled={update?.phase === 'downloading'}
                  onClick={async () => {
                    const s = await run(() => api.checkForUpdates())
                    if (s) setUpdate(s)
                  }}
                >
                  Check for updates
                </Button>
              )}
            </div>
            <div className="setting-row">
              <div>
                <b>Download updates automatically</b>
                <div className="muted small">Updates download in the background and install the next time Proxify restarts.</div>
              </div>
              <Toggle checked={settings.autoUpdate} onChange={(v) => void pref({ autoUpdate: v })} label="Automatic updates" />
            </div>
          </div>
        )}
      </Card>

      <Card title="How applications are proxied">
        <ul className="help-list">
          <li>
            <b>Browsers</b> open in a separate, isolated profile that sends all traffic through the proxy, including WebRTC. Your normal browser profile is untouched.
          </li>
          <li>
            <b>System-wide</b> changes your operating system's proxy settings, which most apps follow. Your original settings are restored when you switch it off or quit.
          </li>
          <li>
            <b>Custom apps</b> are launched with standard proxy environment variables and optional command-line flags.
          </li>
          <li>
            <b>Local proxy addresses</b> give you a password-free <code>127.0.0.1</code> address (HTTP and SOCKS5) for any app with its own proxy settings.
          </li>
        </ul>
        <p className="muted small">Data folder: {settings.dataDir}</p>
      </Card>
    </div>
  )
}
