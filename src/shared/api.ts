// Contract between the Proxify desktop app and the Proxify server. Type-only so both sides can import it.

export type ProxyKind = 'residential' | 'mobile'
export type Protocol = 'http' | 'socks5'
export type SessionMode = 'rotating' | 'sticky' | 'no_rotation'
export type IpFilter = 'quality' | 'quality_speed' | 'speed' | 'max_pool'

/** What a proxy should look like. The server turns this into provider-specific credentials. */
export interface ProxySpec {
  kind: ProxyKind
  protocol: Protocol
  country: string
  region: string
  city: string
  zip: string
  carrier: string
  ipv4Only: boolean
  session: SessionMode
  ttlSeconds: number
  sid: string
  filter: IpFilter
}

export interface ProxyProfile extends ProxySpec {
  id: string
  name: string
  color: string
  /**
   * Session ids generated for this setup, each a separate exit IP. `sid` is the one apps use;
   * the rest are kept so customers can copy them or switch to one that isn't blacklisted.
   */
  sessions?: string[]
  createdAt: number
  updatedAt: number
}

export interface Upstream {
  protocol: Protocol
  host: string
  port: number
  username: string
  password: string
}

export interface AccountUser {
  id: string
  email: string
  name: string
  emailVerified: boolean
  createdAt: number
}

export type PlanStatus = 'none' | 'active' | 'past_due' | 'canceled'

export interface Subscription {
  planId: string | null
  planName: string | null
  status: PlanStatus
  currentPeriodEnd: number | null
  cancelAtPeriodEnd: boolean
}

export interface TrafficSummary {
  limit: number
  used: number
  remaining: number
  /** Part of `remaining` that is pay-as-you-go credit; it carries over when the monthly allowance resets. */
  paygRemaining: number
}

export interface Account {
  user: AccountUser
  subscription: Subscription
  traffic: TrafficSummary | null
  /** False when the Terms changed since the customer last accepted them; proxies stay off until they do. */
  termsAccepted: boolean
  /** Whether proxies can be switched on right now, and if not, why. */
  canConnect: boolean
  reason: string | null
}

/** Public facts about the server the app shows before sign-in. */
export interface ServerMeta {
  termsVersion: string
  termsUrl: string
  privacyUrl: string
  websiteUrl: string
}

export interface Plan {
  id: string
  name: string
  trafficGb: number
  priceCents: number
  currency: string
  interval: 'month'
  highlight?: boolean
  features: string[]
}

export interface Addon {
  id: string
  name: string
  trafficGb: number
  priceCents: number
  currency: string
}

/** One-off traffic that never expires and needs no subscription. */
export interface PaygPack {
  id: string
  trafficGb: number
  priceCents: number
  currency: string
}

export interface Catalog {
  plans: Plan[]
  /** Traffic boosts for subscribers; they count toward the current month only. */
  addons: Addon[]
  payg: PaygPack[]
}

export type CheckoutKind = 'plan' | 'addon' | 'payg'

export interface UsageReport {
  labels: string[]
  data: number[]
  domains: { domain: string; bytes: number; requests: number }[]
}

export interface LocationOption {
  code: string
  name: string
}

export type LocationLevel = 'countries' | 'regions' | 'cities' | 'carriers'

export interface LocationQuery {
  type: ProxyKind
  country?: string
  region?: string
  city?: string
}

export interface VerifyResult {
  ok: boolean
  exitIp: string | null
  observed: { country?: string; region?: string; city?: string; zip?: string; isp?: string } | null
  mismatched: { level: string; expected: string; observed: string }[]
  latencyMs: number | null
  error: string | null
}

/** What whoer.to reports for one session's exit IP. */
export interface SessionCheck {
  sid: string
  ok: boolean
  ip: string | null
  country: string | null
  city: string | null
  isp: string | null
  /** Spamhaus listing as shown by whoer.to; null when the page couldn't be read. */
  blacklisted: boolean | null
  /** Which Spamhaus list matched, e.g. "unauthenticated SMTP". */
  blacklistNote: string | null
  latencyMs: number
  checkedAt: number
  error: string | null
}

export type AuthProviderId = 'google' | 'github'

/** A "Continue with …" option the server has enabled. */
export interface AuthProviderInfo {
  id: AuthProviderId
  name: string
}

export interface AuthResult {
  token: string
  account: Account
}

export interface CheckoutStart {
  url: string
  id: string
}
