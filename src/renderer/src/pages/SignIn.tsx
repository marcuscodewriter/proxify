import { ArrowLeft, Lock, Mail, User, X } from 'lucide-react'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { AuthProviderInfo, ServerMeta } from '../../../shared/types'
import { api } from '../api'
import { BrandIcon } from '../components/BrandIcons'
import { Logo } from '../components/Logo'
import { Button, Callout, CodeInput, Field, Spinner, useCooldown } from '../components/ui'
import { useApp } from '../state'
import { errMsg } from '../util'

type Mode = 'signin' | 'signup' | 'forgot' | 'reset'

const HEADINGS: Record<Mode, { title: string; lead: string }> = {
  signin: {
    title: 'Welcome back',
    lead: 'Sign in to manage your proxies and applications.'
  },
  signup: {
    title: 'Create your account',
    lead: 'Pick a plan after signing up, then route any app through a private proxy in one click.'
  },
  forgot: {
    title: 'Reset your password',
    lead: "Enter your account's email and we'll send you a 6-digit code."
  },
  reset: {
    title: 'Choose a new password',
    lead: 'Enter the code from the email and your new password.'
  }
}

/** "Terms of Service" and "Privacy Policy" as links when the server told us where they are. */
export function TermsLinks({ meta }: { meta: ServerMeta | null }): ReactNode {
  const link = (label: string, url: string | undefined): ReactNode =>
    url ? (
      <button type="button" className="link-btn inline" onClick={() => void api.openExternal(url)}>
        {label}
      </button>
    ) : (
      label
    )
  return (
    <>
      {link('Terms of Service', meta?.termsUrl)} and {link('Privacy Policy', meta?.privacyUrl)}
    </>
  )
}

function Dialog({ onClose, children }: { onClose: () => void; children: ReactNode }): ReactNode {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="auth-card in-dialog" role="dialog" aria-modal="true">
        <button className="icon-btn auth-close" onClick={onClose} aria-label="Close">
          <X size={18} />
        </button>
        {children}
      </div>
    </div>
  )
}

