import { MailCheck } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { api } from '../api'
import { Logo } from '../components/Logo'
import { Button, CodeInput, Field, useCooldown } from '../components/ui'
import { useApp } from '../state'
import { errMsg } from '../util'

export function VerifyEmail(): ReactNode {
  const { account, setAccount, setState, toast, run } = useApp()
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const cooldown = useCooldown(60)

  const verify = async (value = code): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      setAccount(await api.verifyEmail(value))
      toast('success', 'Email verified. Welcome to Proxify!')
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setBusy(false)
    }
  }

  const resend = async (): Promise<void> => {
    setError(null)
    try {
      await api.resendVerification()
      cooldown.start()
      toast('info', 'A new code is on its way.')
    } catch (e) {
      setError(errMsg(e))
    }
  }

  return (
    <div className="auth">
      <div className="auth-card">
        <Logo big />
        <div className="stack-xs">
          <div className="auth-icon">
            <MailCheck size={26} />
          </div>
          <h1>Check your email</h1>
          <p className="muted center">
            We sent a 6-digit code to <b>{account?.user.email}</b>. Enter it below to verify your address. The code expires in 60 minutes.
          </p>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (code.length === 6) void verify()
          }}
        >
          <Field label="Verification code" error={error} hint="Can't find it? Check your spam or promotions folder.">
            <CodeInput value={code} onChange={setCode} onComplete={(v) => void verify(v)} autoFocus />
          </Field>
          <Button variant="primary" size="lg" className="wide" type="submit" loading={busy} disabled={code.length !== 6}>
            Verify email
          </Button>
        </form>
        <div className="auth-switch small">
          Didn't get it?{' '}
          <button type="button" className="link-btn" disabled={cooldown.left > 0} onClick={() => void resend()}>
            {cooldown.left > 0 ? `Resend code in ${cooldown.left}s` : 'Resend code'}
          </button>
        </div>
        <div className="auth-switch small">
          Wrong email?{' '}
          <button
            type="button"
            className="link-btn"
            onClick={async () => {
              const s = await run(() => api.signOut())
              if (s) setState(s)
            }}
          >
            Sign out and use a different one
          </button>
        </div>
      </div>
    </div>
  )
}
