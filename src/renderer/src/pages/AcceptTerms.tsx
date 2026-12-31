import { FileText } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import type { ServerMeta } from '../../../shared/types'
import { api } from '../api'
import { useSignOut } from '../components/Account'
import { Logo } from '../components/Logo'
import { Button } from '../components/ui'
import { useApp } from '../state'
import { errMsg } from '../util'
import { TermsLinks } from './SignIn'

/** Shown when the Terms changed since the customer last accepted them; proxies stay off until they accept. */
export function AcceptTerms(): ReactNode {
  const { setAccount, toast } = useApp()
  const signOut = useSignOut()
  const [meta, setMeta] = useState<ServerMeta | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void api
      .meta()
      .then(setMeta)
      .catch(() => undefined)
  }, [])

  const accept = async (): Promise<void> => {
    setBusy(true)
    try {
      setAccount(await api.acceptTerms())
    } catch (e) {
      toast('error', errMsg(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop">
      <div className="auth-card in-dialog" role="dialog" aria-modal="true">
        <Logo big />
        <div className="stack-xs">
          <div className="auth-icon">
            <FileText size={24} />
          </div>
          <h1>We've updated our terms</h1>
          <p className="muted center">
            Please review the <TermsLinks meta={meta} />. Your proxies stay paused until you accept them.
          </p>
        </div>
        <Button variant="primary" size="lg" className="wide" loading={busy} onClick={() => void accept()}>
          I agree
        </Button>
        <div className="auth-switch small">
          <button type="button" className="link-btn" onClick={() => void signOut()}>
            Sign out instead
          </button>
        </div>
      </div>
    </div>
  )
}
