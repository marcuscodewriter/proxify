import { app as electronApp, shell } from 'electron'
import type { ChildProcess } from 'node:child_process'
import path from 'node:path'
import type { Upstream } from '../shared/proxyString'
import type { AppInstance, AppRuntime, AppTarget, InstanceRuntime, ProxyProfile, RelayStats } from '../shared/types'
import { isAppRunning, isLaunchable, killProcessTree, launchApp, runningProcessNames } from './apps'
import { ApiError, specOf, type ProxifyClient } from './proxify'
import { Relay } from './relay'
import { store } from './store'
import { backupSystemProxy, currentSystemProxyPort, enableSystemProxy, restoreSystemProxy } from './systemProxy'

/** Connection details are reused this long; after that they are refreshed, falling back to the cache when offline. */
const UPSTREAM_FRESH_MS = 10 * 60_000
/** Apps whose launcher hands off to another process get this long before we treat them as closed. */
const LAUNCH_GRACE_MS = 15_000

interface Session {
  appId: string
  /** Set for launchable apps; system, endpoint and Telegram targets have a single session. */
  instanceId: string | null
  relay: Relay
  child: ChildProcess | null
  pid: number | null
  startedAt: number
  childExited: boolean
}

/** What a session points at: the proxy it should use and the port its relay listens on. */
interface Target {
  app: AppTarget
  instance: AppInstance | null
  profileId: string | null
  port: number
  label: string
}

const keyOf = (appId: string, instanceId: string | null): string => (instanceId ? `${appId}#${instanceId}` : appId)

function combineStats(list: RelayStats[]): RelayStats | null {
  if (!list.length) return null
  if (list.length === 1) return { ...list[0], recentHosts: [...list[0].recentHosts] }
  const latest = list.reduce((a, b) => ((b.lastErrorAt ?? 0) > (a.lastErrorAt ?? 0) ? b : a))
  const hosts: string[] = []
  for (const s of list) for (const h of s.recentHosts) if (!hosts.includes(h)) hosts.push(h)
  const sum = (k: 'bytesUp' | 'bytesDown' | 'rateUp' | 'rateDown' | 'connections' | 'totalConnections' | 'errors'): number => list.reduce((n, s) => n + s[k], 0)
  return {
    bytesUp: sum('bytesUp'),
    bytesDown: sum('bytesDown'),
    rateUp: sum('rateUp'),
    rateDown: sum('rateDown'),
    connections: sum('connections'),
    totalConnections: sum('totalConnections'),
    errors: sum('errors'),
    lastError: latest.lastError,
    lastErrorAt: latest.lastErrorAt,
    lastErrorFatal: latest.lastErrorFatal,
    recentHosts: hosts.slice(0, 20)
  }
}

export class Manager {
  private sessions = new Map<string, Session>()
  private running = new Set<string>()
  private upstreams = new Map<string, { at: number; upstream: Upstream }>()
  private ticker: NodeJS.Timeout | null = null
  private procTicker: NodeJS.Timeout | null = null

  constructor(
    private readonly api: ProxifyClient,
    private readonly onChange: (runtime: Record<string, AppRuntime>) => void
  ) {}

  invalidateCredentials(): void {
    this.upstreams.clear()
  }

  async upstreamFor(p: ProxyProfile): Promise<Upstream> {
    const key = JSON.stringify(specOf(p))
    const hit = this.upstreams.get(key)
    if (hit && Date.now() - hit.at < UPSTREAM_FRESH_MS) return hit.upstream
    try {
      const upstream = await this.api.upstream(specOf(p))
      this.upstreams.set(key, { at: Date.now(), upstream })
      return upstream
    } catch (e) {
      // Keep already-working proxies alive through short outages, but never past a plan problem.
      if (hit && e instanceof ApiError && e.code === 'offline') return hit.upstream
      throw e
    }
  }

  private target(appId: string, instanceId: string | null): Target {
    const app = store.apps.find((a) => a.id === appId)
    if (!app) throw new Error('Unknown application')
    if (!isLaunchable(app.kind)) return { app, instance: null, profileId: app.profileId, port: app.localPort, label: app.name }
    const instance = app.instances.find((i) => i.id === instanceId)
    if (!instance) throw new Error(`That ${app.name} window no longer exists.`)
    return { app, instance, profileId: instance.profileId, port: instance.localPort, label: app.instances.length > 1 ? `${app.name} (${instance.name})` : app.name }
  }

