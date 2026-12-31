import { ArrowDown, ArrowUp, FolderOpen, Info, LogIn, Pencil, Plus, RefreshCw, Trash2, TriangleAlert } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { LAUNCHABLE, type AppInstance, type AppKind, type AppRuntime, type AppTarget, type InstanceRuntime, type ProxyProfile, type RelayStats } from '../../../shared/types'
import type { Page } from '../App'
import { api } from '../api'
import { AppIcon } from '../components/AppIcon'
import { Button, Callout, CopyButton, Empty, Field, Modal, Segmented, StatusPill, Toggle, useConfirm } from '../components/ui'
import { useApp } from '../state'
import { formatBytes, formatDuration, formatRate, uid } from '../util'

const KIND_LABEL: Record<AppKind, string> = {
  system: 'Every app that follows OS proxy settings',
  chromium: 'Browser · separate proxied windows',
  firefox: 'Browser · separate proxied windows',
  telegram: 'Adds a SOCKS5 proxy inside Telegram',
  custom: 'Custom app · launched with proxy settings',
  endpoint: 'Local proxy address for any app'
}

type Filter = 'all' | 'active' | 'inactive'

/** A single site failing is shown briefly; it is not a problem with the proxy itself. */
const SITE_ERROR_VISIBLE_MS = 60_000

export function Applications({ go }: { go: (p: Page) => void }): ReactNode {
  const { apps, profiles, runtime, setApps, run, signedIn, openSignIn } = useApp()
  const [filter, setFilter] = useState<Filter>('all')
  const [editing, setEditing] = useState<AppTarget | null>(null)
  const [scanning, setScanning] = useState(false)

  const system = apps.find((a) => a.kind === 'system')
  const others = apps.filter((a) => a.kind !== 'system')
  const activeCount = apps.filter((a) => runtime[a.id]?.active).length
  const visible = others.filter((a) => (filter === 'all' ? true : filter === 'active' ? runtime[a.id]?.active : !runtime[a.id]?.active))

  const rescan = async (): Promise<void> => {
    setScanning(true)
    const list = await run(() => api.rescanApps(), 'Rescanned installed applications')
    if (list) setApps(list)
    setScanning(false)
  }

  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <h1>Applications</h1>
          <p className="muted">Pick a proxy for any application and switch it on. Green means its traffic is going through your proxy.</p>
        </div>
        <div className="row gap-sm">
          <Button icon={<RefreshCw size={16} />} loading={scanning} onClick={() => void rescan()}>
            Rescan
          </Button>
          <Button
            variant="primary"
            icon={<Plus size={16} />}
            onClick={() => setEditing({ id: '', name: '', kind: 'custom', exePath: '', args: '', processNames: [], builtIn: false, profileId: profiles[0]?.id ?? null, localPort: 0, enabled: false, instances: [] })}
          >
            Add application
          </Button>
        </div>
      </div>

      {!signedIn && (
        <Callout>
          <div className="row between">
            <span>These are the applications Proxify found on this computer. Sign in to switch a proxy on for any of them.</span>
            <Button size="sm" variant="primary" icon={<LogIn size={14} />} onClick={() => openSignIn({ reason: 'Sign in to switch proxies on for your applications.' })}>
              Sign in
            </Button>
          </div>
        </Callout>
      )}

      {signedIn && !profiles.length && (
        <Callout tone="warn">
          <div className="row between">
            <span>You don't have any proxies yet. Create one first, then come back to switch applications on.</span>
            <Button size="sm" variant="primary" onClick={() => go('proxies')}>
              Create a proxy
            </Button>
          </div>
        </Callout>
      )}

      <div className="summary-row">
        <div className="summary-stat green">
          <span className="big-num">{activeCount}</span>
          <span>Active</span>
        </div>
        <div className="summary-stat">
          <span className="big-num">{apps.length - activeCount}</span>
          <span>Inactive</span>
        </div>
        <div className="grow" />
        <Segmented<Filter>
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: `All (${apps.length})` },
            { value: 'active', label: 'Active' },
            { value: 'inactive', label: 'Inactive' }
          ]}
        />
      </div>

      {system && (filter === 'all' || (filter === 'active') === !!runtime[system.id]?.active) && (
        <AppCard app={system} runtime={runtime[system.id]} profiles={profiles} featured onEdit={() => setEditing(system)} />
      )}

      {visible.length ? (
        <div className="app-grid">
          {visible.map((a) => (
            <AppCard key={a.id} app={a} runtime={runtime[a.id]} profiles={profiles} onEdit={() => setEditing(a)} />
          ))}
        </div>
      ) : (
        filter !== 'all' && <Empty icon={<Info size={26} />} title={`No ${filter} applications`} />
      )}

      {editing && <AppEditor app={editing} onClose={() => setEditing(null)} />}
    </div>
  )
}

