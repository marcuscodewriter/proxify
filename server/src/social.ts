import crypto from 'node:crypto'
import type { AuthProviderInfo } from '../../src/shared/api.ts'
import { HttpError } from './accounts.ts'
import { page } from './billing/types.ts'
import type { EmailCodes } from './codes.ts'
import { NO_PASSWORD, type Db, type UserRow } from './db.ts'
import type { OAuthProfile, OAuthProvider } from './oauth.ts'

const FLOW_TTL_MS = 10 * 60_000
const HANDOFF_TTL_MS = 2 * 60_000

export const suspended = (): HttpError =>
  new HttpError(403, 'account_suspended', 'This account has been suspended. Contact support if you think this is a mistake.')

const expiredPage = (): { html: string; status: number } => ({
  html: page('Sign-in expired', "<h1>This sign-in link has expired</h1><p>Return to Proxify and choose your sign-in option again.</p>"),
  status: 400
})

/**
 * "Continue with Google/GitHub" for the desktop app.
 *
 * 1. The app listens on 127.0.0.1:<port>, keeps a random verifier, and opens /v1/oauth/<id>/start with its SHA-256.
 * 2. The provider sends the browser back to /callback; the server finds or creates the account.
 * 3. The browser is redirected to the app's loopback port with a one-time code, which the app redeems with
 *    the verifier. A leaked or phished link is useless without the verifier, which never leaves the app.
 */
export class SocialSignIn {
  private readonly providers: Map<string, OAuthProvider>

  constructor(
    private readonly db: Db,
    providers: OAuthProvider[],
    private readonly codes: EmailCodes,
    private readonly publicUrl: string,
    /** New accounts accept this version; the app shows the Terms notice next to the sign-in buttons. */
    private readonly termsVersion: string
  ) {
    this.providers = new Map(providers.map((p) => [p.id, p]))
  }

  list(): AuthProviderInfo[] {
    return [...this.providers.values()].map((p) => ({ id: p.id, name: p.name }))
  }

  provider(id: string): OAuthProvider {
    const p = this.providers.get(id)
    if (!p) throw new HttpError(404, 'not_found', 'That sign-in option is not available.')
    return p
  }

  private redirectUri(id: string): string {
    return `${this.publicUrl}/v1/oauth/${id}/callback`
  }

  start(id: string, query: URLSearchParams): string {
    const provider = this.provider(id)
    const port = Number(query.get('port'))
    const challenge = query.get('challenge') ?? ''
    if (!Number.isInteger(port) || port < 1024 || port > 65535 || !/^[\w-]{43}$/.test(challenge)) throw new HttpError(400, 'invalid_request', 'Invalid sign-in request.')
    const flowId = crypto.randomBytes(24).toString('base64url')
    this.db.createOAuthFlow({ id: flowId, provider: id, port, challenge })
    return provider.authUrl(flowId, this.redirectUri(id))
  }

  async callback(id: string, params: URLSearchParams): Promise<{ redirect: string } | { html: string; status: number }> {
    const flow = this.db.oauthFlow(params.get('state') ?? '')
    if (!flow || flow.provider !== id || flow.handoff_hash || Date.now() - flow.created_at > FLOW_TTL_MS) return expiredPage()
    const back = (q: Record<string, string>): { redirect: string } => ({ redirect: `http://127.0.0.1:${flow.port}/callback?${new URLSearchParams(q)}` })
    try {
      const provider = this.provider(id)
      const user = await this.resolve(provider, await provider.profile(params, this.redirectUri(id)))
      const handoff = crypto.randomBytes(32).toString('base64url')
      this.db.completeOAuthFlow(flow.id, user.id, handoff, HANDOFF_TTL_MS)
      return back({ code: handoff })
    } catch (e) {
      this.db.deleteOAuthFlow(flow.id)
      if (!(e instanceof HttpError)) console.error(e)
      return back({ error: e instanceof HttpError ? e.message : 'Sign-in failed. Please try again.' })
    }
  }

  /** Redeems the one-time code from the loopback redirect. */
  exchange(body: unknown): UserRow {
    const o = (body ?? {}) as { code?: unknown; verifier?: unknown }
    const invalid = new HttpError(400, 'invalid_code', 'This sign-in has expired. Please try again.')
    if (typeof o.code !== 'string' || typeof o.verifier !== 'string') throw invalid
    const flow = this.db.oauthFlowForHandoff(o.code)
    if (!flow?.user_id || (flow.handoff_expires ?? 0) < Date.now()) throw invalid
    const expected = Buffer.from(flow.challenge)
    const given = Buffer.from(crypto.createHash('sha256').update(o.verifier).digest('base64url'))
    if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) throw invalid
    this.db.deleteOAuthFlow(flow.id)
    const user = this.db.userById(flow.user_id)
    if (!user) throw invalid
    return user
  }

  /** Finds the account for a provider identity, linking or creating one by email when that is safe. */
  async resolve(provider: OAuthProvider, p: OAuthProfile): Promise<UserRow> {
    const user = await this.findOrCreate(provider, p)
    if (user.banned_at) throw suspended()
    return user
  }

  private async findOrCreate(provider: OAuthProvider, p: OAuthProfile): Promise<UserRow> {
    const linked = this.db.userForIdentity(provider.id, p.subject)
    if (linked) return linked
    const email = p.email?.trim().toLowerCase()
    if (!email) throw new HttpError(400, 'oauth_no_email', `Your ${provider.name} account didn't share an email address. Use another sign-in option.`)

    const existing = this.db.userByEmail(email)
    if (existing) {
      if (!p.emailVerified) {
        throw new HttpError(409, 'email_taken', `A Proxify account already uses ${email}. Sign in with your password or the option you used before.`)
      }
      if (!existing.email_verified) {
        // Whoever created this account never proved they own the address, so they lose access to it:
        // otherwise someone could sign up with a victim's email in advance and share the account.
        this.db.deleteSessionsForUser(existing.id)
        this.db.deleteEmailCode(existing.id, 'verify')
        this.db.updateUser(existing.id, { password_hash: NO_PASSWORD, email_verified: 1 })
      }
      this.db.linkIdentity(provider.id, p.subject, existing.id, email)
      if (!existing.name && p.name) this.db.updateUser(existing.id, { name: p.name.slice(0, 80) })
      return this.db.userById(existing.id)!
    }

    let user = this.db.createUser({ email, name: p.name.slice(0, 80), passwordHash: NO_PASSWORD, termsVersion: this.termsVersion })
    if (p.emailVerified) user = this.db.updateUser(user.id, { email_verified: 1 })
    else await this.codes.issue(user, 'verify').catch((e) => console.error('Sending verification email failed:', e))
    this.db.linkIdentity(provider.id, p.subject, user.id, email)
    return user
  }
}