  private profileOf(t: Target): ProxyProfile {
    const profile = store.profiles.find((p) => p.id === t.profileId)
    if (!profile) throw new Error(`Choose a proxy for ${t.label} first.`)
    return profile
  }

  /** Re-fetches connection details for every running relay, e.g. after a plan change. */
  async refreshAll(): Promise<void> {
    this.invalidateCredentials()
    for (const s of this.sessions.values()) {
      try {
        s.relay.setUpstream(await this.upstreamFor(this.profileOf(this.target(s.appId, s.instanceId))))
      } catch {
        /* keep the current upstream */
      }
    }
  }

  /** Stops every proxy; used when signing out since the credentials belong to the account. */
  async stopAll(): Promise<void> {
    for (const s of [...this.sessions.values()]) await this.disable(s.appId, s.instanceId ?? undefined).catch(() => undefined)
    this.invalidateCredentials()
  }

  runtime(): Record<string, AppRuntime> {
    const out: Record<string, AppRuntime> = {}
    for (const app of store.apps) {
      const own = [...this.sessions.values()].filter((s) => s.appId === app.id)
      const instances: Record<string, InstanceRuntime> = {}
      for (const inst of app.instances ?? []) {
        const s = this.sessions.get(keyOf(app.id, inst.id))
        instances[inst.id] = {
          instanceId: inst.id,
          active: !!s,
          pid: s?.pid ?? null,
          startedAt: s?.startedAt ?? null,
          stats: s ? { ...s.relay.stats, recentHosts: [...s.relay.stats.recentHosts] } : null
        }
      }
      const running = this.running.has(app.id)
      out[app.id] = {
        appId: app.id,
        active: own.length > 0,
        runningUnproxied: !own.length && running && app.kind !== 'system' && app.kind !== 'endpoint',
        pid: own[0]?.pid ?? null,
        startedAt: own.length ? Math.min(...own.map((s) => s.startedAt)) : null,
        stats: combineStats(own.map((s) => s.relay.stats)),
        instances
      }
    }
    return out
  }

  private emit(): void {
    this.onChange(this.runtime())
  }

  start(): void {
    this.ticker = setInterval(() => {
      if (!this.sessions.size) return
      for (const s of this.sessions.values()) s.relay.sample()
      this.emit()
    }, 1000)
    const poll = async (): Promise<void> => {
      const names = await runningProcessNames()
      const next = new Set(store.apps.filter((a) => isAppRunning(a, names)).map((a) => a.id))
      for (const [key, s] of this.sessions) {
        const app = store.apps.find((a) => a.id === s.appId)
        if (!app || app.kind !== 'custom' || !s.childExited) continue
        if (Date.now() - s.startedAt < LAUNCH_GRACE_MS) continue
        if (!app.processNames.length || !next.has(app.id)) await this.stopSession(key)
      }
      const changed = next.size !== this.running.size || [...next].some((id) => !this.running.has(id))
      this.running = next
      if (changed) this.emit()
    }
    void poll()
    this.procTicker = setInterval(() => void poll(), 4000)
  }

