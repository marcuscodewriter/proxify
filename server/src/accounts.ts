import crypto from 'node:crypto'
import type { Account, PlanStatus } from '../../src/shared/api.ts'
import type { Db, UserRow } from './db.ts'
import { GB, type PlanCatalog } from './plans.ts'
import type { ProxyProvider } from './providers/types.ts'

const USAGE_CACHE_MS = 30_000
export const DEFAULT_TERMS_VERSION = '2026-12-11'

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message)
  }
}

/** Plan traffic (including boosts) is spent first, so pay-as-you-go credit only shrinks once that is gone. */
function paygLeft(limit: number, used: number, payg: number): number {
  const allowance = limit - payg
  return Math.max(0, payg - Math.max(0, used - allowance))
}

/** Keeps each customer's provider account (traffic limit, usage) in line with what they paid for. */
export class Accounts {
  private usageCache = new Map<string, { at: number; used: number; limit: number }>()

  constructor(
    private readonly db: Db,
    private readonly provider: ProxyProvider,
    readonly catalog: PlanCatalog,
    /** The current Terms of Service version; customers who accepted an older one are asked again. */
    readonly termsVersion = DEFAULT_TERMS_VERSION
  ) {}

  private async usage(user: UserRow, fresh = false): Promise<{ used: number; limit: number } | null> {
    if (!user.proxy_account_id) return null
    const hit = this.usageCache.get(user.id)
    if (!fresh && hit && Date.now() - hit.at < USAGE_CACHE_MS) return hit
    try {
      const u = await this.provider.accountUsage(user.proxy_account_id)
      this.usageCache.set(user.id, { at: Date.now(), ...u })
      return u
    } catch {
      return hit ?? { used: 0, limit: user.traffic_limit }
    }
  }

  async toAccount(user: UserRow, fresh = false): Promise<Account> {
    const plan = this.catalog.plan(user.plan_id)
    const u = await this.usage(user, fresh)
    const limit = user.traffic_limit
    const used = Math.min(u?.used ?? 0, limit || Infinity)
    const traffic = user.proxy_account_id ? { limit, used, remaining: Math.max(0, limit - used), paygRemaining: paygLeft(limit, used, user.payg_bytes) } : null
    const subscribed = user.plan_status === 'active' || user.plan_status === 'past_due'
    const termsAccepted = user.terms_version === this.termsVersion
    let reason: string | null = null
    if (!user.email_verified) reason = 'Verify your email address to start using proxies.'
    else if (!termsAccepted) reason = 'Accept the updated Terms of Service to keep using proxies.'
    else if (!subscribed && user.payg_bytes <= 0)
      reason =
        user.plan_status === 'canceled'
          ? 'Your subscription has ended. Choose a plan or buy pay-as-you-go traffic to reconnect.'
          : 'Choose a plan or buy pay-as-you-go traffic to start using proxies.'
    else if (!traffic) reason = 'Your plan is being set up. This usually takes a few seconds.'
    else if (traffic.remaining <= 0)
      reason = subscribed
        ? "You've used all the traffic in your plan. Add a traffic boost, buy pay-as-you-go traffic, or upgrade."
        : "You've used all your pay-as-you-go traffic. Buy more or choose a plan."
    return {
      user: { id: user.id, email: user.email, name: user.name, emailVerified: !!user.email_verified, createdAt: user.created_at },
      subscription: {
        planId: user.plan_id,
        planName: plan?.name ?? null,
        status: user.plan_status,
        currentPeriodEnd: user.period_end,
        cancelAtPeriodEnd: !!user.cancel_at_period_end
      },
      traffic,
      termsAccepted,
      canConnect: reason === null,
      reason
    }
  }

  /** Provider credentials for an entitled user; throws a customer-friendly error otherwise. */
  async credentials(user: UserRow): Promise<{ username: string; password: string }> {
    const account = await this.toAccount(user)
    if (!account.canConnect || !user.proxy_username || !user.proxy_password) throw new HttpError(402, 'not_entitled', account.reason ?? 'No active plan.')
    return { username: user.proxy_username, password: this.db.decrypt(user.proxy_password) }
  }

  private async createProxyAccount(user: UserRow, limit: number): Promise<UserRow> {
    const acc = await this.provider.createAccount(limit)
    return this.db.updateUser(user.id, { proxy_account_id: acc.id, proxy_username: acc.username, proxy_password: this.db.encrypt(acc.password) })
  }

  /** Ends the current accounting period: usage goes back to zero and only unspent pay-as-you-go credit survives. */
  private async closePeriod(user: UserRow): Promise<number> {
    const { used } = await this.provider.accountUsage(user.proxy_account_id!)
    const left = paygLeft(user.traffic_limit, used, user.payg_bytes)
    await this.provider.resetUsage(user.proxy_account_id!)
    return left
  }

  /**
   * Starts or renews a plan. `newPeriod` resets usage to zero (first purchase or monthly renewal);
   * otherwise the limit changes but usage so far in the period is kept (plan change).
   */
  async activatePlan(userId: string, planId: string, periodEnd: number, newPeriod: boolean): Promise<UserRow> {
    const plan = this.catalog.plan(planId)
    if (!plan) throw new Error(`Unknown plan ${planId}`)
    const user = this.db.userById(userId)
    if (!user) throw new Error(`Unknown user ${userId}`)
    const planBytes = plan.trafficGb * GB
    let payg = 0
    if (!user.proxy_account_id) {
      await this.createProxyAccount(user, planBytes)
    } else {
      payg = newPeriod ? await this.closePeriod(user) : user.payg_bytes
      await this.provider.setTrafficLimit(user.proxy_account_id, planBytes + payg)
    }
    this.usageCache.delete(userId)
    return this.db.updateUser(userId, {
      plan_id: planId,
      plan_status: 'active',
      period_end: periodEnd,
      cancel_at_period_end: 0,
      traffic_limit: planBytes + payg,
      payg_bytes: payg
    })
  }

