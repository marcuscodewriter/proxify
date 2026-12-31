import type { AuthProviderId } from '../../src/shared/api.ts'
import { HttpError } from './accounts.ts'
import { esc, page } from './billing/types.ts'

/** What the server needs from an identity provider to find or create a Proxify account. */
export interface OAuthProfile {
  /** Stable, provider-specific user id. Emails can change; this can't. */
  subject: string
  email: string | null
  /** Only true when the provider guarantees the user controls the address. */
  emailVerified: boolean
  name: string
}

export interface OAuthProvider {
  id: AuthProviderId
  name: string
  authUrl(state: string, redirectUri: string): string
  /** `params` are the callback's query string. */
  profile(params: URLSearchParams, redirectUri: string): Promise<OAuthProfile>
}

export interface OAuthConfig {
  google?: { clientId: string; clientSecret: string }
  github?: { clientId: string; clientSecret: string }
}

const NAMES: Record<AuthProviderId, string> = { google: 'Google', github: 'GitHub' }
export const PROVIDER_ORDER: AuthProviderId[] = ['google', 'github']

const fail = (provider: string, detail: string): HttpError => {
  console.error(`${provider} sign-in failed: ${detail}`)
  return new HttpError(502, 'oauth_failed', `${provider} sign-in didn't complete. Please try again.`)
}

async function fetchJson<T>(provider: string, url: string, init: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) })
  const text = await res.text()
  if (!res.ok) throw fail(provider, `${url} responded ${res.status}: ${text.slice(0, 300)}`)
  try {
    return JSON.parse(text) as T
  } catch {
    throw fail(provider, `${url} returned non-JSON`)
  }
}

const form = (fields: Record<string, string>): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
  body: new URLSearchParams(fields).toString()
})

function authorizeUrl(base: string, params: Record<string, string>): string {
  return `${base}?${new URLSearchParams(params)}`
}

/** Returns the authorization code, turning provider-reported errors into customer-facing ones. */
function codeOf(provider: string, params: URLSearchParams): string {
  const err = params.get('error')
  if (err === 'access_denied') throw new HttpError(400, 'oauth_canceled', 'Sign-in was canceled.')
  if (err) throw fail(provider, `callback error ${err}: ${params.get('error_description') ?? ''}`)
  const code = params.get('code')
  if (!code) throw fail(provider, 'callback had no code')
  return code
}

class GoogleProvider implements OAuthProvider {
  readonly id = 'google' as const
  readonly name = NAMES.google
  constructor(private readonly c: { clientId: string; clientSecret: string }) {}

  authUrl(state: string, redirectUri: string): string {
    return authorizeUrl('https://accounts.google.com/o/oauth2/v2/auth', {
      client_id: this.c.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      prompt: 'select_account'
    })
  }

  async profile(params: URLSearchParams, redirectUri: string): Promise<OAuthProfile> {
    const code = codeOf(this.name, params)
    const tok = await fetchJson<{ access_token: string }>(
      this.name,
      'https://oauth2.googleapis.com/token',
      form({ code, client_id: this.c.clientId, client_secret: this.c.clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code' })
    )
    const u = await fetchJson<{ sub: string; email?: string; email_verified?: boolean; name?: string }>(this.name, 'https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tok.access_token}` }
    })
    return { subject: u.sub, email: u.email ?? null, emailVerified: u.email_verified === true, name: u.name ?? '' }
  }
}

class GitHubProvider implements OAuthProvider {
  readonly id = 'github' as const
  readonly name = NAMES.github
  constructor(private readonly c: { clientId: string; clientSecret: string }) {}

  authUrl(state: string, redirectUri: string): string {
    return authorizeUrl('https://github.com/login/oauth/authorize', { client_id: this.c.clientId, redirect_uri: redirectUri, scope: 'read:user user:email', state })
  }

