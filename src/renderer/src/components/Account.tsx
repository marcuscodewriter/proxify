import { ChevronDown, CreditCard, LogIn, LogOut, Settings as SettingsIcon } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Page } from '../App'
import { api } from '../api'
import { planLabel, statusBadge } from '../pages/Plans'
import { useApp } from '../state'
import { Button, useConfirm } from './ui'

function initials(name: string, email: string): string {
  const src = name.trim() || email
  const parts = src.split(/[\s@._-]+/).filter(Boolean)
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase() || '?'
}

/** Signs out, asking first only when it would switch proxies off. */
export function useSignOut(): () => Promise<void> {
  const { apps, runtime, run, setState } = useApp()
  const confirm = useConfirm()
  return async () => {
    const active = apps.filter((a) => runtime[a.id]?.active).length
    if (active) {
      const ok = await confirm({
        title: 'Sign out of Proxify?',
        message: `${active} proxied application${active > 1 ? 's' : ''} will be switched off. Your saved proxies stay in your account and come back when you sign in again.`,
        confirmLabel: 'Sign out',
        danger: true
      })
      if (!ok) return
    }
    const s = await run(() => api.signOut(), 'Signed out')
    if (s) setState(s)
  }
}

/** Header control: sign-in buttons when signed out, an account menu when signed in. */
export function AccountControl({ go }: { go: (p: Page) => void }): ReactNode {
  const { signedIn, settings, account, openSignIn } = useApp()
  const signOut = useSignOut()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  if (!signedIn) {
    return (
      <div className="row gap-xs">
        <Button size="sm" variant="ghost" onClick={() => openSignIn({ mode: 'signup' })}>
          Create account
        </Button>
        <Button size="sm" variant="primary" icon={<LogIn size={15} />} onClick={() => openSignIn()}>
          Sign in
        </Button>
      </div>
    )
  }

  const email = settings?.email ?? ''
  const name = account?.user.name ?? ''
  const pick = (fn: () => void): void => {
    setOpen(false)
    fn()
  }

  return (
    <div className="account-wrap" ref={ref}>
      <button className={`account-chip ${open ? 'open' : ''}`} onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open}>
        <span className="avatar">{initials(name, email)}</span>
        <span className="small ellipsis">{email}</span>
        <ChevronDown size={14} className="muted" />
      </button>
      {open && (
        <div className="account-menu" role="menu">
          <div className="account-menu-head">
            <span className="avatar lg">{initials(name, email)}</span>
            <div className="min0">
              {name && <b className="ellipsis">{name}</b>}
              <div className="muted small ellipsis">{email}</div>
              {account && <div className="account-menu-plan">{statusBadge(account)} <span className="small">{planLabel(account) ?? ''}</span></div>}
            </div>
          </div>
          <button role="menuitem" onClick={() => pick(() => go('plans'))}>
            <CreditCard size={16} /> Plans & billing
          </button>
          <button role="menuitem" onClick={() => pick(() => go('settings'))}>
            <SettingsIcon size={16} /> Settings
          </button>
          <div className="account-menu-sep" />
          <button role="menuitem" className="danger" onClick={() => pick(() => void signOut())}>
            <LogOut size={16} /> Sign out
          </button>
        </div>
      )}
    </div>
  )
}
