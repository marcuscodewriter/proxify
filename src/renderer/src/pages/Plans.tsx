import { Check, Coins, CreditCard, ExternalLink, Zap } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Account, Catalog, CheckoutKind } from '../../../shared/types'
import { api } from '../api'
import { Badge, Button, Callout, Card, ErrorBox, Spinner } from '../components/ui'
import { useApp, useLoad } from '../state'
import { formatBytes, formatDate, formatMoney } from '../util'

const WAIT_LIMIT_MS = 15 * 60_000

const isSubscribed = (a: Account): boolean => a.subscription.status === 'active' || a.subscription.status === 'past_due'

/** No subscription, but traffic bought as pay-as-you-go. */
export const onPayg = (a: Account): boolean => !isSubscribed(a) && (a.traffic?.limit ?? 0) > 0

/** "Pro", "Pay as you go", or null with neither. */
export function planLabel(a: Account | null): string | null {
  if (!a) return null
  if (isSubscribed(a)) return a.subscription.planName
  return onPayg(a) ? 'Pay as you go' : null
}

export function statusBadge(a: Account): ReactNode {
  const s = a.subscription
  if (s.status === 'active') return <Badge tone="green">{s.cancelAtPeriodEnd ? 'Ends soon' : 'Active'}</Badge>
  if (s.status === 'past_due') return <Badge tone="amber">Payment issue</Badge>
  if (onPayg(a)) return <Badge tone="blue">Credit</Badge>
  if (s.status === 'canceled') return <Badge tone="red">Ended</Badge>
  return <Badge>No plan</Badge>
}

export function UsageMeter({ account }: { account: Account }): ReactNode {
  const t = account.traffic
  if (!t) return null
  const pct = t.limit ? Math.min(100, (t.used / t.limit) * 100) : 0
  return (
    <div className="stack-xs">
      <div className="row between small">
        <span>
          <b>{formatBytes(t.used, 2)}</b> <span className="muted">used of {formatBytes(t.limit, t.limit % 1024 ** 3 ? 2 : 0)}</span>
        </span>
        <span className="muted">{formatBytes(t.remaining, 2)} left</span>
      </div>
      <div className={`meter ${pct > 90 ? 'warn' : ''}`}>
        <div style={{ width: `${pct}%` }} />
      </div>
      {isSubscribed(account) && t.paygRemaining > 0 && (
        <div className="muted small">
          Includes {formatBytes(t.paygRemaining, 2)} of pay-as-you-go credit. It's used after your monthly traffic and carries over at renewal.
        </div>
      )}
    </div>
  )
}

/** Fingerprint of the parts of an account a purchase changes. */
const signature = (a: Account | null): string => (a ? `${a.subscription.planId}|${a.subscription.status}|${a.subscription.currentPeriodEnd}|${a.traffic?.limit}` : '')

const ITEM_LABEL: Record<CheckoutKind, string> = { plan: 'Your plan is ready.', addon: 'Your traffic boost is added.', payg: 'Your traffic is ready to use.' }

