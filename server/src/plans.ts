import fs from 'node:fs'
import type { Addon, Catalog, CheckoutKind, PaygPack, Plan } from '../../src/shared/api.ts'

export const GB = 1024 ** 3

/**
 * Default catalog, priced against the upstream monthly rate ($2.85/GB at 200 GB, $2.20/GB at 1 TB) plus Stripe
 * (2.9% + 30¢, 0.7% Billing, 1.5% on foreign cards) and a 2% refund/dispute reserve. Every plan stays profitable
 * at $2.85/GB even if customers use their whole allowance; a single Scale customer already puts the team account
 * on that tier. Mobile is included at the residential rate, which most competitors charge extra for.
 * Pay-as-you-go costs more per GB than any plan (it never expires) but stays under the big brands' $7–8/GB;
 * the 1 GB pack still clears ~$3/GB after Stripe's fixed 30¢.
 * Override without code changes by pointing PLANS_FILE at a JSON file with the same shape.
 */
const DEFAULT_CATALOG: Catalog = {
  plans: [
    {
      id: 'starter',
      name: 'Starter',
      trafficGb: 5,
      priceCents: 2500,
      currency: 'usd',
      interval: 'month',
      features: ['5 GB residential & mobile traffic', 'All countries and cities', 'Unlimited apps and saved proxies']
    },
    {
      id: 'pro',
      name: 'Pro',
      trafficGb: 20,
      priceCents: 8500,
      currency: 'usd',
      interval: 'month',
      highlight: true,
      features: ['20 GB residential & mobile traffic', 'City, ZIP and carrier targeting', 'Sticky sessions up to 24 hours']
    },
    {
      id: 'business',
      name: 'Business',
      trafficGb: 50,
      priceCents: 19900,
      currency: 'usd',
      interval: 'month',
      features: ['50 GB residential & mobile traffic', 'Everything in Pro', 'Priority support']
    },
    {
      id: 'scale',
      name: 'Scale',
      trafficGb: 150,
      priceCents: 52900,
      currency: 'usd',
      interval: 'month',
      features: ['150 GB residential & mobile traffic', 'Best price per GB', 'Priority support']
    }
  ],
  addons: [
    { id: 'boost-5', name: 'Traffic boost', trafficGb: 5, priceCents: 2700, currency: 'usd' },
    { id: 'boost-25', name: 'Traffic boost', trafficGb: 25, priceCents: 10900, currency: 'usd' }
  ],
  payg: [
    { id: 'payg-1', trafficGb: 1, priceCents: 650, currency: 'usd' },
    { id: 'payg-5', trafficGb: 5, priceCents: 3000, currency: 'usd' },
    { id: 'payg-10', trafficGb: 10, priceCents: 5500, currency: 'usd' },
    { id: 'payg-25', trafficGb: 25, priceCents: 12500, currency: 'usd' }
  ]
}

export class PlanCatalog {
  readonly catalog: Catalog

  constructor(file = '') {
    const c = file ? (JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Catalog>) : DEFAULT_CATALOG
    this.catalog = { plans: c.plans ?? [], addons: c.addons ?? [], payg: c.payg ?? [] }
  }

  payg(id: string): PaygPack | undefined {
    return this.catalog.payg.find((p) => p.id === id)
  }

  /** Anything that can be bought, described the way a checkout page or receipt shows it. */
  item(kind: CheckoutKind, id: string): { name: string; trafficGb: number; priceCents: number; currency: string; recurring: boolean } | undefined {
    if (kind === 'plan') {
      const p = this.plan(id)
      return p && { name: `${p.name} plan`, trafficGb: p.trafficGb, priceCents: p.priceCents, currency: p.currency, recurring: true }
    }
    const p = kind === 'addon' ? this.addon(id) : this.payg(id)
    return p && { name: kind === 'addon' ? 'Traffic boost' : 'Pay-as-you-go traffic', trafficGb: p.trafficGb, priceCents: p.priceCents, currency: p.currency, recurring: false }
  }

  plan(id: string | null | undefined): Plan | undefined {
    return this.catalog.plans.find((p) => p.id === id)
  }

  addon(id: string): Addon | undefined {
    return this.catalog.addons.find((a) => a.id === id)
  }
}
