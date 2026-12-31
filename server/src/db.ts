import crypto from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { PlanStatus, ProxyProfile } from '../../src/shared/api.ts'

export interface UserRow {
  id: string
  email: string
  name: string
  password_hash: string
  email_verified: number
  created_at: number
  plan_id: string | null
  plan_status: PlanStatus
  period_end: number | null
  cancel_at_period_end: number
  stripe_customer_id: string | null
  stripe_subscription_id: string | null
  proxy_account_id: string | null
  proxy_username: string | null
  /** AES-GCM encrypted with the server data key. */
  proxy_password: string | null
  traffic_limit: number
  /** Pay-as-you-go bytes included in traffic_limit; whatever the period didn't use carries over at reset. */
  payg_bytes: number
  terms_accepted_at: number | null
  /** Which version of the Terms was accepted; customers are asked again when the server's version changes. */
  terms_version: string | null
  banned_at: number | null
  ban_reason: string | null
}

export interface AdminLogRow {
  id: number
  at: number
  user_id: string
  action: string
  detail: string
}

export interface CheckoutRow {
  id: string
  user_id: string
  kind: 'plan' | 'addon' | 'payg' | 'portal'
  item_id: string
  status: 'pending' | 'completed' | 'expired'
  created_at: number
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  email_verified INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  plan_id TEXT,
  plan_status TEXT NOT NULL DEFAULT 'none',
  period_end INTEGER,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  proxy_account_id TEXT,
  proxy_username TEXT,
  proxy_password TEXT,
  traffic_limit INTEGER NOT NULL DEFAULT 0,
  payg_bytes INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS users_stripe_customer ON users(stripe_customer_id);
CREATE INDEX IF NOT EXISTS users_stripe_subscription ON users(stripe_subscription_id);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS profiles (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE TABLE IF NOT EXISTS checkouts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  item_id TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS processed_events (
  id TEXT PRIMARY KEY,
  processed_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS email_codes (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  sent_at INTEGER NOT NULL,
  sent_count INTEGER NOT NULL,
  window_start INTEGER NOT NULL,
  PRIMARY KEY (user_id, purpose)
);
CREATE TABLE IF NOT EXISTS user_identities (
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (provider, subject)
);
CREATE INDEX IF NOT EXISTS user_identities_user ON user_identities(user_id);
CREATE TABLE IF NOT EXISTS oauth_flows (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  port INTEGER NOT NULL,
  challenge TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  handoff_hash TEXT,
  handoff_expires INTEGER,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS oauth_flows_handoff ON oauth_flows(handoff_hash);
CREATE TABLE IF NOT EXISTS admin_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS admin_log_user ON admin_log(user_id, at);
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`

/** A sign-in started by the desktop app and finished in the browser. */
export interface OAuthFlowRow {
  id: string
  provider: string
  /** Loopback port the app listens on for the result. */
  port: number
  /** SHA-256 of a secret only the app knows; required to redeem the result. */
  challenge: string
  created_at: number
  handoff_hash: string | null
  handoff_expires: number | null
  user_id: string | null
}

/** Marks accounts created through a sign-in provider; matches no password. */
export const NO_PASSWORD = '!'

export type CodePurpose = 'verify' | 'reset'

export interface EmailCodeRow {
  user_id: string
  purpose: CodePurpose
  code_hash: string
  expires_at: number
  attempts: number
  sent_at: number
  /** Codes sent since window_start; caps how many guesses an attacker gets per day. */
  sent_count: number
  window_start: number
}

export class Db {
  readonly sql: DatabaseSync

  constructor(
    file: string,
    private readonly key: Buffer
  ) {
    this.sql = new DatabaseSync(file)
    this.sql.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
    this.sql.exec(SCHEMA)
    this.migrate()
  }

  private migrate(): void {
    const cols = (this.sql.prepare('PRAGMA table_info(users)').all() as { name: string }[]).map((c) => c.name)
    if (!cols.includes('email_verified')) {
      // Accounts created before verification existed are trusted as-is.
      this.sql.exec('ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0; UPDATE users SET email_verified = 1;')
    }
    if (!cols.includes('payg_bytes')) this.sql.exec('ALTER TABLE users ADD COLUMN payg_bytes INTEGER NOT NULL DEFAULT 0')
    // Accounts from before the Terms checkbox accept them the next time they open the app.
    if (!cols.includes('terms_accepted_at')) this.sql.exec('ALTER TABLE users ADD COLUMN terms_accepted_at INTEGER; ALTER TABLE users ADD COLUMN terms_version TEXT')
    if (!cols.includes('banned_at')) this.sql.exec('ALTER TABLE users ADD COLUMN banned_at INTEGER; ALTER TABLE users ADD COLUMN ban_reason TEXT')
  }

  /** Keyed hash, so a leaked database doesn't reveal short secrets such as emailed codes. */
  hmac(value: string): string {
    return crypto.createHmac('sha256', this.key).update(value).digest('hex')
  }

  encrypt(plain: string): string {
    const iv = crypto.randomBytes(12)
    const c = crypto.createCipheriv('aes-256-gcm', this.key, iv)
    const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()])
    return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64')
  }

  decrypt(blob: string): string {
    const raw = Buffer.from(blob, 'base64')
    const d = crypto.createDecipheriv('aes-256-gcm', this.key, raw.subarray(0, 12))
    d.setAuthTag(raw.subarray(12, 28))
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8')
  }

  // ---- users ----

  createUser(u: { email: string; name: string; passwordHash: string; termsVersion?: string }): UserRow {
    const id = crypto.randomUUID()
    const now = Date.now()
    this.sql
      .prepare('INSERT INTO users (id, email, name, password_hash, created_at, terms_accepted_at, terms_version) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, u.email, u.name, u.passwordHash, now, u.termsVersion ? now : null, u.termsVersion ?? null)
    return this.userById(id)!
  }

  /** Newest first. Matches part of an email address or an exact account, Stripe or proxy id. */
  searchUsers(q: string, limit: number, offset: number): { users: UserRow[]; total: number } {
    const term = q.trim()
    const where = term ? 'WHERE email LIKE ? ESCAPE \'\\\' OR id = ? OR stripe_customer_id = ? OR proxy_username = ?' : ''
    const args = term ? [`%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`, term, term, term] : []
    const total = (this.sql.prepare(`SELECT COUNT(*) AS n FROM users ${where}`).get(...args) as { n: number }).n
    const users = this.sql.prepare(`SELECT * FROM users ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`).all(...args, limit, offset) as unknown as UserRow[]
    return { users, total }
  }

  userById(id: string): UserRow | undefined {
    return this.sql.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined
  }

  userByEmail(email: string): UserRow | undefined {
    return this.sql.prepare('SELECT * FROM users WHERE email = ?').get(email) as UserRow | undefined
  }

  userByStripeCustomer(customerId: string): UserRow | undefined {
    return this.sql.prepare('SELECT * FROM users WHERE stripe_customer_id = ?').get(customerId) as UserRow | undefined
  }

  userByStripeSubscription(subId: string): UserRow | undefined {
    return this.sql.prepare('SELECT * FROM users WHERE stripe_subscription_id = ?').get(subId) as UserRow | undefined
  }

  updateUser(id: string, patch: Partial<Omit<UserRow, 'id'>>): UserRow {
    const keys = Object.keys(patch)
    if (keys.length) {
      const values = keys.map((k) => (patch as Record<string, string | number | null>)[k])
      this.sql.prepare(`UPDATE users SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...values, id)
    }
    return this.userById(id)!
  }

