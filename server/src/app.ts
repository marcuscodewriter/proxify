import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import type { AuthResult, CheckoutKind, LocationLevel, LocationQuery, ProxyKind, ServerMeta } from '../../src/shared/api.ts'
import { Accounts, DEFAULT_TERMS_VERSION, HttpError } from './accounts.ts'
import { hashPassword, RateLimiter, verifyPassword } from './auth.ts'
import type { Backups } from './backup.ts'
import { DevBilling } from './billing/dev.ts'
import { StripeBilling } from './billing/stripe.ts'
import { page, type Billing } from './billing/types.ts'
import { EmailCodes } from './codes.ts'
import { NO_PASSWORD, type Db, type UserRow } from './db.ts'
import type { Mailer } from './mail.ts'
import { SimulatedOAuthProvider, type OAuthProvider } from './oauth.ts'
import { SocialSignIn, suspended } from './social.ts'
import { GB, type PlanCatalog } from './plans.ts'
import type { Site } from './site.ts'
import type { ProxyProvider } from './providers/types.ts'
import { ProviderError } from './providers/types.ts'
import { LEVELS, parseCode, parseCredentials, parseEmail, parsePassword, parseProfile, parseSids, parseSpec } from './validate.ts'

const SESSION_TTL_MS = 90 * 86400_000
const MAX_BODY = 256 * 1024
const MAX_PROFILES = 200

export interface AppDeps {
  db: Db
  provider: ProxyProvider
  catalog: PlanCatalog
  billing: { mode: 'dev' } | { mode: 'stripe'; secretKey: string; webhookSecret: string }
  mailer: Mailer
  /** "Continue with …" sign-in options, in display order. */
  oauthProviders?: OAuthProvider[]
  publicUrl: string
  adminToken: string
  /** Number of reverse proxies in front of the server; see Config.trustProxy. */
  trustProxy?: number
  /** The download website, served for paths the API doesn't handle. */
  site?: Site
  /** Where installers and update files live; /v1/updates/<file> redirects there for the app's auto-updater. */
  downloadsUrl?: string
  /** Base URL of the website with the Terms and Privacy pages. Defaults to publicUrl. */
  websiteUrl?: string
  termsVersion?: string
  backups?: Backups
}

const ADMIN_DIR = path.join(import.meta.dirname, 'admin')
const ADMIN_FILES: Record<string, { file: string; type: string }> = {
  '/admin': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/admin/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' }
}
const ADMIN_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY'
}

function safeEqual(a: string, b: string): boolean {
  const x = crypto.createHash('sha256').update(a).digest()
  const y = crypto.createHash('sha256').update(b).digest()
  return crypto.timingSafeEqual(x, y)
}

/** What the admin page shows for one customer. */
function adminUser(u: UserRow, catalog: PlanCatalog): Record<string, unknown> {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    emailVerified: !!u.email_verified,
    hasPassword: u.password_hash !== NO_PASSWORD,
    createdAt: u.created_at,
    planId: u.plan_id,
    planName: catalog.plan(u.plan_id)?.name ?? null,
    planStatus: u.plan_status,
    periodEnd: u.period_end,
    cancelAtPeriodEnd: !!u.cancel_at_period_end,
    trafficLimit: u.traffic_limit,
    paygBytes: u.payg_bytes,
    proxyUsername: u.proxy_username,
    stripeCustomerId: u.stripe_customer_id,
    stripeSubscriptionId: u.stripe_subscription_id,
    termsVersion: u.terms_version,
    termsAcceptedAt: u.terms_accepted_at,
    bannedAt: u.banned_at,
    banReason: u.ban_reason
  }
}

/**
 * Each trusted proxy appends the address it saw to X-Forwarded-For, so with N proxies the client is the
 * Nth entry from the end. Entries before that come from the client and can be forged.
 */
function clientIp(req: http.IncomingMessage, hops: number): string {
  const fwd = req.headers['x-forwarded-for']
  if (hops > 0 && typeof fwd === 'string' && fwd.trim()) {
    const list = fwd.split(',').map((s) => s.trim())
    return list[Math.max(0, list.length - hops)]
  }
  return req.socket.remoteAddress ?? ''
}

