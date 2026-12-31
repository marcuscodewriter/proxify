import crypto from 'node:crypto'
import type { CheckoutKind, CheckoutStart } from '../../../src/shared/api.ts'
import type { Accounts } from '../accounts.ts'
import type { Db, UserRow } from '../db.ts'
import type { Billing } from './types.ts'

const API = 'https://api.stripe.com/v1'
const SIGNATURE_TOLERANCE_S = 300

type Params = Record<string, unknown>

/** Stripe wants nested objects as form fields: a[b][0][c]=v */
function form(params: Params, prefix = '', out = new URLSearchParams()): URLSearchParams {
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue
    const key = prefix ? `${prefix}[${k}]` : k
    if (Array.isArray(v)) v.forEach((item, i) => (typeof item === 'object' ? form(item as Params, `${key}[${i}]`, out) : out.append(`${key}[${i}]`, String(item))))
    else if (typeof v === 'object') form(v as Params, key, out)
    else out.append(key, String(v))
  }
  return out
}

interface StripeSubscription {
  id: string
  status: string
  cancel_at_period_end: boolean
  current_period_end?: number
  items?: { data: { current_period_end?: number }[] }
  metadata?: Record<string, string>
}

/** Newer Stripe API versions moved the period end onto subscription items. */
function periodEnd(sub: StripeSubscription): number | null {
  const s = sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end
  return s ? s * 1000 : null
}

export class StripeBilling implements Billing {
  constructor(
    private readonly db: Db,
    private readonly accounts: Accounts,
    private readonly secretKey: string,
    private readonly webhookSecret: string,
    private readonly publicUrl: string
  ) {}