export function Plans(): ReactNode {
  const { signedIn, account, refreshAccount, run, toast, openSignIn, intent, takeIntent } = useApp()
  const catalog = useLoad<Catalog>(() => api.plans(), [])
  const [pending, setPending] = useState<string | null>(null)
  const [waiting, setWaiting] = useState(false)
  const baseline = useRef('')
  const bought = useRef<CheckoutKind>('plan')

  useEffect(() => {
    if (!waiting) return
    const started = Date.now()
    const t = setInterval(async () => {
      const a = await refreshAccount(true)
      if (a && signature(a) !== baseline.current) {
        setWaiting(false)
        toast('success', `Payment received. ${ITEM_LABEL[bought.current]}`)
      } else if (Date.now() - started > WAIT_LIMIT_MS) setWaiting(false)
    }, 3000)
    return () => clearInterval(t)
  }, [waiting, refreshAccount, toast])

  const buy = async (kind: CheckoutKind, id: string): Promise<void> => {
    if (!signedIn) {
      const pack = catalog.data?.payg.find((p) => p.id === id)
      const name = kind === 'payg' && pack ? `${pack.trafficGb} GB of pay-as-you-go traffic` : (catalog.data?.plans.find((p) => p.id === id)?.name ?? 'a plan')
      return openSignIn({ mode: 'signup', reason: `Create an account to get ${name}. Checkout opens right after.`, intent: { page: 'plans', checkout: { kind, id } } })
    }
    setPending(`${kind}:${id}`)
    baseline.current = signature(account)
    bought.current = kind
    const r = await run(() => api.checkout(kind, id))
    setPending(null)
    if (r) setWaiting(true)
  }

  const sub = account?.subscription
  const subscribed = sub?.status === 'active' || sub?.status === 'past_due'

  // Continue a purchase that was started before signing in.
  useEffect(() => {
    if (!intent?.checkout || !account?.user.emailVerified || !catalog.data) return
    const checkout = takeIntent()?.checkout
    if (!checkout) return
    if (checkout.kind === 'plan' && subscribed && sub?.planId === checkout.id) toast('info', `You're already on ${sub.planName}.`)
    else void buy(checkout.kind, checkout.id)
  }, [intent, account, catalog.data])

  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <h1>Plans & Billing</h1>
          <p className="muted">
            Residential and mobile proxies in every location. Monthly plans give the best price per GB; pay as you go needs no subscription and never expires.
          </p>
        </div>
        {sub && sub.status !== 'none' && (
          <Button icon={<CreditCard size={16} />} onClick={() => void run(() => api.openBillingPortal())}>
            Manage billing
          </Button>
        )}
      </div>

      {waiting && (
        <Callout>
          <div className="row between">
            <span className="row gap-sm">
              <Spinner size={16} /> Finish checkout in your browser. This page updates as soon as the payment goes through.
            </span>
            <Button size="sm" variant="ghost" onClick={() => setWaiting(false)}>
              Stop waiting
            </Button>
          </div>
        </Callout>
      )}

      {account && subscribed && (
        <Card
          title={
            <span className="row gap-sm">
              {sub?.planName ?? 'Your plan'} {statusBadge(account)}
            </span>
          }
          subtitle={sub?.currentPeriodEnd ? `${sub.cancelAtPeriodEnd ? 'Ends' : 'Renews'} ${formatDate(sub.currentPeriodEnd)}` : undefined}
        >
          <UsageMeter account={account} />
          {sub?.status === 'past_due' && <Callout tone="warn">Your last payment didn't go through. Update your card in Manage billing to keep your proxies running.</Callout>}
        </Card>
      )}

      {account && onPayg(account) && (
        <Card
          title={
            <span className="row gap-sm">
              Pay as you go {statusBadge(account)}
            </span>
          }
          subtitle="Your traffic never expires. Buy more any time, or choose a monthly plan below and your leftover credit carries over."
        >
          <UsageMeter account={account} />
        </Card>
      )}

      {catalog.error && <ErrorBox onRetry={() => void catalog.reload()}>{catalog.error}</ErrorBox>}
      {!catalog.data && !catalog.error && <Spinner />}

      {catalog.data && (
        <div className="plan-grid">
          {catalog.data.plans.map((p) => {
            const current = subscribed && sub?.planId === p.id
            return (
              <div key={p.id} className={`plan-card ${p.highlight ? 'highlight' : ''} ${current ? 'current' : ''}`}>
                {p.highlight && <div className="plan-ribbon">Most popular</div>}
                <div>
                  <h2 className={p.highlight ? 'chrome-text' : ''}>{p.name}</h2>
                  <div className="muted small">{p.trafficGb} GB every month</div>
                </div>
                <div className="plan-price">
                  {formatMoney(p.priceCents, p.currency)}
                  <span> / month</span>
                </div>
                <div className="muted small">{formatMoney(Math.round(p.priceCents / p.trafficGb), p.currency)} per GB</div>
                <ul className="plan-features">
                  {p.features.map((f) => (
                    <li key={f}>
                      <Check size={15} />
                      <span>{f}</span>
                    </li>
                  ))}
                </ul>
                <Button
                  variant={current ? 'secondary' : p.highlight ? 'primary' : 'secondary'}
                  size="lg"
                  className="wide"
                  disabled={current || waiting}
                  loading={pending === `plan:${p.id}`}
                  onClick={() => void buy('plan', p.id)}
                >
                  {current ? 'Current plan' : subscribed ? `Switch to ${p.name}` : `Choose ${p.name}`}
                </Button>
              </div>
            )
          })}
        </div>
      )}

      {catalog.data && catalog.data.payg.length > 0 && (
        <Card
          title={
            <span className="row gap-sm">
              <Coins size={18} className="text-accent" /> Pay as you go
            </span>
          }
          subtitle={
            subscribed
              ? 'Credit that never expires. It is used after your monthly traffic and carries over at every renewal.'
              : 'No subscription. Buy traffic once and use it whenever you like; it never expires.'
          }
        >
          <div className="payg-grid">
            {catalog.data.payg.map((p) => (
              <div key={p.id} className="payg-card">
                <div className="payg-gb">{p.trafficGb} GB</div>
                <div className="payg-price">{formatMoney(p.priceCents, p.currency)}</div>
                <div className="muted small">{formatMoney(Math.round(p.priceCents / p.trafficGb), p.currency)} per GB</div>
                <Button size="sm" variant="secondary" className="wide" disabled={waiting} loading={pending === `payg:${p.id}`} onClick={() => void buy('payg', p.id)}>
                  Buy {p.trafficGb} GB
                </Button>
              </div>
            ))}
          </div>
        </Card>
      )}

      {catalog.data && subscribed && catalog.data.addons.length > 0 && (
        <Card title="Need more this month?" subtitle="Traffic boosts are added to your current month instantly.">
          <div className="stack-sm">
            {catalog.data.addons.map((a) => (
              <div key={a.id} className="addon-row">
                <Zap size={18} className="text-blue" />
                <div className="grow">
                  <b>+{a.trafficGb} GB</b> <span className="muted small">{a.name}</span>
                </div>
                <b>{formatMoney(a.priceCents, a.currency)}</b>
                <Button size="sm" variant="primary" disabled={waiting} loading={pending === `addon:${a.id}`} onClick={() => void buy('addon', a.id)}>
                  Add
                </Button>
              </div>
            ))}
          </div>
        </Card>
      )}

      <p className="muted small row gap-xs">
        <ExternalLink size={13} /> Payment opens in your browser on a secure checkout page. Cancel a plan any time from Manage billing; pay-as-you-go credit stays yours.
      </p>
    </div>
  )
}