  countUsers(): { total: number; active: number; allocated: number } {
    return this.sql
      .prepare("SELECT COUNT(*) AS total, SUM(plan_status IN ('active','past_due')) AS active, COALESCE(SUM(traffic_limit), 0) AS allocated FROM users")
      .get() as { total: number; active: number; allocated: number }
  }

  // ---- sessions ----

  createSession(userId: string, ttlMs: number): string {
    const token = crypto.randomBytes(32).toString('base64url')
    const now = Date.now()
    this.sql.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(hashToken(token), userId, now, now + ttlMs)
    return token
  }

  userForToken(token: string): UserRow | undefined {
    const row = this.sql.prepare('SELECT user_id, expires_at FROM sessions WHERE token_hash = ?').get(hashToken(token)) as { user_id: string; expires_at: number } | undefined
    if (!row || row.expires_at < Date.now()) return undefined
    return this.userById(row.user_id)
  }

  deleteSession(token: string): void {
    this.sql.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token))
  }

  deleteSessionsForUser(userId: string): void {
    this.sql.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId)
  }

  // ---- sign-in providers ----

  userForIdentity(provider: string, subject: string): UserRow | undefined {
    const row = this.sql.prepare('SELECT user_id FROM user_identities WHERE provider = ? AND subject = ?').get(provider, subject) as { user_id: string } | undefined
    return row ? this.userById(row.user_id) : undefined
  }

  linkIdentity(provider: string, subject: string, userId: string, email: string | null): void {
    this.sql.prepare('INSERT OR IGNORE INTO user_identities (provider, subject, user_id, email, created_at) VALUES (?, ?, ?, ?, ?)').run(provider, subject, userId, email, Date.now())
  }

  identityProviders(userId: string): string[] {
    return (this.sql.prepare('SELECT provider FROM user_identities WHERE user_id = ? ORDER BY created_at').all(userId) as { provider: string }[]).map((r) => r.provider)
  }

  createOAuthFlow(f: Pick<OAuthFlowRow, 'id' | 'provider' | 'port' | 'challenge'>): void {
    const now = Date.now()
    this.sql.prepare('DELETE FROM oauth_flows WHERE created_at < ?').run(now - 15 * 60_000)
    this.sql.prepare('INSERT INTO oauth_flows (id, provider, port, challenge, created_at) VALUES (?, ?, ?, ?, ?)').run(f.id, f.provider, f.port, f.challenge, now)
  }

  oauthFlow(id: string): OAuthFlowRow | undefined {
    return this.sql.prepare('SELECT * FROM oauth_flows WHERE id = ?').get(id) as OAuthFlowRow | undefined
  }

  completeOAuthFlow(id: string, userId: string, handoff: string, ttlMs: number): void {
    this.sql.prepare('UPDATE oauth_flows SET user_id = ?, handoff_hash = ?, handoff_expires = ? WHERE id = ?').run(userId, hashToken(handoff), Date.now() + ttlMs, id)
  }

  oauthFlowForHandoff(handoff: string): OAuthFlowRow | undefined {
    return this.sql.prepare('SELECT * FROM oauth_flows WHERE handoff_hash = ?').get(hashToken(handoff)) as OAuthFlowRow | undefined
  }

  deleteOAuthFlow(id: string): void {
    this.sql.prepare('DELETE FROM oauth_flows WHERE id = ?').run(id)
  }

  // ---- emailed codes ----

  emailCode(userId: string, purpose: CodePurpose): EmailCodeRow | undefined {
    return this.sql.prepare('SELECT * FROM email_codes WHERE user_id = ? AND purpose = ?').get(userId, purpose) as EmailCodeRow | undefined
  }

  putEmailCode(row: EmailCodeRow): void {
    this.sql
      .prepare(
        `INSERT INTO email_codes (user_id, purpose, code_hash, expires_at, attempts, sent_at, sent_count, window_start) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, purpose) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = excluded.attempts,
           sent_at = excluded.sent_at, sent_count = excluded.sent_count, window_start = excluded.window_start`
      )
      .run(row.user_id, row.purpose, row.code_hash, row.expires_at, row.attempts, row.sent_at, row.sent_count, row.window_start)
  }

  countEmailCodeAttempt(userId: string, purpose: CodePurpose): void {
    this.sql.prepare('UPDATE email_codes SET attempts = attempts + 1 WHERE user_id = ? AND purpose = ?').run(userId, purpose)
  }

  deleteEmailCode(userId: string, purpose: CodePurpose): void {
    this.sql.prepare('DELETE FROM email_codes WHERE user_id = ? AND purpose = ?').run(userId, purpose)
  }

  // ---- profiles ----

  profiles(userId: string): ProxyProfile[] {
    const rows = this.sql.prepare('SELECT data FROM profiles WHERE user_id = ? ORDER BY json_extract(data, \'$.createdAt\')').all(userId) as { data: string }[]
    return rows.map((r) => JSON.parse(r.data) as ProxyProfile)
  }

  profile(userId: string, id: string): ProxyProfile | undefined {
    const row = this.sql.prepare('SELECT data FROM profiles WHERE user_id = ? AND id = ?').get(userId, id) as { data: string } | undefined
    return row ? (JSON.parse(row.data) as ProxyProfile) : undefined
  }

  putProfile(userId: string, p: ProxyProfile): void {
    this.sql
      .prepare('INSERT INTO profiles (user_id, id, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at')
      .run(userId, p.id, JSON.stringify(p), p.updatedAt)
  }

  deleteProfile(userId: string, id: string): void {
    this.sql.prepare('DELETE FROM profiles WHERE user_id = ? AND id = ?').run(userId, id)
  }

  countProfiles(userId: string): number {
    return (this.sql.prepare('SELECT COUNT(*) AS n FROM profiles WHERE user_id = ?').get(userId) as { n: number }).n
  }

  // ---- checkouts & webhook idempotency ----

  createCheckout(c: Omit<CheckoutRow, 'created_at' | 'status'> & { status?: CheckoutRow['status'] }): CheckoutRow {
    this.sql.prepare('INSERT INTO checkouts (id, user_id, kind, item_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(c.id, c.user_id, c.kind, c.item_id, c.status ?? 'pending', Date.now())
    return this.checkout(c.id)!
  }

  checkout(id: string): CheckoutRow | undefined {
    return this.sql.prepare('SELECT * FROM checkouts WHERE id = ?').get(id) as CheckoutRow | undefined
  }

  setCheckoutStatus(id: string, status: CheckoutRow['status']): void {
    this.sql.prepare('UPDATE checkouts SET status = ? WHERE id = ?').run(status, id)
  }

  /** Returns false if the event was already handled. */
  markEventProcessed(id: string): boolean {
    const r = this.sql.prepare('INSERT OR IGNORE INTO processed_events (id, processed_at) VALUES (?, ?)').run(id, Date.now())
    return r.changes > 0
  }

  // ---- admin ----

  logAdmin(userId: string, action: string, detail = ''): void {
    this.sql.prepare('INSERT INTO admin_log (at, user_id, action, detail) VALUES (?, ?, ?, ?)').run(Date.now(), userId, action, detail)
  }

  adminLog(userId: string): AdminLogRow[] {
    return this.sql.prepare('SELECT * FROM admin_log WHERE user_id = ? ORDER BY at DESC LIMIT 100').all(userId) as unknown as AdminLogRow[]
  }

  getMeta(key: string): string | undefined {
    return (this.sql.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined)?.value
  }

  setMeta(key: string, value: string): void {
    this.sql.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
  }

  /** A consistent copy of the live database, taken without stopping the server. */
  snapshot(file: string): void {
    this.sql.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`)
  }

  close(): void {
    this.sql.close()
  }
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex')
}