  async profile(params: URLSearchParams, redirectUri: string): Promise<OAuthProfile> {
    const code = codeOf(this.name, params)
    const tok = await fetchJson<{ access_token?: string; error?: string }>(
      this.name,
      'https://github.com/login/oauth/access_token',
      form({ code, client_id: this.c.clientId, client_secret: this.c.clientSecret, redirect_uri: redirectUri })
    )
    if (!tok.access_token) throw fail(this.name, `token error ${tok.error}`)
    const headers = { Authorization: `Bearer ${tok.access_token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'Proxify' }
    const u = await fetchJson<{ id: number; login: string; name: string | null }>(this.name, 'https://api.github.com/user', { headers })
    const emails = await fetchJson<{ email: string; primary: boolean; verified: boolean }[]>(this.name, 'https://api.github.com/user/emails', { headers })
    const primary = emails.find((e) => e.primary && e.verified) ?? emails.find((e) => e.verified)
    return { subject: String(u.id), email: primary?.email ?? null, emailVerified: !!primary, name: u.name ?? u.login }
  }
}

/**
 * Test mode: a local page stands in for the provider's sign-in screen so the flow can be tried without
 * registering apps with Google or GitHub. Never used for providers that have real credentials.
 */
export class SimulatedOAuthProvider implements OAuthProvider {
  readonly name: string
  constructor(
    readonly id: AuthProviderId,
    private readonly publicUrl: string
  ) {
    this.name = NAMES[id]
  }

  authUrl(state: string): string {
    return `${this.publicUrl}/dev/oauth/${this.id}?state=${encodeURIComponent(state)}`
  }

  page(state: string): string {
    return page(
      `Sign in with ${this.name}`,
      `<span class="tag">Test mode: simulated ${esc(this.name)} sign-in</span><h1>Continue with ${esc(this.name)}</h1>
<p>Pick the identity ${esc(this.name)} would return.</p>
<form method="get" action="/v1/oauth/${this.id}/callback" style="text-align:left">
<input type="hidden" name="state" value="${esc(state)}">
<label>Email<br><input name="email" type="email" required value="demo.${this.id}@example.com" style="width:100%;padding:10px;border-radius:10px;border:1px solid #4c3d7a;background:#140e26;color:#fff;margin:6px 0 12px"></label>
<label>Name<br><input name="name" value="Demo User" style="width:100%;padding:10px;border-radius:10px;border:1px solid #4c3d7a;background:#140e26;color:#fff;margin:6px 0 12px"></label>
<label style="display:flex;gap:8px;align-items:center;color:#b8afd1"><input type="checkbox" name="verified" value="1" checked> ${esc(this.name)} says the email is verified</label>
<button>Continue</button></form>
<form method="get" action="/v1/oauth/${this.id}/callback"><input type="hidden" name="state" value="${esc(state)}"><input type="hidden" name="error" value="access_denied"><button class="ghost">Cancel</button></form>`
    )
  }

  async profile(params: URLSearchParams): Promise<OAuthProfile> {
    if (params.get('error')) codeOf(this.name, params)
    const email = (params.get('email') ?? '').trim().toLowerCase()
    return { subject: `sim-${email}`, email: email || null, emailVerified: params.get('verified') === '1', name: params.get('name') ?? '' }
  }
}

/** Real providers for every configured set of credentials; simulated ones for the rest when `simulate` is on. */
export function createOAuthProviders(cfg: OAuthConfig, opts: { simulate: boolean; publicUrl: string }): OAuthProvider[] {
  const real: Partial<Record<AuthProviderId, OAuthProvider>> = {
    google: cfg.google && new GoogleProvider(cfg.google),
    github: cfg.github && new GitHubProvider(cfg.github)
  }
  return PROVIDER_ORDER.flatMap((id) => real[id] ?? (opts.simulate ? [new SimulatedOAuthProvider(id, opts.publicUrl)] : []))
}

/** Reads OAuth credentials from the environment. A provider is enabled only when both its values are set. */
export function oauthConfigFromEnv(env: NodeJS.ProcessEnv): OAuthConfig {
  const pair = (prefix: string): { clientId: string; clientSecret: string } | undefined => {
    const clientId = env[`${prefix}_CLIENT_ID`]
    const clientSecret = env[`${prefix}_CLIENT_SECRET`]
    return clientId && clientSecret ? { clientId, clientSecret } : undefined
  }
  return { google: pair('GOOGLE'), github: pair('GITHUB') }
}