  /** Adds traffic that never expires. Works with or without a subscription. */
  async buyPayg(userId: string, packId: string): Promise<UserRow> {
    const pack = this.catalog.payg(packId)
    if (!pack) throw new Error(`Unknown pay-as-you-go pack ${packId}`)
    return this.addCredit(userId, pack.trafficGb * GB)
  }

  /**
   * Grants (positive) or takes back (negative) pay-as-you-go credit, e.g. as a goodwill gesture or to undo
   * a mistake. Only unspent credit can be taken back; returns how many bytes actually changed.
   */
  async adjustCredit(userId: string, bytes: number): Promise<{ user: UserRow; changed: number }> {
    const delta = Math.round(bytes)
    if (delta > 0) return { user: await this.addCredit(userId, delta), changed: delta }
    const user = this.db.userById(userId)
    if (!user) throw new Error(`Unknown user ${userId}`)
    if (!user.proxy_account_id || delta === 0) return { user, changed: 0 }
    const { used } = await this.provider.accountUsage(user.proxy_account_id)
    const take = Math.min(-delta, paygLeft(user.traffic_limit, used, user.payg_bytes))
    if (take <= 0) return { user, changed: 0 }
    await this.provider.addTraffic(user.proxy_account_id, -take)
    this.usageCache.delete(userId)
    return { user: this.db.updateUser(userId, { traffic_limit: user.traffic_limit - take, payg_bytes: user.payg_bytes - take }), changed: -take }
  }

  /**
   * Signs the customer out everywhere and changes their proxy password at the provider, so proxy strings
   * they copied elsewhere stop working too. Their plan and credit are kept for if the ban is lifted.
   */
  async ban(userId: string, reason: string): Promise<UserRow> {
    const user = this.db.userById(userId)
    if (!user) throw new Error(`Unknown user ${userId}`)
    if (user.proxy_account_id) {
      const password = crypto.randomBytes(18).toString('base64').replace(/[^a-zA-Z0-9]/g, '').padEnd(20, '7')
      await this.provider.setPassword(user.proxy_account_id, password)
      this.db.updateUser(userId, { proxy_password: this.db.encrypt(password) })
    }
    this.db.deleteSessionsForUser(userId)
    return this.db.updateUser(userId, { banned_at: Date.now(), ban_reason: reason.slice(0, 500) })
  }

  unban(userId: string): UserRow {
    return this.db.updateUser(userId, { banned_at: null, ban_reason: null })
  }

  private async addCredit(userId: string, bytes: number): Promise<UserRow> {
    const user = this.db.userById(userId)
    if (!user) throw new Error(`Unknown user ${userId}`)
    this.usageCache.delete(userId)
    if (!user.proxy_account_id) {
      await this.createProxyAccount(user, bytes)
      return this.db.updateUser(userId, { traffic_limit: bytes, payg_bytes: bytes })
    }
    if (user.plan_status === 'active' || user.plan_status === 'past_due') {
      await this.provider.addTraffic(user.proxy_account_id, bytes)
      return this.db.updateUser(userId, { traffic_limit: user.traffic_limit + bytes, payg_bytes: user.payg_bytes + bytes })
    }
    // Without a plan the only allowance is credit, so start a fresh count rather than inherit old usage.
    const left = (await this.closePeriod(user)) + bytes
    await this.provider.setTrafficLimit(user.proxy_account_id, left)
    return this.db.updateUser(userId, { traffic_limit: left, payg_bytes: left })
  }

  async addTraffic(userId: string, addonId: string): Promise<UserRow> {
    const addon = this.catalog.addon(addonId)
    if (!addon) throw new Error(`Unknown add-on ${addonId}`)
    const user = this.db.userById(userId)
    if (!user?.proxy_account_id) throw new Error('Traffic boosts need an active plan')
    const bytes = addon.trafficGb * GB
    await this.provider.addTraffic(user.proxy_account_id, bytes)
    this.usageCache.delete(userId)
    return this.db.updateUser(userId, { traffic_limit: user.traffic_limit + bytes })
  }

  /** Payment problems keep access while the processor retries; cancellation cuts off plan traffic but keeps pay-as-you-go credit. */
  async setStatus(userId: string, status: PlanStatus, patch: { periodEnd?: number | null; cancelAtPeriodEnd?: boolean } = {}): Promise<UserRow> {
    const user = this.db.userById(userId)
    if (!user) throw new Error(`Unknown user ${userId}`)
    let credit = 0
    if (status === 'canceled' && user.proxy_account_id) {
      credit = await this.closePeriod(user)
      await this.provider.setTrafficLimit(user.proxy_account_id, credit)
    }
    this.usageCache.delete(userId)
    return this.db.updateUser(userId, {
      plan_status: status,
      ...(status === 'canceled' ? { traffic_limit: credit, payg_bytes: credit } : {}),
      ...(patch.periodEnd !== undefined ? { period_end: patch.periodEnd } : {}),
      ...(patch.cancelAtPeriodEnd !== undefined ? { cancel_at_period_end: patch.cancelAtPeriodEnd ? 1 : 0 } : {})
    })
  }
}