interface Ctx {
  req: http.IncomingMessage
  params: string[]
  query: URLSearchParams
  raw: Buffer
  body: unknown
  ip: string
  token: string | null
  user: () => UserRow
}

type Result =
  | { json: unknown; status?: number }
  | { html: string; status?: number }
  | { redirect: string }
  | { body: Buffer; type: string; headers: Record<string, string> }
type Handler = (ctx: Ctx) => Promise<Result> | Result

export function createApp(deps: AppDeps): http.Server {
  const { db, provider, catalog } = deps
  const termsVersion = deps.termsVersion ?? DEFAULT_TERMS_VERSION
  const websiteUrl = (deps.websiteUrl || deps.publicUrl).replace(/\/$/, '')
  const accounts = new Accounts(db, provider, catalog, termsVersion)
  const billing: Billing =
    deps.billing.mode === 'stripe'
      ? new StripeBilling(db, accounts, deps.billing.secretKey, deps.billing.webhookSecret, deps.publicUrl)
      : new DevBilling(db, accounts, deps.publicUrl)
  const codes = new EmailCodes(db, deps.mailer)
  const social = new SocialSignIn(db, deps.oauthProviders ?? [], codes, deps.publicUrl, termsVersion)
  /** Counts only failed admin attempts, so a wrong token can't be guessed at speed. */
  const adminLimiter = new RateLimiter(10, 10 * 60_000)
  const authLimiter = new RateLimiter(20, 10 * 60_000)
  /** Requests that send email, so one address can't be used to spam inboxes. */
  const mailLimiter = new RateLimiter(10, 10 * 60_000)
  /** Starting a provider sign-in can't guess anything; this only stops floods of half-finished sign-ins. */
  const oauthLimiter = new RateLimiter(60, 10 * 60_000)
  const limit = (limiter: RateLimiter, ip: string): void => {
    if (!limiter.allow(ip)) throw new HttpError(429, 'rate_limited', 'Too many attempts. Try again in a few minutes.')
  }

  const routes: [string, RegExp, Handler][] = []
  const route = (method: string, path: string, h: Handler): void => {
    routes.push([method, new RegExp(`^${path.replace(/:\w+/g, '([^/]+)')}$`), h])
  }

  const session = async (user: UserRow): Promise<AuthResult> => {
    if (user.banned_at) throw suspended()
    return { token: db.createSession(user.id, SESSION_TTL_MS), account: await accounts.toAccount(user) }
  }
  const verified = (c: Ctx): UserRow => {
    const user = c.user()
    if (!user.email_verified) throw new HttpError(403, 'email_unverified', 'Verify your email address first.')
    return user
  }
  const mailFailed = (e: unknown): HttpError => {
    console.error('Sending email failed:', e)
    return new HttpError(502, 'mail_failed', "We couldn't send the email right now. Try again in a minute.")
  }

  // ---- auth ----
  route('POST', '/v1/auth/signup', async (c) => {
    limit(authLimiter, c.ip)
    const { email, password, name } = parseCredentials(c.body)
    if ((c.body as { acceptTerms?: unknown }).acceptTerms !== true) {
      throw new HttpError(400, 'terms_required', 'Please accept the Terms of Service and Privacy Policy to create an account.')
    }
    if (db.userByEmail(email)) throw new HttpError(409, 'email_taken', 'An account with this email already exists. Sign in instead.')
    const user = db.createUser({ email, name, passwordHash: await hashPassword(password), termsVersion })
    // The account exists either way; if the email fails the app offers "Resend code".
    await codes.issue(user, 'verify').catch((e) => console.error('Sending verification email failed:', e))
    return { json: await session(user), status: 201 }
  })
  route('POST', '/v1/auth/login', async (c) => {
    limit(authLimiter, c.ip)
    const o = (c.body ?? {}) as { email?: unknown; password?: unknown }
    const user = typeof o.email === 'string' ? db.userByEmail(o.email.trim().toLowerCase()) : undefined
    const ok = user && typeof o.password === 'string' && (await verifyPassword(o.password, user.password_hash))
    if (!ok) throw new HttpError(401, 'invalid_login', 'Email or password is incorrect.')
    return { json: await session(user) }
  })
  route('POST', '/v1/auth/logout', (c) => {
    if (c.token) db.deleteSession(c.token)
    return { json: { ok: true } }
  })
  route('POST', '/v1/auth/accept-terms', async (c) => {
    const user = c.user()
    const updated = db.updateUser(user.id, { terms_accepted_at: Date.now(), terms_version: termsVersion })
    return { json: await accounts.toAccount(updated) }
  })
  route('GET', '/v1/meta', (): { json: ServerMeta } => ({
    json: { termsVersion, termsUrl: `${websiteUrl}/terms`, privacyUrl: `${websiteUrl}/privacy`, websiteUrl }
  }))
  route('POST', '/v1/auth/verify-email', async (c) => {
    limit(authLimiter, c.ip)
    const user = c.user()
    if (!user.email_verified) {
      codes.check(user, 'verify', parseCode((c.body as { code?: unknown } | undefined)?.code))
      db.updateUser(user.id, { email_verified: 1 })
    }
    return { json: await accounts.toAccount(db.userById(user.id)!) }
  })
  route('POST', '/v1/auth/resend-verification', async (c) => {
    limit(mailLimiter, c.ip)
    const user = c.user()
    if (user.email_verified) return { json: { ok: true } }
    const r = await codes.issue(user, 'verify').catch((e) => {
      throw mailFailed(e)
    })
    if (!r.sent && r.reason === 'cooldown') throw new HttpError(429, 'cooldown', `A code was just sent. You can request another in ${r.retryInSec} seconds.`)
    if (!r.sent) throw new HttpError(429, 'daily_limit', "You've requested too many codes today. Check your spam folder, or try again tomorrow.")
    return { json: { ok: true } }
  })
  // Always answers the same way so nobody can probe which emails have accounts.
  route('POST', '/v1/auth/forgot-password', async (c) => {
    limit(mailLimiter, c.ip)
    const user = db.userByEmail(parseEmail((c.body as { email?: unknown } | undefined)?.email))
    if (user) await codes.issue(user, 'reset').catch((e) => console.error('Sending reset email failed:', e))
    return { json: { ok: true } }
  })
  route('POST', '/v1/auth/reset-password', async (c) => {
    limit(authLimiter, c.ip)
    const o = (c.body ?? {}) as { email?: unknown; code?: unknown; password?: unknown }
    const code = parseCode(o.code)
    const password = parsePassword(o.password)
    const user = db.userByEmail(parseEmail(o.email))
    if (!user) throw new HttpError(400, 'invalid_code', 'That code is incorrect or has expired. Check the latest email or request a new code.')
    codes.check(user, 'reset', code)
    // A new password signs out every device; receiving the code also proves the email address.
    db.deleteSessionsForUser(user.id)
    db.deleteEmailCode(user.id, 'verify')
    const updated = db.updateUser(user.id, { password_hash: await hashPassword(password), email_verified: 1 })
    return { json: await session(updated) }
  })

  // ---- sign in with Google or GitHub ----
  route('GET', '/v1/auth/providers', () => ({ json: social.list() }))
  route('GET', '/v1/oauth/:provider/start', (c) => {
    limit(oauthLimiter, c.ip)
    return { redirect: social.start(c.params[0], c.query) }
  })
  route('GET', '/v1/oauth/:provider/callback', (c) => social.callback(c.params[0], c.query))
  route('POST', '/v1/oauth/exchange', async (c) => {
    return { json: await session(social.exchange(c.body)) }
  })
  route('GET', '/dev/oauth/:provider', (c) => {
    const p = social.provider(c.params[0])
    if (!(p instanceof SimulatedOAuthProvider)) throw new HttpError(404, 'not_found', 'Not found')
    return { html: p.page(c.query.get('state') ?? '') }
  })

  // ---- account & billing ----
  route('GET', '/v1/me', async (c) => ({ json: await accounts.toAccount(c.user(), c.query.get('fresh') === '1') }))
  route('GET', '/v1/plans', () => ({ json: catalog.catalog }))
  route('POST', '/v1/billing/checkout', async (c) => {
    const o = (c.body ?? {}) as { kind?: string; id?: string }
    const kind: CheckoutKind = o.kind === 'addon' || o.kind === 'payg' ? o.kind : 'plan'
    const id = String(o.id ?? '')
    if (!catalog.item(kind, id)) throw new HttpError(400, 'invalid_request', 'Unknown plan')
    const user = verified(c)
    if (kind === 'addon' && !['active', 'past_due'].includes(user.plan_status)) throw new HttpError(400, 'no_plan', 'Traffic boosts need an active plan.')
    return { json: await billing.startCheckout(user, { kind, id }) }
  })
  route('POST', '/v1/billing/portal', async (c) => ({ json: { url: await billing.portal(c.user()) } }))
  route('GET', '/v1/usage', async (c) => {
    const user = c.user()
    if (!user.proxy_username) return { json: { labels: [], data: [], domains: [] } }
    const period = c.query.get('period') === 'today' ? 'today' : 'hours24'
    const tz = c.query.get('tz') ?? 'UTC'
    return { json: await provider.usage(user.proxy_username, period, /^[A-Za-z_/+-]{1,64}$/.test(tz) ? tz : 'UTC') }
  })

  // ---- proxies ----
  route('GET', '/v1/locations/:level', async (c) => {
    c.user()
    const level = c.params[0] as LocationLevel
    if (!LEVELS.includes(level)) throw new HttpError(404, 'not_found', 'Not found')
    const type: ProxyKind = c.query.get('type') === 'mobile' ? 'mobile' : 'residential'
    const clean = (k: string): string | undefined => c.query.get(k)?.replace(/[^a-z0-9_]/gi, '').slice(0, 64) || undefined
    const q: LocationQuery = { type, country: clean('country'), region: clean('region'), city: clean('city') }
    return { json: await provider.locations(level, q) }
  })
  route('GET', '/v1/profiles', (c) => ({ json: db.profiles(c.user().id) }))
  route('PUT', '/v1/profiles/:id', (c) => {
    const user = c.user()
    const id = decodeURIComponent(c.params[0])
    if (!/^[\w-]{1,64}$/.test(id)) throw new HttpError(400, 'invalid_request', 'Invalid proxy id')
    if (!db.profile(user.id, id) && db.countProfiles(user.id) >= MAX_PROFILES) throw new HttpError(400, 'limit', `You can save up to ${MAX_PROFILES} proxies.`)
    const p = parseProfile(c.body, id)
    db.putProfile(user.id, p)
    return { json: p }
  })
  route('DELETE', '/v1/profiles/:id', (c) => {
    db.deleteProfile(c.user().id, decodeURIComponent(c.params[0]))
    return { json: { ok: true } }
  })
  route('POST', '/v1/proxy/upstream', async (c) => {
    const user = c.user()
    return { json: provider.upstream(await accounts.credentials(user), parseSpec(c.body)) }
  })
  route('POST', '/v1/proxy/upstreams', async (c) => {
    const user = c.user()
    const o = (c.body ?? {}) as { spec?: unknown; sids?: unknown }
    const spec = parseSpec(o.spec)
    const creds = await accounts.credentials(user)
    return { json: parseSids(o.sids).map((sid) => provider.upstream(creds, { ...spec, sid })) }
  })
  route('POST', '/v1/proxy/verify', async (c) => {
    const user = c.user()
    return { json: await provider.verify(await accounts.credentials(user), parseSpec(c.body)) }
  })

  // ---- payment processor callbacks & pages ----
  route('POST', '/v1/stripe/webhook', async (c) => {
    if (!(billing instanceof StripeBilling)) throw new HttpError(404, 'not_found', 'Not found')
    if (!billing.verifySignature(c.raw, c.req.headers['stripe-signature'] as string | undefined)) throw new HttpError(400, 'bad_signature', 'Invalid signature')
    await billing.handleEvent(JSON.parse(c.raw.toString('utf8')))
    return { json: { received: true } }
  })
  route('GET', '/billing/done', (c) => {
    const status = c.query.get('status')
    return status === 'cancel'
      ? { html: page('Checkout canceled', '<h1>Checkout canceled</h1><p>No payment was taken. You can return to Proxify.</p>') }
      : { html: page('All set', '<h1>All set</h1><p>Your account is updated. You can close this tab and return to Proxify.</p>') }
  })
  if (billing instanceof DevBilling) {
    route('GET', '/dev/checkout/:id', (c) => ({ html: billing.checkoutPage(c.params[0]) }))
    route('POST', '/dev/checkout/:id/confirm', async (c) => ({ html: await billing.confirm(c.params[0]) }))
    route('GET', '/dev/portal/:id', (c) => ({ html: billing.portalPage(c.params[0]) }))
    route('POST', '/dev/portal/:id/(renew|cancel)', async (c) => ({ html: await billing.portalAction(c.params[0], c.params[1] as 'renew' | 'cancel') }))
  }

  // ---- desktop app updates ----
  // The app's updater reads latest.yml and the installers from here, so moving the downloads only
  // needs DOWNLOADS_URL changed on the server; no app rebuild.
  route('GET', '/v1/updates/:file', (c) => {
    const file = decodeURIComponent(c.params[0])
    if (!deps.downloadsUrl || !/^[\w.-]+$/.test(file)) throw new HttpError(404, 'not_found', 'No updates are published yet.')
    return { redirect: deps.downloadsUrl + encodeURIComponent(file) }
  })

  // ---- operations ----
  route('GET', '/health', () => ({ json: { ok: true } }))

  const admin = (c: Ctx): void => {
    if (deps.adminToken && c.token && safeEqual(c.token, deps.adminToken)) return
    if (!adminLimiter.allow(c.ip)) throw new HttpError(429, 'rate_limited', 'Too many attempts. Try again in a few minutes.')
    throw new HttpError(401, 'unauthorized', 'Unauthorized')
  }
  const target = (c: Ctx): UserRow => {
    admin(c)
    const u = db.userById(decodeURIComponent(c.params[0]))
    if (!u) throw new HttpError(404, 'not_found', 'No such customer')
    return u
  }
  const note = (c: Ctx): string => String((c.body as { note?: unknown; reason?: unknown } | undefined)?.note ?? (c.body as { reason?: unknown } | undefined)?.reason ?? '').trim().slice(0, 500)

  for (const [route_, f] of Object.entries(ADMIN_FILES)) {
    route('GET', route_, () => ({ body: fs.readFileSync(path.join(ADMIN_DIR, f.file)), type: f.type, headers: ADMIN_HEADERS }))
  }
  route('GET', '/v1/admin/overview', async (c) => {
    admin(c)
    const counts = db.countUsers()
    return {
      json: {
        users: counts.total,
        activeSubscriptions: counts.active ?? 0,
        allocatedBytes: counts.allocated,
        providerBalanceBytes: await provider.balance().catch(() => null),
        termsVersion,
        backup: deps.backups?.status() ?? { configured: false }
      }
    }
  })
  route('GET', '/v1/admin/users', (c) => {
    admin(c)
    const offset = Math.max(0, Number(c.query.get('offset')) || 0)
    const { users, total } = db.searchUsers(c.query.get('q') ?? '', 50, offset)
    return { json: { total, offset, users: users.map((u) => adminUser(u, catalog)) } }
  })
  route('GET', '/v1/admin/users/:id', async (c) => {
    const u = target(c)
    const account = await accounts.toAccount(u, true).catch(() => null)
    return {
      json: {
        user: adminUser(u, catalog),
        traffic: account?.traffic ?? null,
        reason: account?.reason ?? null,
        identities: db.identityProviders(u.id),
        profiles: db.countProfiles(u.id),
        log: db.adminLog(u.id)
      }
    }
  })
  route('POST', '/v1/admin/users/:id/credit', async (c) => {
    const u = target(c)
    const gb = Number((c.body as { gb?: unknown } | undefined)?.gb)
    if (!Number.isFinite(gb) || gb === 0 || Math.abs(gb) > 10_000) throw new HttpError(400, 'invalid_request', 'Enter a number of GB between -10000 and 10000, other than 0.')
    const { changed } = await accounts.adjustCredit(u.id, gb * GB)
    const text = `${changed >= 0 ? '+' : ''}${(changed / GB).toFixed(2)} GB pay-as-you-go credit`
    db.logAdmin(u.id, 'credit', [text, note(c)].filter(Boolean).join(' · '))
    return { json: { changedBytes: changed } }
  })
  route('POST', '/v1/admin/users/:id/ban', async (c) => {
    const u = target(c)
    const reason = note(c)
    if (!reason) throw new HttpError(400, 'invalid_request', 'Give a reason for the ban; it is kept in the log.')
    await accounts.ban(u.id, reason)
    db.logAdmin(u.id, 'ban', reason)
    return { json: { ok: true } }
  })
  route('POST', '/v1/admin/users/:id/unban', (c) => {
    const u = target(c)
    accounts.unban(u.id)
    db.logAdmin(u.id, 'unban', note(c))
    return { json: { ok: true } }
  })
  route('POST', '/v1/admin/users/:id/verify-email', (c) => {
    const u = target(c)
    db.updateUser(u.id, { email_verified: 1 })
    db.deleteEmailCode(u.id, 'verify')
    db.logAdmin(u.id, 'verify-email', note(c))
    return { json: { ok: true } }
  })
  route('POST', '/v1/admin/users/:id/sign-out', (c) => {
    const u = target(c)
    db.deleteSessionsForUser(u.id)
    db.logAdmin(u.id, 'sign-out', note(c))
    return { json: { ok: true } }
  })
  route('POST', '/v1/admin/backup', async (c) => {
    admin(c)
    if (!deps.backups?.configured) throw new HttpError(400, 'not_configured', 'Backups are not configured. Set the BACKUP_S3_* variables on the server.')
    try {
      return { json: await deps.backups.runNow() }
    } catch (e) {
      throw new HttpError(502, 'backup_failed', `Backup failed: ${e instanceof Error ? e.message : String(e)}`)
    }
  })

  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    const send = (status: number, type: string, body: string, extra: http.OutgoingHttpHeaders = {}): void => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra })
      res.end(body)
    }
    try {
      const match = routes.find(([m, re]) => m === req.method && re.test(url.pathname))
      if (!match && deps.site && (req.method === 'GET' || req.method === 'HEAD') && !/^\/(v1|dev)\//.test(url.pathname)) {
        const file = deps.site.get(url.pathname)
        const shown = file ?? deps.site.notFound()
        if (shown) {
          res.writeHead(file ? 200 : 404, { 'Content-Type': shown.type, 'Cache-Control': shown.cache, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin' })
          res.end(req.method === 'HEAD' ? undefined : shown.body)
          return
        }
      }
      if (!match) throw new HttpError(404, 'not_found', 'Not found')
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        size += (chunk as Buffer).length
        if (size > MAX_BODY) throw new HttpError(413, 'too_large', 'Request too large')
        chunks.push(chunk as Buffer)
      }
      const raw = Buffer.concat(chunks)
      let body: unknown
      if (raw.length && (req.headers['content-type'] ?? '').includes('application/json')) {
        try {
          body = JSON.parse(raw.toString('utf8'))
        } catch {
          throw new HttpError(400, 'invalid_json', 'Invalid JSON')
        }
      }
      const auth = req.headers.authorization
      const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : null
      let cached: UserRow | undefined
      const ctx: Ctx = {
        req,
        params: (match[1].exec(url.pathname) ?? []).slice(1),
        query: url.searchParams,
        raw,
        body,
        ip: clientIp(req, deps.trustProxy ?? 0),
        token,
        user: () => {
          cached ??= token ? db.userForToken(token) : undefined
          if (!cached) throw new HttpError(401, 'unauthorized', 'Please sign in again.')
          if (cached.banned_at) throw suspended()
          return cached
        }
      }
      const r = await match[2](ctx)
      if ('redirect' in r) send(302, 'text/plain', '', { Location: r.redirect })
      else if ('body' in r) {
        res.writeHead(200, { 'Content-Type': r.type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...r.headers })
        res.end(r.body)
      } else if ('html' in r) send(r.status ?? 200, 'text/html; charset=utf-8', r.html)
      else send(r.status ?? 200, 'application/json', JSON.stringify(r.json))
    } catch (e) {
      const err =
        e instanceof HttpError
          ? e
          : e instanceof ProviderError
            ? new HttpError(e.status >= 500 ? 502 : 400, 'proxy_network', e.message)
            : new HttpError(500, 'internal', 'Something went wrong. Please try again.')
      if (err.status === 500) console.error(e)
      send(err.status, 'application/json', JSON.stringify({ error: { code: err.code, message: err.message } }))
    }
  })
}
