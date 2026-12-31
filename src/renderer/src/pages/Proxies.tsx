import { Activity, CircleCheck, Copy, House, Layers, LogIn, MapPin, Network, Pencil, Plus, RefreshCw, RotateCw, Smartphone, TriangleAlert } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { sessionsOf } from '../../../shared/proxyString'
import type { ProxyProfile, ProxyTestResult, VerifyResult } from '../../../shared/types'
import { api } from '../api'
import { Badge, Button, Callout, Empty, Flag, Modal } from '../components/ui'
import { describeFilter, describeLocation, describeSession } from '../describe'
import { useApp } from '../state'
import { slotsOf, titleCase } from '../util'
import { blankProfile, ProfileEditor } from './ProfileEditor'
import { SessionsModal } from './Sessions'

const KIND_META = {
  residential: { label: 'Residential', icon: <House size={14} />, tone: 'purple' as const },
  mobile: { label: 'Mobile', icon: <Smartphone size={14} />, tone: 'blue' as const }
}

export function Proxies(): ReactNode {
  const { profiles, setProfiles, run, signedIn, openSignIn } = useApp()
  const [editing, setEditing] = useState<ProxyProfile | null>(null)
  const [syncing, setSyncing] = useState(false)

  if (!signedIn) {
    return (
      <div className="stack-lg">
        <div className="page-head">
          <div>
            <h1>My Proxies</h1>
            <p className="muted">Save proxy setups once, then switch them on for any application. They're synced to your account on every device.</p>
          </div>
        </div>
        <Empty
          icon={<Network size={28} />}
          title="Your proxies live in your account"
          action={
            <div className="row gap-sm">
              <Button variant="primary" icon={<LogIn size={16} />} onClick={() => openSignIn({ reason: 'Sign in to see and create your proxies.' })}>
                Sign in
              </Button>
              <Button onClick={() => openSignIn({ mode: 'signup' })}>Create account</Button>
            </div>
          }
        >
          Pick Residential or Mobile, a country, city or carrier, and how often the IP should change. Then switch it on for any app or browser window.
        </Empty>
      </div>
    )
  }

  const sync = async (): Promise<void> => {
    setSyncing(true)
    const list = await run(() => api.syncProfiles())
    if (list) setProfiles(list)
    setSyncing(false)
  }

  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <h1>My Proxies</h1>
          <p className="muted">Save proxy setups once, then switch them on for any application. They're synced to your account on every device.</p>
        </div>
        <div className="row gap-sm">
          <Button icon={<RefreshCw size={16} />} loading={syncing} onClick={() => void sync()}>
            Sync
          </Button>
          <Button variant="primary" icon={<Plus size={16} />} onClick={() => setEditing(blankProfile())}>
            New proxy
          </Button>
        </div>
      </div>

      {profiles.length ? (
        <div className="profile-grid">
          {profiles.map((p) => (
            <ProfileCard key={p.id} profile={p} onEdit={() => setEditing(p)} />
          ))}
        </div>
      ) : (
        <Empty
          icon={<Network size={28} />}
          title="Create your first proxy"
          action={
            <Button variant="primary" icon={<Plus size={16} />} onClick={() => setEditing(blankProfile())}>
              New proxy
            </Button>
          }
        >
          Choose Residential or Mobile, pick a location and how often the IP should change. You can then switch it on for any application.
        </Empty>
      )}

      {editing && <ProfileEditor profile={editing} onClose={() => setEditing(null)} />}
    </div>
  )
}

