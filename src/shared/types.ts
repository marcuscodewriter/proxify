import type {
  Account,
  AuthProviderId,
  AuthProviderInfo,
  Catalog,
  CheckoutKind,
  CheckoutStart,
  LocationLevel,
  LocationOption,
  LocationQuery,
  ProxyProfile,
  ServerMeta,
  SessionCheck,
  UsageReport,
  VerifyResult
} from './api'

/** One session of a saved proxy, ready to paste into other tools. */
export interface ProxySession {
  sid: string
  /** The session apps on this proxy use right now. */
  active: boolean
  hostPort: string
  url: string
}

export type * from './api'

export type AppKind = 'chromium' | 'firefox' | 'custom' | 'system' | 'endpoint' | 'telegram'

/** Kinds we launch ourselves; each can run several independent instances with their own proxy. */
export const LAUNCHABLE: readonly AppKind[] = ['chromium', 'firefox', 'custom']

/**
 * One independently proxied copy of a launchable app. For browsers this is a separate window with its own
 * profile (cookies, logins, history); windows opened from inside it belong to it and share its proxy.
 */
export interface AppInstance {
  id: string
  name: string
  profileId: string | null
  localPort: number
}

export interface AppTarget {
  id: string
  name: string
  kind: AppKind
  /** Absolute executable path for launchable apps. */
  exePath: string
  /** Extra launch arguments. Supports {proxy}, {host}, {port}, {socks} placeholders. */
  args: string
  /** Process names used to detect whether the app is already running. */
  processNames: string[]
  builtIn: boolean
  /** Proxy and relay port for system, endpoint and Telegram targets. Launchable apps use `instances`. */
  profileId: string | null
  localPort: number
  /** Persisted intent for non-process targets (system proxy, endpoints) so they resume on start. */
  enabled: boolean
  /** Launchable apps only; always at least one. */
  instances: AppInstance[]
}

export interface RelayStats {
  bytesUp: number
  bytesDown: number
  rateUp: number
  rateDown: number
  connections: number
  totalConnections: number
  errors: number
  lastError: string | null
  lastErrorAt: number | null
  /** True when every connection fails (credentials, gateway down); false for a single unreachable site. */
  lastErrorFatal: boolean
  recentHosts: string[]
}

export interface InstanceRuntime {
  instanceId: string
  active: boolean
  pid: number | null
  startedAt: number | null
  stats: RelayStats | null
}

export interface AppRuntime {
  appId: string
  /** True when the app, or any of its instances, is proxied. */
  active: boolean
  /** App process is running but not through a proxy we control. */
  runningUnproxied: boolean
  pid: number | null
  startedAt: number | null
  /** Combined across instances for launchable apps. */
  stats: RelayStats | null
  instances: Record<string, InstanceRuntime>
}

export interface Settings {
  signedIn: boolean
  email: string | null
  /** Whether the sign-in token is protected by the OS keychain. */
  sessionEncrypted: boolean
  minimizeToTray: boolean
  launchAtLogin: boolean
  autoUpdate: boolean
  dataDir: string
  platform: NodeJS.Platform
  version: string
}

export type UpdatePhase = 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'latest' | 'error'

export interface UpdateStatus {
  /** False for development runs, the Windows portable build and Linux .deb installs. */
  supported: boolean
  /** Why updates aren't supported here, shown instead of the update controls. */
  unsupportedReason: string | null
  phase: UpdatePhase
  /** The version being offered, once known. */
  version: string | null
  /** 0-100 while downloading. */
  percent: number
  error: string | null
  checkedAt: number | null
}

export interface AppState {
  settings: Settings
  profiles: ProxyProfile[]
  apps: AppTarget[]
  runtime: Record<string, AppRuntime>
}

export interface ProxyTestResult {
  ok: boolean
  ip?: string
  city?: string
  region?: string
  country?: string
  org?: string
  latencyMs?: number
  error?: string
}

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: string }

/** Every method the renderer can invoke on the main process. */
export interface MainApi {
  getState(): AppState
  signIn(email: string, password: string): AppState
  /** `acceptTerms` must be true; the server records when the Terms were accepted. */
  signUp(name: string, email: string, password: string, acceptTerms: boolean): AppState
  signOut(): AppState
  /** Terms and Privacy links; null when the server can't be reached. */
  meta(): ServerMeta | null
  /** Accepts the current Terms of Service after they changed. */
  acceptTerms(): Account
  /** Sign-in options the server offers besides email and password. Empty when offline. */
  authProviders(): AuthProviderInfo[]
  /** Signs in through the provider in the system browser; resolves once the browser comes back. */
  oauthSignIn(provider: AuthProviderId): AppState
  cancelOAuth(): void
  verifyEmail(code: string): Account
  resendVerification(): void
  /** Emails a reset code if the address has an account; succeeds either way. */
  forgotPassword(email: string): void
  /** Sets a new password with an emailed code and signs in. */
  resetPassword(email: string, code: string, password: string): AppState
  updateSettings(patch: Partial<Pick<Settings, 'minimizeToTray' | 'launchAtLogin' | 'autoUpdate'>>): Settings
  updateStatus(): UpdateStatus
  checkForUpdates(): UpdateStatus
  /** Starts downloading an available update when automatic downloads are off. */
  downloadUpdate(): void
  /** Stops the proxies cleanly, then restarts into the downloaded update. */
  installUpdate(): void
  openExternal(url: string): void
  copyText(text: string): void
  pickExecutable(): string | null

  account(fresh?: boolean): Account
  plans(): Catalog
  /** Opens checkout in the browser and returns the session so the UI can wait for it. */
  checkout(kind: CheckoutKind, id: string): CheckoutStart
  openBillingPortal(): void
  usage(period: 'today' | 'hours24'): UsageReport
  locations(level: LocationLevel, query: LocationQuery): LocationOption[]

  syncProfiles(): ProxyProfile[]
  saveProfile(profile: ProxyProfile): ProxyProfile[]
  deleteProfile(id: string): ProxyProfile[]
  rotateSession(id: string): ProxyProfile[]
  testProfile(id: string): ProxyTestResult
  verifyProfile(id: string): VerifyResult
  profileStrings(id: string): { hostPort: string; url: string }
  /** Every session of a sticky proxy, the active one first. */
  profileSessions(id: string): ProxySession[]
  addSessions(id: string, count: number): ProxyProfile[]
  /** The active session can't be removed. */
  removeSessions(id: string, sids: string[]): ProxyProfile[]
  /** Switches the proxy to another session; running apps reconnect on its IP straight away. */
  useSession(id: string, sid: string): ProxyProfile[]
  /** Looks the session's exit IP up on whoer.to, including whether Spamhaus lists it. */
  checkSession(id: string, sid: string): SessionCheck

  saveApp(app: AppTarget): AppTarget[]
  deleteApp(id: string): AppTarget[]
  rescanApps(): AppTarget[]
  /** `instanceId` picks one window of a launchable app; without it every instance is affected. */
  enableApp(id: string, instanceId?: string): AppRuntime
  disableApp(id: string, instanceId?: string): AppRuntime
  addInstance(appId: string, profileId: string | null): AppTarget[]
  removeInstance(appId: string, instanceId: string): AppTarget[]
  updateInstance(appId: string, instance: AppInstance): AppTarget[]
}

export type MainApiAsync = {
  [K in keyof MainApi]: (...args: Parameters<MainApi[K]>) => Promise<ReturnType<MainApi[K]>>
}