function ProxySelect({ value, profiles, onChange }: { value: string | null; profiles: ProxyProfile[]; onChange: (id: string) => void }): ReactNode {
  const { signedIn } = useApp()
  return (
    <select className="input" value={value ?? ''} disabled={!signedIn} onChange={(e) => onChange(e.target.value)}>
      <option value="">{!signedIn ? 'Sign in to choose a proxy' : profiles.length ? 'Choose a proxy…' : 'No proxies yet'}</option>
      {profiles.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name} · {p.kind === 'mobile' ? 'Mobile' : 'Residential'}
          {p.country ? ` · ${p.country.toUpperCase()}` : ''}
        </option>
      ))}
    </select>
  )
}

function ErrorLine({ stats }: { stats: RelayStats | null | undefined }): ReactNode {
  if (!stats?.lastError || (!stats.lastErrorFatal && Date.now() - (stats.lastErrorAt ?? 0) >= SITE_ERROR_VISIBLE_MS)) return null
  return (
    <div
      className={`app-card-error ${stats.lastErrorFatal ? 'fatal' : ''}`}
      title={stats.lastErrorFatal ? stats.lastError : `${stats.lastError}. Other sites keep working. If one site keeps failing, use "New IP" on the proxy.`}
    >
      <TriangleAlert size={14} /> <span className="ellipsis">{stats.lastError}</span>
    </div>
  )
}

function AppCard({ app, runtime, profiles, featured, onEdit }: { app: AppTarget; runtime?: AppRuntime; profiles: ProxyProfile[]; featured?: boolean; onEdit: () => void }): ReactNode {
  const active = !!runtime?.active
  if (LAUNCHABLE.includes(app.kind)) {
    const on = Object.values(runtime?.instances ?? {}).filter((i) => i.active).length
    const total = app.instances.length
    return (
      <div className={`app-card ${active ? 'is-active' : ''}`}>
        <div className="app-card-top">
          <AppIcon app={app} size={44} />
          <div className="grow min0">
            <div className="row gap-sm wrap">
              <h3 className="ellipsis">{app.name}</h3>
              <StatusPill active={active} warning={runtime?.runningUnproxied} label={active && total > 1 ? `${on} of ${total} active` : undefined} />
            </div>
            <div className="muted small">{KIND_LABEL[app.kind]}</div>
          </div>
          <button className="icon-btn" onClick={onEdit} title="Edit">
            <Pencil size={16} />
          </button>
        </div>
        <InstanceList app={app} runtime={runtime} profiles={profiles} />
      </div>
    )
  }
  return <SingleAppCard app={app} runtime={runtime} profiles={profiles} featured={featured} onEdit={onEdit} />
}

/** Browsers and custom apps: every window is a separate process with its own proxy, profile and switch. */
function InstanceList({ app, runtime, profiles }: { app: AppTarget; runtime?: AppRuntime; profiles: ProxyProfile[] }): ReactNode {
  const { setApps, run } = useApp()
  const [adding, setAdding] = useState(false)
  const browser = app.kind !== 'custom'
  const noun = browser ? 'window' : 'instance'

  const add = async (): Promise<void> => {
    setAdding(true)
    // Default to a proxy this app isn't already using, so a new window means a new identity.
    const used = new Set(app.instances.map((i) => i.profileId))
    const pick = profiles.find((p) => !used.has(p.id)) ?? profiles[0]
    const list = await run(() => api.addInstance(app.id, pick?.id ?? null))
    if (list) setApps(list)
    setAdding(false)
  }

  return (
    <div className="instances">
      {app.instances.map((inst) => (
        <InstanceRow key={inst.id} app={app} inst={inst} rt={runtime?.instances[inst.id]} profiles={profiles} removable={app.instances.length > 1} noun={noun} />
      ))}
      <div className="instances-foot">
        <Button size="sm" variant="ghost" icon={<Plus size={14} />} loading={adding} onClick={() => void add()}>
          New {noun}
        </Button>
        <span className="muted small" title={browser ? `Each window is a separate ${app.name} with its own proxy, cookies and logins. Windows or tabs you open from inside one (Ctrl+N, links) stay on that window's proxy.` : undefined}>
          {browser ? 'Each window has its own proxy, cookies and logins' : 'Each instance runs with its own proxy'}
        </span>
      </div>
    </div>
  )
}