function ProfileCard({ profile: p, onEdit }: { profile: ProxyProfile; onEdit: () => void }): ReactNode {
  const { apps, runtime, setProfiles, run, toast } = useApp()
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<ProxyTestResult | null>(null)
  const [checking, setChecking] = useState(false)
  const [check, setCheck] = useState<VerifyResult | null>(null)
  const [copyOpen, setCopyOpen] = useState(false)
  const [sessionsOpen, setSessionsOpen] = useState(false)
  const sessionCount = sessionsOf(p).length
  const meta = KIND_META[p.kind] ?? KIND_META.residential
  const users = apps.flatMap((a) => slotsOf(a, runtime[a.id])).filter((s) => s.profileId === p.id)
  const filter = describeFilter(p)

  const test = async (): Promise<void> => {
    setTesting(true)
    setResult(null)
    const r = await run(() => api.testProfile(p.id))
    setResult(r ?? null)
    setTesting(false)
  }

  const rotate = async (): Promise<void> => {
    const list = await run(() => api.rotateSession(p.id), users.some((s) => s.active) ? 'New IP. Apps on this proxy are reconnecting on it.' : 'New session started')
    if (list) {
      setProfiles(list)
      await test()
    }
  }

  const verify = async (): Promise<void> => {
    setChecking(true)
    const r = await run(() => api.verifyProfile(p.id))
    if (r) setCheck(r)
    setChecking(false)
  }

  const copy = async (fmt: 'hostPort' | 'url'): Promise<void> => {
    const s = await run(() => api.profileStrings(p.id))
    if (!s) return
    await api.copyText(s[fmt])
    toast('success', 'Proxy copied to clipboard')
    setCopyOpen(false)
  }

  return (
    <div className="profile-card" style={{ borderTopColor: p.color }}>
      <div className="row between">
        <div className="row gap-sm min0">
          <Flag code={p.country} large />
          <div className="min0">
            <h3 className="ellipsis">{p.name}</h3>
            <div className="muted small ellipsis">
              <MapPin size={12} /> {describeLocation(p)}
            </div>
          </div>
        </div>
        <button className="icon-btn" onClick={onEdit} title="Edit">
          <Pencil size={16} />
        </button>
      </div>

      <div className="row gap-xs wrap">
        <Badge tone={meta.tone}>
          {meta.icon}
          {meta.label}
        </Badge>
        <Badge>{describeSession(p)}</Badge>
        <Badge>{p.protocol.toUpperCase()}</Badge>
        {filter && <Badge>{filter}</Badge>}
      </div>

      <div className="used-by">
        {users.length ? (
          users.map((s) => (
            <span key={s.key} className={`chip ${s.active ? 'chip-active' : ''}`}>
              {s.active && <span className="dot" />}
              {s.label}
            </span>
          ))
        ) : (
          <span className="muted small">Not used by any application yet</span>
        )}
      </div>

      {result && (
        <div className={`test-result ${result.ok ? 'ok' : 'fail'}`}>
          {result.ok ? (
            <>
              <div className="row between">
                <b className="mono">{result.ip}</b>
                <span className="muted small">{result.latencyMs} ms</span>
              </div>
              <div className="small">
                <Flag code={result.country ?? ''} /> {[result.city, result.region, result.country].filter(Boolean).join(', ')}
              </div>
              {result.org && <div className="muted small ellipsis">{result.org}</div>}
            </>
          ) : (
            <div className="small">{result.error}</div>
          )}
        </div>
      )}

      <div className="row gap-xs wrap">
        <Button size="sm" variant="primary" icon={<Activity size={14} />} loading={testing} onClick={() => void test()}>
          Test
        </Button>
        {p.session !== 'rotating' && (
          <Button size="sm" icon={<RotateCw size={14} />} onClick={() => void rotate()} title="Start a new session to get a different IP">
            New IP
          </Button>
        )}
        {p.session !== 'rotating' && (
          <Button size="sm" icon={<Layers size={14} />} onClick={() => setSessionsOpen(true)} title="Several IPs from this setup, with blacklist checks">
            Sessions{sessionCount > 1 ? ` (${sessionCount})` : ''}
          </Button>
        )}
        <Button size="sm" icon={<MapPin size={14} />} loading={checking} onClick={() => void verify()} title="Check that this setup exits from the chosen location">
          Verify
        </Button>
        <div className="dropdown">
          <Button size="sm" icon={<Copy size={14} />} onClick={() => setCopyOpen((o) => !o)}>
            Copy
          </Button>
          {copyOpen && (
            <div className="dropdown-menu" onMouseLeave={() => setCopyOpen(false)}>
              <button onClick={() => void copy('hostPort')}>host:port:user:pass</button>
              <button onClick={() => void copy('url')}>{p.protocol}://user:pass@host:port</button>
            </div>
          )}
        </div>
      </div>

      {check && (
        <Modal title="Location check" onClose={() => setCheck(null)} width={520}>
          <VerifyView result={check} />
        </Modal>
      )}
      {sessionsOpen && <SessionsModal profile={p} onClose={() => setSessionsOpen(false)} />}
    </div>
  )
}

function VerifyView({ result: r }: { result: VerifyResult }): ReactNode {
  const o = r.observed
  const place = o ? [o.city && titleCase(o.city), o.region && titleCase(o.region), o.country?.toUpperCase()].filter(Boolean).join(', ') : null
  const onlyCity = r.mismatched.length > 0 && r.mismatched.every((m) => m.level === 'city' || m.level === 'zip' || m.level === 'zipcode')
  return (
    <div className="stack">
      {r.error ? (
        <Callout tone="warn">{r.error}</Callout>
      ) : r.ok ? (
        <div className="verify-head ok">
          <CircleCheck size={22} />
          <div>
            <b>Location matches</b>
            <div className="muted small">Traffic exits exactly where this proxy is set to.</div>
          </div>
        </div>
      ) : (
        <div className="verify-head warn">
          <TriangleAlert size={22} />
          <div>
            <b>{onlyCity ? 'Nearby city' : 'Location differs'}</b>
            <div className="muted small">
              {onlyCity
                ? 'The IP is in the right region but registered to a neighbouring city. Location databases often disagree at city level, so most sites will see the city you picked or one next to it.'
                : 'The IP that answered is outside the location you chose. Try "New IP", or widen the location.'}
            </div>
          </div>
        </div>
      )}
      <div className="kv">
        {r.exitIp && (
          <div className="kv-row">
            <span className="muted">Exit IP</span>
            <span className="mono">{r.exitIp}</span>
          </div>
        )}
        {place && (
          <div className="kv-row">
            <span className="muted">Seen at</span>
            <span>
              <Flag code={o?.country ?? ''} /> {place}
              {o?.zip ? ` ${o.zip}` : ''}
            </span>
          </div>
        )}
        {o?.isp && (
          <div className="kv-row">
            <span className="muted">Network</span>
            <span>{titleCase(o.isp)}</span>
          </div>
        )}
        {r.latencyMs != null && (
          <div className="kv-row">
            <span className="muted">Latency</span>
            <span>{r.latencyMs} ms</span>
          </div>
        )}
        {r.mismatched.map((m) => (
          <div key={m.level} className="kv-row">
            <span className="muted">{titleCase(m.level)}</span>
            <span>
              wanted <b>{titleCase(m.expected)}</b>, got <b>{titleCase(m.observed)}</b>
            </span>
          </div>
        ))}
      </div>
      <p className="muted small">Each check uses a fresh test connection, so the IP shown here can differ from the one your apps are using.</p>
    </div>
  )
}
