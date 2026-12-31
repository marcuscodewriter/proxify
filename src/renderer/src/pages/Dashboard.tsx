import { AppWindow, ArrowDown, ArrowUp, CircleCheck, CircleX, CreditCard, Gauge, Globe, Network, RefreshCw } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { Page } from '../App'
import { api } from '../api'
import { AppIcon } from '../components/AppIcon'
import { BarChart } from '../components/BarChart'
import { Logo } from '../components/Logo'
import { Badge, Button, Card, Empty, ErrorBox, Spinner } from '../components/ui'
import { useApp, useLoad } from '../state'
import { formatBytes, formatDate, formatMoney, formatRate, slotsOf } from '../util'
import { onPayg, planLabel, statusBadge } from './Plans'

function GuestDashboard({ go }: { go: (p: Page) => void }): ReactNode {
  const { apps, openSignIn } = useApp()
  const catalog = useLoad(() => api.plans(), [])
  const cheapest = catalog.data?.plans.reduce((a, b) => (b.priceCents < a.priceCents ? b : a))
  const found = apps.filter((a) => a.kind !== 'system' && a.kind !== 'endpoint').length
  const steps: { icon: ReactNode; title: string; text: string; action: string; page: Page }[] = [
    { icon: <CreditCard size={20} />, title: 'Pick a plan', text: 'One monthly plan covers residential and mobile traffic in every location.', action: 'See plans', page: 'plans' },
    { icon: <Network size={20} />, title: 'Create a proxy', text: 'Choose a country, city or mobile carrier, and whether the IP rotates or stays the same.', action: 'How proxies work', page: 'proxies' },
    {
      icon: <AppWindow size={20} />,
      title: 'Switch it on',
      text: `Proxify found ${found} application${found === 1 ? '' : 's'} on this computer. Every browser window can use a different proxy.`,
      action: 'See applications',
      page: 'apps'
    }
  ]

  return (
    <div className="stack-lg">
      <div className="guest-hero">
        <div className="stack-sm">
          <Badge tone="purple">Residential & mobile proxies</Badge>
          <h1>Give every app its own private IP</h1>
          <p className="muted">
            Route a browser window, a desktop app or your whole computer through a residential or mobile proxy anywhere in the world, and switch it on or off with one click.
          </p>
          <div className="row gap-sm">
            <Button variant="primary" size="lg" onClick={() => openSignIn({ mode: 'signup' })}>
              Create account
            </Button>
            <Button size="lg" onClick={() => openSignIn()}>
              Sign in
            </Button>
          </div>
          {cheapest && (
            <span className="muted small">
              Plans from {formatMoney(cheapest.priceCents, cheapest.currency)} a month.{' '}
              <button className="link-btn" onClick={() => go('plans')}>
                Compare plans
              </button>
            </span>
          )}
        </div>
        <Logo big />
      </div>
      <div className="step-grid">
        {steps.map((s, i) => (
          <div key={s.title} className="step-card">
            <div className="row between">
              <div className="stat-icon">{s.icon}</div>
              <span className="step-num">{i + 1}</span>
            </div>
            <h3>{s.title}</h3>
            <p className="muted small grow">{s.text}</p>
            <Button size="sm" onClick={() => go(s.page)}>
              {s.action}
            </Button>
          </div>
        ))}
      </div>
    </div>
  )
}

export function Dashboard({ go }: { go: (p: Page) => void }): ReactNode {
  const { signedIn } = useApp()
  return signedIn ? <AccountDashboard go={go} /> : <GuestDashboard go={go} />
}

