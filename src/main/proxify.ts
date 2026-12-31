import type {
  Account,
  AuthProviderId,
  AuthProviderInfo,
  AuthResult,
  Catalog,
  CheckoutKind,
  CheckoutStart,
  LocationLevel,
  LocationOption,
  LocationQuery,
  ProxyProfile,
  ProxySpec,
  ServerMeta,
  Upstream,
  UsageReport,
  VerifyResult
} from '../shared/api'

/**
 * Production server, baked in at build time from MAIN_VITE_API_URL (environment or a .env file in the project root).
 * PROXIFY_API_URL overrides it at run time for local development.
 */
const DEFAULT_API_URL = import.meta.env.MAIN_VITE_API_URL || 'https://api.proxifyme.app'
export const API_URL = (process.env['PROXIFY_API_URL'] ?? DEFAULT_API_URL).replace(/\/$/, '')

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string
  ) {
    super(message)
  }
}

export class ProxifyClient {
  constructor(
    private readonly getToken: () => string,
    private readonly onUnauthorized: () => void
  ) {}

  private async request<T>(method: string, path: string, body?: unknown, auth = true): Promise<T> {
    const token = this.getToken()
    if (auth && !token) throw new ApiError('Please sign in.', 401, 'unauthorized')
    let res: Response
    try {
      res = await fetch(API_URL + path, {
        method,
        headers: {
          Accept: 'application/json',
          ...(auth ? { Authorization: `Bearer ${token}` } : {}),
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30_000)
      })
    } catch {
      throw new ApiError("Can't reach Proxify. Check your internet connection and try again.", 0, 'offline')
    }
    const text = await res.text()
    let json: unknown
    try {
      json = text ? JSON.parse(text) : undefined
    } catch {
      json = undefined
    }
    if (!res.ok) {
      const err = (json as { error?: { message?: string; code?: string } } | undefined)?.error
      if (res.status === 401 && auth) this.onUnauthorized()
      throw new ApiError(err?.message ?? `Proxify error (${res.status})`, res.status, err?.code ?? 'error')
    }
    return json as T
  }

  signIn = (email: string, password: string): Promise<AuthResult> => this.request('POST', '/v1/auth/login', { email, password }, false)
  signUp = (name: string, email: string, password: string, acceptTerms: boolean): Promise<AuthResult> =>
    this.request('POST', '/v1/auth/signup', { name, email, password, acceptTerms }, false)
  meta = (): Promise<ServerMeta> => this.request('GET', '/v1/meta', undefined, false)
  acceptTerms = (): Promise<Account> => this.request('POST', '/v1/auth/accept-terms', {})
  signOut = (): Promise<unknown> => this.request('POST', '/v1/auth/logout')
  authProviders = (): Promise<AuthProviderInfo[]> => this.request('GET', '/v1/auth/providers', undefined, false)
  oauthStartUrl = (provider: AuthProviderId, port: number, challenge: string): string =>
    `${API_URL}/v1/oauth/${provider}/start?${new URLSearchParams({ port: String(port), challenge })}`
  oauthExchange = (code: string, verifier: string): Promise<AuthResult> => this.request('POST', '/v1/oauth/exchange', { code, verifier }, false)
  verifyEmail = (code: string): Promise<Account> => this.request('POST', '/v1/auth/verify-email', { code })
  resendVerification = (): Promise<unknown> => this.request('POST', '/v1/auth/resend-verification', {})
  forgotPassword = (email: string): Promise<unknown> => this.request('POST', '/v1/auth/forgot-password', { email }, false)
  resetPassword = (email: string, code: string, password: string): Promise<AuthResult> =>
    this.request('POST', '/v1/auth/reset-password', { email, code, password }, false)

  account = (fresh = false): Promise<Account> => this.request('GET', `/v1/me${fresh ? '?fresh=1' : ''}`)
  plans = (): Promise<Catalog> => this.request('GET', '/v1/plans', undefined, false)
  checkout = (kind: CheckoutKind, id: string): Promise<CheckoutStart> => this.request('POST', '/v1/billing/checkout', { kind, id })
  portal = async (): Promise<string> => (await this.request<{ url: string }>('POST', '/v1/billing/portal')).url
  usage = (period: 'today' | 'hours24'): Promise<UsageReport> =>
    this.request('GET', `/v1/usage?period=${period}&tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`)

  locations = (level: LocationLevel, q: LocationQuery): Promise<LocationOption[]> => {
    const params = new URLSearchParams({ type: q.type })
    for (const k of ['country', 'region', 'city'] as const) if (q[k]) params.set(k, q[k]!)
    return this.request('GET', `/v1/locations/${level}?${params}`)
  }

  profiles = (): Promise<ProxyProfile[]> => this.request('GET', '/v1/profiles')
  putProfile = (p: ProxyProfile): Promise<ProxyProfile> => this.request('PUT', `/v1/profiles/${encodeURIComponent(p.id)}`, p)
  deleteProfile = (id: string): Promise<unknown> => this.request('DELETE', `/v1/profiles/${encodeURIComponent(id)}`)

  upstream = (spec: ProxySpec): Promise<Upstream> => this.request('POST', '/v1/proxy/upstream', spec)
  upstreams = (spec: ProxySpec, sids: string[]): Promise<Upstream[]> => this.request('POST', '/v1/proxy/upstreams', { spec, sids })
  verify = (spec: ProxySpec): Promise<VerifyResult> => this.request('POST', '/v1/proxy/verify', spec)
}

export function specOf(p: ProxyProfile): ProxySpec {
  const { kind, protocol, country, region, city, zip, carrier, ipv4Only, session, ttlSeconds, sid, filter } = p
  return { kind, protocol, country, region, city, zip, carrier, ipv4Only, session, ttlSeconds, sid, filter }
}