function InstanceRow({ app, inst, rt, profiles, removable, noun }: { app: AppTarget; inst: AppInstance; rt?: InstanceRuntime; profiles: ProxyProfile[]; removable: boolean; noun: string }): ReactNode {
  const { setApps, setRuntimeFor, run, toast, signedIn, openSignIn } = useApp()
  const confirm = useConfirm()
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState(inst.name)
  const active = !!rt?.active
  const profile = profiles.find((p) => p.id === inst.profileId)
  const stats = rt?.stats

  const update = async (patch: Partial<AppInstance>, ok?: string): Promise<void> => {
    const list = await run(() => api.updateInstance(app.id, { ...inst, ...patch }), ok)
    if (list) setApps(list)
    else setName(inst.name)
  }

  const commitName = (): void => {
    const n = name.trim()
    if (!n) return setName(inst.name)
    if (n !== inst.name) void update({ name: n })
  }

  const toggle = async (on: boolean): Promise<void> => {
    if (on && !signedIn) return openSignIn({ reason: `Sign in to open ${app.name} through a proxy.` })
    if (on && !profile) return toast('info', `Choose a proxy for ${inst.name} first.`)
    if (!on && rt?.pid) {
      const ok = await confirm({
        title: `Close ${inst.name}?`,
        message: `This ${app.name} ${noun} and anything opened from it will be closed. Your other ${noun}s and your regular ${app.name} are not affected.`,
        confirmLabel: 'Turn off and close'
      })
      if (!ok) return
    }
    setBusy(true)
    const r = await run(() => (on ? api.enableApp(app.id, inst.id) : api.disableApp(app.id, inst.id)), on ? `${inst.name} opened through ${profile?.name}` : undefined)
    if (r) setRuntimeFor(app.id, r)
    setBusy(false)
  }

  const remove = async (): Promise<void> => {
    const ok = await confirm({
      title: `Remove ${inst.name}?`,
      message: `${active ? `It will be closed, and its` : 'Its'} cookies, logins and history are deleted. Your other ${noun}s are not affected.`,
      confirmLabel: 'Remove',
      danger: true
    })
    if (!ok) return
    const list = await run(() => api.removeInstance(app.id, inst.id), `${inst.name} removed`)
    if (list) setApps(list)
  }

  return (
    <div className={`instance ${active ? 'is-active' : ''}`}>
      <div className="instance-top">
        <span className="dot-lg" style={{ background: profile?.color ?? 'var(--border-strong)' }} />
        <input
          className="instance-name"
          value={name}
          maxLength={40}
          onChange={(e) => setName(e.target.value)}
          onBlur={commitName}
          onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
          aria-label={`${noun} name`}
          title="Rename"
        />
        {active && stats && (
          <span className="instance-rate small">
            <ArrowDown size={12} className="text-green" />
            {formatRate(stats.rateDown)}
            <ArrowUp size={12} className="text-blue" />
            {formatRate(stats.rateUp)}
          </span>
        )}
        {removable && (
          <button className="icon-btn sm" onClick={() => void remove()} title={`Remove ${noun}`}>
            <Trash2 size={14} />
          </button>
        )}
        <Toggle checked={active} busy={busy} onChange={(v) => void toggle(v)} label={`Proxy for ${inst.name}`} />
      </div>
      <ProxySelect value={inst.profileId} profiles={profiles} onChange={(id) => void update({ profileId: id || null }, active ? `${inst.name} switched proxy, it reconnects on the new IP` : undefined)} />
      {active && <ErrorLine stats={stats} />}
      {active && app.kind === 'custom' && (
        <div className="endpoint-row">
          <span className="muted small">Local address</span>
          <code>127.0.0.1:{inst.localPort}</code>
          <CopyButton text={`127.0.0.1:${inst.localPort}`} />
        </div>
      )}
    </div>
  )
}

