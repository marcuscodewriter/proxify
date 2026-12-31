import crypto from 'node:crypto'
import type { CheckoutKind, CheckoutStart } from '../../../src/shared/api.ts'
import type { Accounts } from '../accounts.ts'
import type { Db, UserRow } from '../db.ts'
import { esc, page, type Billing } from './types.ts'

const MONTH_MS = 30 * 86400_000

/**
 * Test-mode billing: checkout links open a local page with a "pay" button instead of a card form.
 * Lets the whole purchase flow run end to end before Stripe is connected. Never enable in production.
 */
export class DevBilling implements Billing {
  constructor(
    private readonly db: Db,
    private readonly accounts: Accounts,
    private readonly publicUrl: string
  ) {}

  async startCheckout(user: UserRow, item: { kind: CheckoutKind; id: string }): Promise<CheckoutStart> {
    const id = `dev_${crypto.randomBytes(12).toString('hex')}`
    this.db.createCheckout({ id, user_id: user.id, kind: item.kind, item_id: item.id })
    return { id, url: `${this.publicUrl}/dev/checkout/${id}` }
  }

  async portal(user: UserRow): Promise<string> {
    const id = `devp_${crypto.randomBytes(12).toString('hex')}`
    this.db.createCheckout({ id, user_id: user.id, kind: 'portal', item_id: '' })
    return `${this.publicUrl}/dev/portal/${id}`
  }

  checkoutPage(id: string): string {
    const c = this.db.checkout(id)
    if (!c || c.kind === 'portal') return page('Not found', '<h1>Checkout not found</h1>')
    if (c.status === 'completed') return page('Paid', '<h1>Payment complete</h1><p>You can return to Proxify.</p>')
    const item = this.accounts.catalog.item(c.kind, c.item_id)
    if (!item) return page('Not found', '<h1>Unknown item</h1>')
    const price = `$${(item.priceCents / 100).toFixed(2)}${item.recurring ? ' / month' : ''}`
    return page(
      'Checkout',
      `<span class="tag">Test mode: no card is charged</span><h1>${esc(item.name)} · ${item.trafficGb} GB</h1><div class="price">${price}</div>
<form method="post" action="/dev/checkout/${esc(id)}/confirm"><button>Pay ${price}</button></form>`
    )
  }

  async confirm(id: string): Promise<string> {
    const c = this.db.checkout(id)
    if (!c || c.kind === 'portal') return page('Not found', '<h1>Checkout not found</h1>')
    if (c.status !== 'completed') {
      if (c.kind === 'plan') await this.accounts.activatePlan(c.user_id, c.item_id, Date.now() + MONTH_MS, true)
      else if (c.kind === 'payg') await this.accounts.buyPayg(c.user_id, c.item_id)
      else await this.accounts.addTraffic(c.user_id, c.item_id)
      this.db.setCheckoutStatus(id, 'completed')
    }
    return page('Paid', '<h1>Payment complete</h1><p>Your account is updated. You can close this tab and return to Proxify.</p>')
  }

  portalPage(id: string): string {
    const c = this.db.checkout(id)
    const user = c?.kind === 'portal' ? this.db.userById(c.user_id) : undefined
    if (!user) return page('Not found', '<h1>Link expired</h1>')
    const plan = this.accounts.catalog.plan(user.plan_id)
    return page(
      'Billing',
      `<span class="tag">Test mode</span><h1>${esc(plan?.name ?? 'No plan')}</h1><p>Status: ${esc(user.plan_status)}</p>
<form method="post" action="/dev/portal/${esc(id)}/renew"><button>Simulate monthly renewal</button></form>
<form method="post" action="/dev/portal/${esc(id)}/cancel"><button class="ghost">Cancel subscription</button></form>`
    )
  }

  async portalAction(id: string, action: 'renew' | 'cancel'): Promise<string> {
    const c = this.db.checkout(id)
    const user = c?.kind === 'portal' ? this.db.userById(c.user_id) : undefined
    if (!user) return page('Not found', '<h1>Link expired</h1>')
    if (action === 'cancel') await this.accounts.setStatus(user.id, 'canceled')
    else if (user.plan_id) await this.accounts.activatePlan(user.id, user.plan_id, Date.now() + MONTH_MS, true)
    return page('Updated', `<h1>${action === 'cancel' ? 'Subscription canceled' : 'Renewed'}</h1><p>You can return to Proxify.</p>`)
  }
}
