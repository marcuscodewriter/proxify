import crypto from 'node:crypto'
import { HttpError } from './accounts.ts'
import type { CodePurpose, Db, UserRow } from './db.ts'
import { codeEmail, type Mailer } from './mail.ts'

const TTL_MINUTES: Record<CodePurpose, number> = { verify: 60, reset: 15 }
const MAX_ATTEMPTS = 5
const RESEND_AFTER_MS = 60_000
const MAX_SENDS_PER_DAY = 5
const DAY_MS = 86400_000

export type IssueResult = { sent: true } | { sent: false; reason: 'cooldown'; retryInSec: number } | { sent: false; reason: 'daily_limit' }

/**
 * Six-digit codes emailed for email verification and password resets.
 * At most 5 codes a day and 5 guesses per code: about 25 guesses a day against a million possibilities.
 */
export class EmailCodes {
  constructor(
    private readonly db: Db,
    private readonly mailer: Mailer
  ) {}

  private hash(userId: string, purpose: CodePurpose, code: string): string {
    return this.db.hmac(`${purpose}:${userId}:${code}`)
  }

  async issue(user: UserRow, purpose: CodePurpose): Promise<IssueResult> {
    const now = Date.now()
    const prev = this.db.emailCode(user.id, purpose)
    if (prev && now - prev.sent_at < RESEND_AFTER_MS) return { sent: false, reason: 'cooldown', retryInSec: Math.ceil((RESEND_AFTER_MS - (now - prev.sent_at)) / 1000) }
    const sameWindow = prev && now - prev.window_start < DAY_MS
    if (sameWindow && prev.sent_count >= MAX_SENDS_PER_DAY) return { sent: false, reason: 'daily_limit' }

    const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0')
    this.db.putEmailCode({
      user_id: user.id,
      purpose,
      code_hash: this.hash(user.id, purpose, code),
      expires_at: now + TTL_MINUTES[purpose] * 60_000,
      attempts: 0,
      sent_at: now,
      sent_count: sameWindow ? prev.sent_count + 1 : 1,
      window_start: sameWindow ? prev.window_start : now
    })
    await this.mailer.send(codeEmail(user.email, purpose, code, TTL_MINUTES[purpose]))
    return { sent: true }
  }

  /** Throws a customer-facing error unless `code` is the current, unexpired code. A correct code is used up. */
  check(user: UserRow, purpose: CodePurpose, code: string): void {
    const row = this.db.emailCode(user.id, purpose)
    const invalid = new HttpError(400, 'invalid_code', 'That code is incorrect or has expired. Check the latest email or request a new code.')
    if (!row || row.expires_at < Date.now()) throw invalid
    if (row.attempts >= MAX_ATTEMPTS) throw new HttpError(429, 'too_many_attempts', 'Too many incorrect codes. Request a new code.')
    this.db.countEmailCodeAttempt(user.id, purpose)
    const given = Buffer.from(this.hash(user.id, purpose, code.replace(/\D/g, '')))
    if (!crypto.timingSafeEqual(given, Buffer.from(row.code_hash))) throw invalid
    this.db.deleteEmailCode(user.id, purpose)
  }
}