function SingleAppCard({ app, runtime, profiles, featured, onEdit }: { app: AppTarget; runtime?: AppRuntime; profiles: ProxyProfile[]; featured?: boolean; onEdit: () => void }): ReactNode {
  const { setApps, setRuntimeFor, run, toast, signedIn, openSignIn } = useApp()
  const confirm = useConfirm()
  const [busy, setBusy] = useState(false)
  const active = !!runtime?.active
  const profile = profiles.find((p) => p.id === app.profileId)
  const stats = runtime?.stats

  const toggle = async (on: boolean): Promise<void> => {
    if (on && !signedIn) return openSignIn({ reason: app.kind === 'system' ? 'Sign in to route this computer through a proxy.' : `Sign in to route ${app.name} through a proxy.` })
    if (on && !profile) return toast('info', `Choose a proxy for ${app.name} first.`)
    if (on && app.kind === 'system') {
      const ok = await confirm({
        title: 'Route the whole computer through this proxy?',
        message: (
          <>
            Apps that follow your operating system's proxy settings (most browsers, many desktop apps) will use <b>{profile?.name}</b>. Your original
            settings are restored when you switch this off or quit.
          </>
        ),
        confirmLabel: 'Turn on'
      })
      if (!ok) return
    }
    setBusy(true)
    const r = await run(
      () => (on ? api.enableApp(app.id) : api.disableApp(app.id)),
      on ? `${app.name} is now using ${profile?.name}` : `${app.name} proxy turned off`
    )
    if (r) setRuntimeFor(app.id, r)
    setBusy(false)
  }

  const changeProfile = async (profileId: string): Promise<void> => {
    const list = await run(() => api.saveApp({ ...app, profileId: profileId || null }), active ? 'Switched proxy, new connections use it now' : undefined)
    if (list) setApps(list)
  }

  return (
    <div className={`app-card ${active ? 'is-active' : ''} ${featured ? 'featured' : ''}`}>
      <div className="app-card-top">
        <AppIcon app={app} size={featured ? 52 : 44} />
        <div className="grow min0">
          <div className="row gap-sm wrap">
            <h3 className="ellipsis">{app.name}</h3>
            <StatusPill active={active} warning={runtime?.runningUnproxied} />
          </div>
          <div className="muted small">{KIND_LABEL[app.kind]}</div>
        </div>
        <button className="icon-btn" onClick={onEdit} title="Edit">
          <Pencil size={16} />
        </button>
        <Toggle size="lg" checked={active} busy={busy} onChange={(v) => void toggle(v)} label={`Proxy for ${app.name}`} />
      </div>

      <div className="app-card-proxy">
        <span className="dot-lg" style={{ background: profile?.color ?? 'var(--border-strong)' }} />
        <ProxySelect value={app.profileId} profiles={profiles} onChange={(id) => void changeProfile(id)} />
      </div>

      {active && stats && (
        <div className="app-card-stats">
          <div>
            <ArrowDown size={14} className="text-green" />
            <b>{formatRate(stats.rateDown)}</b>
          </div>
          <div>
            <ArrowUp size={14} className="text-blue" />
            <b>{formatRate(stats.rateUp)}</b>
          </div>
          <div className="muted">{formatBytes(stats.bytesDown + stats.bytesUp)} total</div>
          <div className="muted">{stats.connections} open</div>
          {runtime?.startedAt && <div className="muted">{formatDuration(Date.now() - runtime.startedAt)}</div>}
        </div>
      )}

      {active && stats?.recentHosts.length ? (
        <div className="host-chips">
          {stats.recentHosts.slice(0, featured ? 8 : 4).map((h) => (
            <span key={h} className="chip">
              {h}
            </span>
          ))}
        </div>
      ) : null}

      {active && <ErrorLine stats={stats} />}

      {(app.kind === 'endpoint' || (active && (app.kind === 'system' || app.kind === 'telegram'))) && (
        <div className="endpoint-row">
          <span className="muted small">Local address</span>
          <code>127.0.0.1:{app.localPort}</code>
          <CopyButton text={`127.0.0.1:${app.localPort}`} />
          <span className="muted small">HTTP & SOCKS5, no password</span>
        </div>
      )}
    </div>
  )
}