function AccountDashboard({ go }: { go: (p: Page) => void }): ReactNode {
  const { account, refreshAccount, apps, runtime, profiles } = useApp()
  const [period, setPeriod] = useState<'today' | 'hours24'>('hours24')
  const [refreshing, setRefreshing] = useState(false)
  const usage = useLoad(() => api.usage(period), [period])

  const t = account?.traffic
  const sub = account?.subscription
  const active = apps.filter((a) => runtime[a.id]?.active)
  const values = usage.data?.data ?? []
  const labels = (usage.data?.labels ?? []).map((l) => {
    const d = new Date(l)
    return Number.isNaN(d.getTime()) ? String(l) : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  })
  const usedTotal = values.reduce((a, b) => a + b, 0)
  const domains = usage.data?.domains ?? []
  const maxDomain = Math.max(...domains.map((d) => d.bytes), 1)

  const reloadAll = async (): Promise<void> => {
    setRefreshing(true)
    await Promise.all([refreshAccount(true), usage.reload()])
    setRefreshing(false)
  }

  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <h1>Dashboard</h1>
          <p className="muted">Your plan, traffic and protected applications at a glance.</p>
        </div>
        <Button icon={<RefreshCw size={16} />} loading={refreshing} onClick={() => void reloadAll()}>
          Refresh
        </Button>
      </div>

      <div className="stat-grid">
        <div className="stat-card hero">
          <div className="stat-icon">
            <Gauge size={20} />
          </div>
          <div className="muted small">{account && onPayg(account) ? 'Traffic left' : 'Traffic left this month'}</div>
          <div className="stat-value">{!account ? <Spinner /> : t ? formatBytes(t.remaining, 2) : '0 GB'}</div>
          {t && (
            <div className={`meter thin ${t.limit && t.used / t.limit > 0.9 ? 'warn' : ''}`}>
              <div style={{ width: `${t.limit ? Math.min(100, (t.used / t.limit) * 100) : 0}%` }} />
            </div>
          )}
          <Button size="sm" variant="primary" onClick={() => go('plans')}>
            {t ? 'Add traffic' : 'Choose a plan'}
          </Button>
        </div>
        <div className="stat-card">
          <div className="stat-icon">
            <CreditCard size={20} />
          </div>
          <div className="muted small">Plan</div>
          <div className="stat-value sm">{planLabel(account) ?? (account ? 'None yet' : '—')}</div>
          <div className="row gap-xs">
            {account && statusBadge(account)}
            {sub?.currentPeriodEnd && (sub.status === 'active' || sub.status === 'past_due') && (
              <span className="muted small">
                {sub.cancelAtPeriodEnd ? 'Ends' : 'Renews'} {formatDate(sub.currentPeriodEnd)}
              </span>
            )}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-icon">{account?.canConnect === false ? <CircleX size={20} /> : <CircleCheck size={20} />}</div>
          <div className="muted small">Proxy access</div>
          <div className={`stat-value sm ${account?.canConnect === false ? 'text-red' : 'text-green'}`}>{account ? (account.canConnect ? 'Ready to use' : 'Paused') : '—'}</div>
          <span className="muted small ellipsis" title={account?.reason ?? ''}>
            {account?.reason ?? account?.user.email}
          </span>
        </div>
        <div className="stat-card clickable" onClick={() => go('apps')}>
          <div className="stat-icon">
            <AppWindow size={20} />
          </div>
          <div className="muted small">Protected applications</div>
          <div className="stat-value">
            {active.length}
            <span className="muted stat-of"> / {apps.length}</span>
          </div>
          <span className="muted small">
            {profiles.length} saved prox{profiles.length === 1 ? 'y' : 'ies'}
          </span>
        </div>
      </div>

      <div className="grid-main">
        <Card
          title="Traffic usage"
          subtitle={usage.data ? `${formatBytes(usedTotal, 2)} used ${period === 'today' ? 'today' : 'in the last 24 hours'}` : undefined}
          actions={
            <div className="segmented sm">
              <button className={period === 'hours24' ? 'selected' : ''} onClick={() => setPeriod('hours24')}>
                24 hours
              </button>
              <button className={period === 'today' ? 'selected' : ''} onClick={() => setPeriod('today')}>
                Today
              </button>
            </div>
          }
        >
          {usage.loading && !usage.data ? (
            <div className="chart-placeholder">
              <Spinner />
            </div>
          ) : usage.error ? (
            <ErrorBox onRetry={() => void usage.reload()}>{usage.error}</ErrorBox>
          ) : values.some((v) => v > 0) ? (
            <BarChart labels={labels} values={values} format={(v) => formatBytes(v, 2)} />
          ) : (
            <div className="chart-placeholder muted">No traffic in this period yet.</div>
          )}
        </Card>

        <Card title="Top domains" subtitle="Where your traffic went">
          {usage.loading && !usage.data ? (
            <Spinner />
          ) : domains.length ? (
            <div className="domain-list">
              {domains.slice(0, 8).map((d) => (
                <div key={d.domain} className="domain-row">
                  <div className="row between">
                    <span className="ellipsis">
                      <Globe size={12} /> {d.domain}
                    </span>
                    <span className="muted small">{formatBytes(d.bytes)}</span>
                  </div>
                  <div className="mini-bar">
                    <div style={{ width: `${(d.bytes / maxDomain) * 100}%` }} />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="muted">No domains yet.</p>
          )}
        </Card>
      </div>

      <Card title="Live connections" subtitle="Applications currently routed through a proxy" actions={<Button size="sm" onClick={() => go('apps')}>Manage</Button>}>
        {active.length ? (
          <div className="live-list">
            {active.flatMap((a) => slotsOf(a, runtime[a.id]).filter((x) => x.active).map((slot) => ({ a, slot }))).map(({ a, slot }) => {
              const s = slot.stats
              const p = profiles.find((x) => x.id === slot.profileId)
              return (
                <div key={slot.key} className="live-row">
                  <AppIcon app={a} size={34} />
                  <div className="grow min0">
                    <b>{slot.label}</b>
                    <div className="muted small ellipsis">
                      <span className="dot-sm" style={{ background: p?.color }} /> {p?.name}
                    </div>
                  </div>
                  <span className="rate">
                    <ArrowDown size={13} className="text-green" /> {formatRate(s?.rateDown ?? 0)}
                  </span>
                  <span className="rate">
                    <ArrowUp size={13} className="text-blue" /> {formatRate(s?.rateUp ?? 0)}
                  </span>
                  <span className="muted small">{formatBytes((s?.bytesDown ?? 0) + (s?.bytesUp ?? 0))}</span>
                </div>
              )
            })}
          </div>
        ) : (
          <Empty
            icon={<Network size={24} />}
            title="Nothing is proxied right now"
            action={
              <Button variant="primary" onClick={() => go(profiles.length ? 'apps' : 'proxies')}>
                {profiles.length ? 'Turn on a proxy' : 'Create your first proxy'}
              </Button>
            }
          />
        )}
      </Card>
    </div>
  )
}
