import { AlertTriangle, CheckCircle2, Copy, Info, Loader2, X, XCircle } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { api, bridge } from '../api'
import { useApp } from '../state'
import { flag } from '../util'

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'success'

export function Button({
  variant = 'secondary',
  size = 'md',
  loading,
  icon,
  children,
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' | 'lg'; loading?: boolean; icon?: ReactNode }): ReactNode {
  return (
    <button className={`btn btn-${variant} btn-${size} ${className}`} disabled={loading || rest.disabled} {...rest}>
      {loading ? <Loader2 size={16} className="spin" /> : icon}
      {children && <span>{children}</span>}
    </button>
  )
}

export function Toggle({ checked, onChange, disabled, busy, size = 'md', label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; busy?: boolean; size?: 'md' | 'lg'; label?: string }): ReactNode {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`toggle toggle-${size} ${checked ? 'on' : ''} ${busy ? 'busy' : ''}`}
      disabled={disabled || busy}
      onClick={() => onChange(!checked)}
    >
      <span className="knob">{busy && <Loader2 size={12} className="spin" />}</span>
    </button>
  )
}

export function Spinner({ size = 18 }: { size?: number }): ReactNode {
  return <Loader2 size={size} className="spin muted" />
}

export function Card({ children, className = '', title, actions, subtitle }: { children: ReactNode; className?: string; title?: ReactNode; subtitle?: ReactNode; actions?: ReactNode }): ReactNode {
  return (
    <div className={`card ${className}`}>
      {(title || actions) && (
        <div className="card-head">
          <div>
            {title && <h3>{title}</h3>}
            {subtitle && <p className="muted small">{subtitle}</p>}
          </div>
          {actions && <div className="row gap-sm">{actions}</div>}
        </div>
      )}
      {children}
    </div>
  )
}

export function Badge({ children, tone = 'neutral', dot }: { children: ReactNode; tone?: 'neutral' | 'green' | 'red' | 'amber' | 'blue' | 'purple'; dot?: boolean }): ReactNode {
  return (
    <span className={`badge badge-${tone}`}>
      {dot && <span className="dot" />}
      {children}
    </span>
  )
}

/** Windows has no flag emoji glyphs, so it gets a country-code chip instead. */
export function Flag({ code, large }: { code: string; large?: boolean }): ReactNode {
  if (bridge.platform === 'win32' && /^[a-z]{2}$/i.test(code)) {
    return <span className={`flag-code${large ? ' flag-code-lg' : ''}`}>{code.toUpperCase()}</span>
  }
  return <span className={large ? 'flag-lg' : 'flag'}>{flag(code)}</span>
}

export function StatusPill({ active, warning, label }: { active: boolean; warning?: boolean; label?: string }): ReactNode {
  if (active)
    return (
      <span className="status status-active">
        <span className="pulse" />
        {label ?? 'Active'}
      </span>
    )
  if (warning) return <span className="status status-warn">{label ?? 'Running without proxy'}</span>
  return <span className="status status-inactive">{label ?? 'Inactive'}</span>
}

export function Field({ label, hint, children, error }: { label: ReactNode; hint?: ReactNode; error?: string | null; children: ReactNode }): ReactNode {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {error ? <span className="field-error">{error}</span> : hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  )
}

/** Six-digit emailed code. Accepts pasted text like "123 456" and calls `onComplete` once all digits are in. */
export function CodeInput({ value, onChange, onComplete, autoFocus }: { value: string; onChange: (v: string) => void; onComplete?: (v: string) => void; autoFocus?: boolean }): ReactNode {
  return (
    <input
      className="input code-input"
      inputMode="numeric"
      autoComplete="one-time-code"
      autoFocus={autoFocus}
      placeholder="000000"
      value={value}
      onChange={(e) => {
        const v = e.target.value.replace(/\D/g, '').slice(0, 6)
        onChange(v)
        if (v.length === 6 && v !== value) onComplete?.(v)
      }}
    />
  )
}

/** Seconds left before another code can be requested; `start()` begins a new countdown. */
export function useCooldown(seconds: number): { left: number; start: () => void } {
  const [until, setUntil] = useState(0)
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (until <= now) return
    const t = setTimeout(() => setNow(Date.now()), 1000)
    return () => clearTimeout(t)
  }, [until, now])
  return {
    left: Math.max(0, Math.ceil((until - now) / 1000)),
    start: () => {
      const n = Date.now()
      setNow(n)
      setUntil(n + seconds * 1000)
    }
  }
}