  /** Re-applies persisted state after launch: resumes endpoints/system proxy, and repairs a stale OS proxy. */
  async restore(): Promise<string[]> {
    const problems: string[] = []
    const system = store.apps.find((a) => a.kind === 'system')
    const port = await currentSystemProxyPort()
    if (system && port === system.localPort && !system.enabled) {
      await restoreSystemProxy(store.systemProxyBackup).catch(() => undefined)
    }
    for (const app of store.apps) {
      if (!app.enabled || !['system', 'endpoint', 'telegram'].includes(app.kind)) continue
      try {
        await this.enable(app.id, undefined, true)
      } catch (e) {
        problems.push(`${app.name}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    return problems
  }

  private setEnabled(id: string, enabled: boolean): void {
    store.apps = store.apps.map((a) => (a.id === id ? { ...a, enabled } : a))
  }

  /** For launchable apps without an instance id, starts the first window. */
  async enable(appId: string, instanceId?: string, resuming = false): Promise<AppRuntime> {
    const app = store.apps.find((a) => a.id === appId)
    if (!app) throw new Error('Unknown application')
    const instId = isLaunchable(app.kind) ? (instanceId ?? app.instances[0]?.id ?? null) : null
    const key = keyOf(appId, instId)
    if (this.sessions.has(key)) return this.runtime()[appId]

    const t = this.target(appId, instId)
    const relay = new Relay(await this.upstreamFor(this.profileOf(t)), t.port)
    await relay.start()
    const session: Session = { appId, instanceId: instId, relay, child: null, pid: null, startedAt: Date.now(), childExited: false }
    try {
      if (app.kind === 'system') {
        if ((await currentSystemProxyPort()) !== app.localPort) store.systemProxyBackup = await backupSystemProxy()
        await enableSystemProxy(app.localPort)
        this.setEnabled(appId, true)
      } else if (app.kind === 'endpoint') {
        this.setEnabled(appId, true)
      } else if (app.kind === 'telegram') {
        if (!resuming) await shell.openExternal(`tg://socks?server=127.0.0.1&port=${app.localPort}`)
        this.setEnabled(appId, true)
      } else {
        const child = launchApp(app, t.instance!, path.join(electronApp.getPath('userData'), 'app-profiles'))
        session.child = child
        session.pid = child.pid ?? null
        child.once('error', () => {
          session.childExited = true
        })
        child.once('exit', () => {
          session.childExited = true
          if (app.kind !== 'custom' || !app.processNames.length) void this.stopSession(key)
        })
      }
    } catch (e) {
      await relay.stop()
      throw e
    }
    this.sessions.set(key, session)
    this.emit()
    return this.runtime()[appId]
  }

  private async stopSession(key: string): Promise<void> {
    const s = this.sessions.get(key)
    if (!s) return
    this.sessions.delete(key)
    await s.relay.stop()
    this.emit()
  }

  /** Without an instance id, stops every window of the app. */
  async disable(appId: string, instanceId?: string, closeApp = true): Promise<AppRuntime> {
    const app = store.apps.find((a) => a.id === appId)
    if (!app) throw new Error('Unknown application')
    if (app.kind === 'system') await restoreSystemProxy(store.systemProxyBackup)
    if (['system', 'endpoint', 'telegram'].includes(app.kind)) this.setEnabled(appId, false)
    for (const [key, s] of [...this.sessions]) {
      if (s.appId !== appId || (instanceId && s.instanceId !== instanceId)) continue
      if (s.pid && closeApp && !s.childExited) await killProcessTree(s.pid)
      await this.stopSession(key)
    }
    return this.runtime()[appId]
  }

  /** Pushes new upstream settings into running relays after a profile changes. */
  async refreshProfile(profileId: string): Promise<void> {
    const profile = store.profiles.find((p) => p.id === profileId)
    for (const s of [...this.sessions.values()]) {
      let t: Target
      try {
        t = this.target(s.appId, s.instanceId)
      } catch {
        continue
      }
      if (t.profileId !== profileId) continue
      if (!profile) await this.disable(s.appId, s.instanceId ?? undefined)
      else s.relay.setUpstream(await this.upstreamFor(profile))
    }
  }

  /** Applies an edited app or window to its running sessions: new proxy, new port, or removed window. */
  async refreshApp(app: AppTarget): Promise<void> {
    for (const s of [...this.sessions.values()]) {
      if (s.appId !== app.id) continue
      let t: Target
      try {
        t = this.target(s.appId, s.instanceId)
      } catch {
        await this.disable(s.appId, s.instanceId ?? undefined)
        continue
      }
      if (!t.profileId) {
        await this.disable(s.appId, s.instanceId ?? undefined)
      } else if (s.relay.port !== t.port) {
        // A launched app has the old port baked into its command line, so it has to be restarted too.
        await this.disable(s.appId, s.instanceId ?? undefined, !!s.instanceId)
        await this.enable(s.appId, s.instanceId ?? undefined)
      } else {
        s.relay.setUpstream(await this.upstreamFor(this.profileOf(t)))
      }
    }
    this.emit()
  }

  activeCount(): number {
    return this.sessions.size
  }

  /** On quit: restore the OS proxy (but remember intent) and stop all relays. */
  async shutdown(): Promise<void> {
    if (this.ticker) clearInterval(this.ticker)
    if (this.procTicker) clearInterval(this.procTicker)
    const system = store.apps.find((a) => a.kind === 'system')
    if (system && this.sessions.has(system.id)) await restoreSystemProxy(store.systemProxyBackup).catch(() => undefined)
    for (const [key, s] of this.sessions) {
      if (s.pid && !s.childExited) await killProcessTree(s.pid)
      this.sessions.delete(key)
      await s.relay.stop()
    }
  }
}