/** Sign-in / sign-up dialog, opened from the header or from any action that needs an account. */
export function SignIn(): ReactNode {
  const { setState, toast, auth, closeSignIn } = useApp()
  const [mode, setMode] = useState<Mode>(auth?.mode ?? 'signin')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const cooldown = useCooldown(60)
  const [providers, setProviders] = useState<AuthProviderInfo[]>([])
  const [waiting, setWaiting] = useState<AuthProviderInfo | null>(null)
  const [socialError, setSocialError] = useState<string | null>(null)
  const [meta, setMeta] = useState<ServerMeta | null>(null)
  const [agreed, setAgreed] = useState(false)
  const signup = mode === 'signup'

  useEffect(() => {
    void api
      .authProviders()
      .then(setProviders)
      .catch(() => undefined)
    void api
      .meta()
      .then(setMeta)
      .catch(() => undefined)
  }, [])

  const continueWith = async (p: AuthProviderInfo): Promise<void> => {
    setWaiting(p)
    setSocialError(null)
    try {
      setState(await api.oauthSignIn(p.id))
    } catch (e) {
      const msg = errMsg(e)
      if (!/canceled/i.test(msg)) setSocialError(msg)
    } finally {
      setWaiting(null)
    }
  }

  const close = useCallback(() => {
    void api.cancelOAuth()
    closeSignIn()
  }, [closeSignIn])

  if (waiting) {
    return (
      <Dialog onClose={close}>
        <Logo big />
        <div className="stack-xs">
          <div className="auth-icon brand">
            <BrandIcon id={waiting.id} size={26} />
          </div>
          <h1>Continue in your browser</h1>
          <p className="muted center">We opened {waiting.name} sign-in in your browser. Finish there and you'll be brought back here automatically.</p>
        </div>
        <div className="row center">
          <Spinner size={22} />
        </div>
        <Button variant="ghost" className="wide" onClick={() => void api.cancelOAuth()}>
          Cancel
        </Button>
      </Dialog>
    )
  }

  const go = (m: Mode): void => {
    setMode(m)
    setError(null)
    setPassword('')
    setCode('')
  }

  const attempt = async (fn: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setBusy(false)
    }
  }

  const sendResetCode = (): Promise<void> =>
    attempt(async () => {
      await api.forgotPassword(email.trim())
      cooldown.start()
      go('reset')
    })

  const submit = (): Promise<void> => {
    if (mode === 'forgot') return sendResetCode()
    if (mode === 'reset')
      return attempt(async () => {
        setState(await api.resetPassword(email.trim(), code, password))
        toast('success', 'Password changed. Other devices have been signed out.')
      })
    return attempt(async () => setState(signup ? await api.signUp(name.trim(), email.trim(), password, agreed) : await api.signIn(email.trim(), password)))
  }

  const canSubmit =
    mode === 'forgot' ? !!email.trim() : mode === 'reset' ? code.length === 6 && password.length >= 8 : !!email.trim() && password.length >= (signup ? 8 : 1) && (!signup || agreed)
  const submitLabel = {
    signin: 'Sign in',
    signup: 'Create account',
    forgot: 'Send reset code',
    reset: 'Set new password and sign in'
  }[mode]

  return (
    <Dialog onClose={close}>
      <Logo big />
      <div className="stack-xs">
        <h1>{HEADINGS[mode].title}</h1>
        <p className="muted center">{(mode === 'signin' || signup) && auth?.reason ? auth.reason : HEADINGS[mode].lead}</p>
      </div>
      {mode === 'reset' && (
        <Callout>
          If <b>{email.trim()}</b> has a Proxify account, a code is on its way. It expires in 15 minutes. Check your spam folder if it doesn't arrive.
        </Callout>
      )}
      {(mode === 'signin' || signup) && providers.length > 0 && (
        <>
          <div className="social-grid">
            {providers.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`social-btn ${providers.length === 1 ? 'wide' : ''}`}
                aria-label={`Continue with ${p.name}`}
                onClick={() => void continueWith(p)}
              >
                <BrandIcon id={p.id} />
                <span>{providers.length === 1 ? `Continue with ${p.name}` : p.name}</span>
              </button>
            ))}
          </div>
          {socialError && <div className="field-error center">{socialError}</div>}
          <p className="terms-note">
            By continuing with {providers.map((p) => p.name).join(' or ')}, you agree to the <TermsLinks meta={meta} />.
          </p>
          <div className="auth-divider">
            <span>or {signup ? 'sign up' : 'sign in'} with email</span>
          </div>
        </>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (canSubmit) void submit()
        }}
      >
        {signup && (
          <Field label="Name">
            <div className="input-icon">
              <User size={16} />
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" autoComplete="name" />
            </div>
          </Field>
        )}
        {mode !== 'reset' && (
          <Field label="Email" error={mode === 'forgot' ? error : undefined}>
            <div className="input-icon">
              <Mail size={16} />
              <input className="input" type="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" />
            </div>
          </Field>
        )}
        {mode === 'reset' && (
          <Field label="Code">
            <CodeInput value={code} onChange={setCode} autoFocus />
          </Field>
        )}
        {mode !== 'forgot' && (
          <Field label={mode === 'reset' ? 'New password' : 'Password'} error={error} hint={signup || mode === 'reset' ? 'At least 8 characters.' : undefined}>
            <div className="input-icon">
              <Lock size={16} />
              <input
                className="input"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
              />
            </div>
          </Field>
        )}
        {mode === 'signin' && (
          <button type="button" className="link-btn small forgot-link" onClick={() => go('forgot')}>
            Forgot password?
          </button>
        )}
        {signup && (
          <label className="terms-check">
            <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
            <span>
              I agree to the <TermsLinks meta={meta} />.
            </span>
          </label>
        )}
        <Button variant="primary" size="lg" className="wide" type="submit" loading={busy} disabled={!canSubmit}>
          {submitLabel}
        </Button>
      </form>
      {mode === 'reset' && (
        <div className="auth-switch small">
          Didn't get it?{' '}
          <button type="button" className="link-btn" disabled={cooldown.left > 0 || busy} onClick={() => void sendResetCode()}>
            {cooldown.left > 0 ? `Resend code in ${cooldown.left}s` : 'Resend code'}
          </button>
        </div>
      )}
      <div className="auth-switch small">
        {mode === 'forgot' || mode === 'reset' ? (
          <button type="button" className="link-btn back-link" onClick={() => go('signin')}>
            <ArrowLeft size={14} /> Back to sign in
          </button>
        ) : (
          <>
            {signup ? 'Already have an account?' : 'New to Proxify?'}{' '}
            <button type="button" className="link-btn" onClick={() => go(signup ? 'signin' : 'signup')}>
              {signup ? 'Sign in' : 'Create an account'}
            </button>
          </>
        )}
      </div>
    </Dialog>
  )
}