export function Segmented<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode; icon?: ReactNode; disabled?: boolean }[] }): ReactNode {
  return (
    <div className="segmented">
      {options.map((o) => (
        <button type="button" key={o.value} disabled={o.disabled} className={o.value === value ? 'selected' : ''} onClick={() => onChange(o.value)}>
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Modal({ title, onClose, children, footer, width = 560 }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; width?: number }): ReactNode {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ width }}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  )
}

export function Empty({ icon, title, children, action }: { icon: ReactNode; title: string; children?: ReactNode; action?: ReactNode }): ReactNode {
  return (
    <div className="empty">
      <div className="empty-icon">{icon}</div>
      <h3>{title}</h3>
      {children && <p className="muted">{children}</p>}
      {action}
    </div>
  )
}

export function ErrorBox({ children, onRetry }: { children: ReactNode; onRetry?: () => void }): ReactNode {
  return (
    <div className="callout callout-error">
      <XCircle size={18} />
      <div className="grow">{children}</div>
      {onRetry && (
        <Button size="sm" onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  )
}

export function Callout({ tone = 'info', children }: { tone?: 'info' | 'warn' | 'success'; children: ReactNode }): ReactNode {
  const Icon = tone === 'warn' ? AlertTriangle : tone === 'success' ? CheckCircle2 : Info
  return (
    <div className={`callout callout-${tone}`}>
      <Icon size={18} />
      <div className="grow">{children}</div>
    </div>
  )
}

export function CopyButton({ text, label, size = 'sm' }: { text: string; label?: string; size?: 'sm' | 'md' }): ReactNode {
  const { toast } = useApp()
  return (
    <Button
      size={size}
      variant="ghost"
      icon={<Copy size={14} />}
      onClick={() => {
        void api.copyText(text)
        toast('success', 'Copied to clipboard')
      }}
    >
      {label}
    </Button>
  )
}

export function Progress({ value, max, tone }: { value: number; max: number; tone?: 'green' | 'amber' | 'red' }): ReactNode {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0
  const t = tone ?? (pct > 90 ? 'red' : pct > 70 ? 'amber' : 'green')
  return (
    <div className="progress">
      <div className={`progress-bar progress-${t}`} style={{ width: `${pct}%` }} />
    </div>
  )
}

export function Toasts(): ReactNode {
  const { toasts, dismissToast } = useApp()
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`} onClick={() => dismissToast(t.id)}>
          {t.kind === 'success' ? <CheckCircle2 size={18} /> : t.kind === 'error' ? <XCircle size={18} /> : <Info size={18} />}
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  )
}

// ---- confirm dialog ----

interface ConfirmOpts {
  title: string
  message: ReactNode
  confirmLabel?: string
  danger?: boolean
}

const ConfirmCtx = createContext<(o: ConfirmOpts) => Promise<boolean>>(async () => false)

export function ConfirmProvider({ children }: { children: ReactNode }): ReactNode {
  const [pending, setPending] = useState<(ConfirmOpts & { resolve: (v: boolean) => void }) | null>(null)
  const confirm = useCallback((o: ConfirmOpts) => new Promise<boolean>((resolve) => setPending({ ...o, resolve })), [])
  const close = (v: boolean): void => {
    pending?.resolve(v)
    setPending(null)
  }
  return (
    <ConfirmCtx.Provider value={confirm}>
      {children}
      {pending && (
        <Modal
          title={pending.title}
          onClose={() => close(false)}
          width={460}
          footer={
            <>
              <Button variant="ghost" onClick={() => close(false)}>
                Cancel
              </Button>
              <Button variant={pending.danger ? 'danger' : 'primary'} onClick={() => close(true)} autoFocus>
                {pending.confirmLabel ?? 'Confirm'}
              </Button>
            </>
          }
        >
          <div className="muted">{pending.message}</div>
        </Modal>
      )}
    </ConfirmCtx.Provider>
  )
}

export function useConfirm(): (o: ConfirmOpts) => Promise<boolean> {
  return useContext(ConfirmCtx)
}