function AppEditor({ app, onClose }: { app: AppTarget; onClose: () => void }): ReactNode {
  const { setApps, run, settings, profiles } = useApp()
  const confirm = useConfirm()
  const [draft, setDraft] = useState<AppTarget>(app)
  const [saving, setSaving] = useState(false)
  const isNew = !app.id
  const set = <K extends keyof AppTarget>(k: K, v: AppTarget[K]): void => setDraft((d) => ({ ...d, [k]: v }))

  const canSave = useMemo(() => {
    if (!draft.name.trim()) return false
    if (!draft.builtIn && draft.kind === 'custom' && !draft.exePath) return false
    return true
  }, [draft])

  const browse = async (): Promise<void> => {
    const p = await run(() => api.pickExecutable())
    if (!p) return
    const base = p.split(/[\\/]/).pop() ?? p
    setDraft((d) => ({ ...d, exePath: p, name: d.name || base.replace(/\.(exe|app|bat|cmd|AppImage)$/i, ''), processNames: d.processNames.length ? d.processNames : [] }))
  }

  const save = async (): Promise<void> => {
    setSaving(true)
    const list = await run(() => api.saveApp({ ...draft, id: draft.id || uid(), name: draft.name.trim() }), isNew ? `${draft.name} added` : 'Saved')
    setSaving(false)
    if (list) {
      setApps(list)
      onClose()
    }
  }

  const remove = async (): Promise<void> => {
    if (!(await confirm({ title: `Remove ${app.name}?`, message: 'Its proxy is switched off and it is removed from this list.', confirmLabel: 'Remove', danger: true }))) return
    const list = await run(() => api.deleteApp(app.id), `${app.name} removed`)
    if (list) {
      setApps(list)
      onClose()
    }
  }

  const isWin = settings?.platform === 'win32'

  return (
    <Modal
      title={isNew ? 'Add an application' : `Edit ${app.name}`}
      onClose={onClose}
      footer={
        <>
          {!isNew && !app.builtIn && (
            <Button variant="danger" icon={<Trash2 size={16} />} onClick={() => void remove()} className="mr-auto">
              Remove
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={saving} disabled={!canSave} onClick={() => void save()}>
            {isNew ? 'Add application' : 'Save'}
          </Button>
        </>
      }
    >
      <div className="stack">
        {isNew && (
          <Field label="What do you want to add?">
            <Segmented<AppKind>
              value={draft.kind}
              onChange={(k) => set('kind', k)}
              options={[
                { value: 'custom', label: 'An application' },
                { value: 'endpoint', label: 'A local proxy address' }
              ]}
            />
          </Field>
        )}

        {draft.kind === 'endpoint' && (
          <Callout>
            A local proxy address lets you plug a Proxify proxy into any app with its own proxy settings (anti-detect browsers, bots, games,
            scrapers) without typing credentials. Point the app at <code>127.0.0.1:{draft.localPort || 'port'}</code>.
          </Callout>
        )}

        <Field label="Name">
          <input className="input" value={draft.name} onChange={(e) => set('name', e.target.value)} placeholder={draft.kind === 'endpoint' ? 'e.g. AdsPower profiles' : 'e.g. Discord'} />
        </Field>

        {(draft.kind === 'custom' || draft.kind === 'chromium' || draft.kind === 'firefox') && (
          <Field label="Application" hint={draft.builtIn ? 'Detected automatically. Change it if you use a different install.' : undefined}>
            <div className="row gap-sm">
              <input className="input grow" value={draft.exePath} onChange={(e) => set('exePath', e.target.value)} placeholder={isWin ? 'C:\\Path\\to\\app.exe' : '/path/to/app'} />
              <Button icon={<FolderOpen size={16} />} onClick={() => void browse()}>
                Browse
              </Button>
            </div>
          </Field>
        )}

        {draft.kind !== 'system' && draft.kind !== 'endpoint' && draft.kind !== 'telegram' && (
          <Field
            label="Extra launch options (optional)"
            hint={
              draft.kind === 'custom' ? (
                <>
                  The app is launched with HTTP_PROXY / HTTPS_PROXY / ALL_PROXY set. Many Electron apps (Discord, Slack, VS Code) also accept{' '}
                  <code>--proxy-server={'{proxy}'}</code>. Placeholders: <code>{'{proxy}'}</code> <code>{'{socks}'}</code> <code>{'{host}'}</code> <code>{'{port}'}</code>
                </>
              ) : (
                'Added after the proxy settings, e.g. a start URL.'
              )
            }
          >
            <input className="input mono" value={draft.args} onChange={(e) => set('args', e.target.value)} placeholder={draft.kind === 'custom' ? '--proxy-server={proxy}' : 'https://whatismyipaddress.com'} />
          </Field>
        )}

        {draft.kind === 'custom' && (
          <Field label="Process name (optional)" hint="Used to detect when the app is running. Leave blank to use the file name. Comma-separate several.">
            <input className="input mono" value={draft.processNames.join(', ')} onChange={(e) => set('processNames', e.target.value.split(',').map((s) => s.trim()).filter(Boolean))} placeholder={isWin ? 'Discord.exe' : 'discord'} />
          </Field>
        )}

        {isNew && (
          <Field label="Proxy">
            <select className="input" value={draft.profileId ?? ''} onChange={(e) => set('profileId', e.target.value || null)}>
              <option value="">Choose later</option>
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
        )}

        {!isNew && !LAUNCHABLE.includes(draft.kind) && (
          <Field label="Local port" hint="The 127.0.0.1 port this app's relay listens on. Change it only if another program already uses it.">
            <input className="input mono" type="number" min={1024} max={65535} value={draft.localPort} onChange={(e) => set('localPort', Number(e.target.value))} />
          </Field>
        )}
      </div>
    </Modal>
  )
}