  private async call<T>(method: 'GET' | 'POST' | 'DELETE', path: string, params?: Params): Promise<T> {
    const res = await fetch(API + path, {
      method,
      headers: { Authorization: `Bearer ${this.secretKey}`, ...(params ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
      body: params ? form(params) : undefined,
      signal: AbortSignal.timeout(30_000)
    })
    const json = (await res.json()) as T & { error?: { message?: string } }
    if (!res.ok) throw new Error(`Payment provider error: ${json.error?.message ?? res.status}`)
    return json
  }

  private async customer(user: UserRow): Promise<string> {
    if (user.stripe_customer_id) return user.stripe_customer_id
    const c = await this.call<{ id: string }>('POST', '/customers', { email: user.email, name: user.name || undefined, metadata: { user_id: user.id } })
    this.db.updateUser(user.id, { stripe_customer_id: c.id })
    return c.id
  }

  async startCheckout(user: UserRow, item: { kind: CheckoutKind; id: string }): Promise<CheckoutStart> {
    const product = this.accounts.catalog.item(item.kind, item.id)
    if (!product) throw new Error('Unknown product')
    const metadata = { user_id: user.id, kind: item.kind, item_id: item.id }
    const session = await this.call<{ id: string; url: string }>('POST', '/checkout/sessions', {
      mode: product.recurring ? 'subscription' : 'payment',
      customer: await this.customer(user),
      client_reference_id: user.id,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: product.currency,
            unit_amount: product.priceCents,
            product_data: { name: `Proxify ${product.name}, ${product.trafficGb} GB` },
            ...(product.recurring ? { recurring: { interval: 'month' } } : {})
          }
        }
      ],
      metadata,
      ...(product.recurring ? { subscription_data: { metadata } } : { payment_intent_data: { metadata } }),
      success_url: `${this.publicUrl}/billing/done?status=success`,
      cancel_url: `${this.publicUrl}/billing/done?status=cancel`
    })
    this.db.createCheckout({ id: session.id, user_id: user.id, kind: item.kind, item_id: item.id })
    return { id: session.id, url: session.url }
  }

  async portal(user: UserRow): Promise<string> {
    const s = await this.call<{ url: string }>('POST', '/billing_portal/sessions', { customer: await this.customer(user), return_url: `${this.publicUrl}/billing/done?status=portal` })
    return s.url
  }

  verifySignature(raw: Buffer, header: string | undefined): boolean {
    if (!header) return false
    const parts = Object.fromEntries(header.split(',').map((p) => p.split('=') as [string, string]))
    const t = Number(parts.t)
    if (!t || Math.abs(Date.now() / 1000 - t) > SIGNATURE_TOLERANCE_S) return false
    const expected = crypto.createHmac('sha256', this.webhookSecret).update(`${t}.${raw.toString('utf8')}`).digest('hex')
    return header
      .split(',')
      .filter((p) => p.startsWith('v1='))
      .some((p) => {
        const sig = Buffer.from(p.slice(3), 'hex')
        const exp = Buffer.from(expected, 'hex')
        return sig.length === exp.length && crypto.timingSafeEqual(sig, exp)
      })
  }

  async handleEvent(event: { id: string; type: string; data: { object: Record<string, unknown> } }): Promise<void> {
    if (!this.db.markEventProcessed(event.id)) return
    const obj = event.data.object
    try {
      switch (event.type) {
        case 'checkout.session.completed':
          return await this.onCheckoutCompleted(obj)
        case 'invoice.paid':
          return await this.onInvoicePaid(obj)
        case 'customer.subscription.updated':
        case 'customer.subscription.deleted':
          return await this.onSubscriptionChanged(obj as unknown as StripeSubscription, event.type.endsWith('deleted'))
      }
    } catch (e) {
      // Let Stripe retry later.
      this.db.sql.prepare('DELETE FROM processed_events WHERE id = ?').run(event.id)
      throw e
    }
  }

  private async onCheckoutCompleted(session: Record<string, unknown>): Promise<void> {
    const md = (session.metadata ?? {}) as Record<string, string>
    const user = md.user_id ? this.db.userById(md.user_id) : undefined
    if (!user) return
    if (md.kind === 'plan' && typeof session.subscription === 'string') {
      const sub = await this.call<StripeSubscription>('GET', `/subscriptions/${session.subscription}`)
      if (user.stripe_subscription_id && user.stripe_subscription_id !== sub.id) {
        // Switching plans: the new subscription replaces the old one.
        await this.call('DELETE', `/subscriptions/${user.stripe_subscription_id}`).catch(() => undefined)
      }
      this.db.updateUser(user.id, { stripe_subscription_id: sub.id })
      await this.accounts.activatePlan(user.id, md.item_id, periodEnd(sub) ?? Date.now() + 30 * 86400_000, true)
    } else if (md.kind === 'addon' && session.payment_status === 'paid') {
      await this.accounts.addTraffic(user.id, md.item_id)
    } else if (md.kind === 'payg' && session.payment_status === 'paid') {
      await this.accounts.buyPayg(user.id, md.item_id)
    }
    if (typeof session.id === 'string') this.db.setCheckoutStatus(session.id, 'completed')
  }

  private async onInvoicePaid(invoice: Record<string, unknown>): Promise<void> {
    if (invoice.billing_reason !== 'subscription_cycle') return
    const parent = invoice.parent as { subscription_details?: { subscription?: string } } | undefined
    const subId = (typeof invoice.subscription === 'string' ? invoice.subscription : undefined) ?? parent?.subscription_details?.subscription
    const user = subId ? this.db.userByStripeSubscription(subId) : undefined
    if (!user?.plan_id) return
    const lines = invoice.lines as { data?: { period?: { end?: number } }[] } | undefined
    const end = lines?.data?.[0]?.period?.end
    await this.accounts.activatePlan(user.id, user.plan_id, end ? end * 1000 : Date.now() + 30 * 86400_000, true)
  }

  private async onSubscriptionChanged(sub: StripeSubscription, deleted: boolean): Promise<void> {
    const user = this.db.userByStripeSubscription(sub.id)
    if (!user) return
    const status = deleted || ['canceled', 'unpaid', 'incomplete_expired'].includes(sub.status) ? 'canceled' : sub.status === 'past_due' ? 'past_due' : 'active'
    if (status === 'active' && user.plan_status === 'canceled') return
    await this.accounts.setStatus(user.id, status, { periodEnd: periodEnd(sub), cancelAtPeriodEnd: sub.cancel_at_period_end })
  }
}
