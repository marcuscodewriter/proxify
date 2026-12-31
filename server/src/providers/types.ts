import type { LocationLevel, LocationOption, LocationQuery, ProxySpec, Upstream, UsageReport, VerifyResult } from '../../../src/shared/api.ts'

/** A provider-side credential owned by one Proxify customer. */
export interface ProxyAccount {
  id: string
  username: string
  password: string
}

/**
 * Everything Proxify needs from an upstream proxy provider. Customers never see which provider
 * is behind these calls; add another implementation to route some or all customers elsewhere.
 */
export interface ProxyProvider {
  createAccount(trafficLimitBytes: number): Promise<ProxyAccount>
  setTrafficLimit(accountId: string, bytes: number): Promise<void>
  addTraffic(accountId: string, bytes: number): Promise<void>
  resetUsage(accountId: string): Promise<void>
  /** Replaces the account's proxy password, which immediately invalidates every copied proxy string. */
  setPassword(accountId: string, password: string): Promise<void>
  accountUsage(accountId: string): Promise<{ used: number; limit: number }>
  upstream(account: Pick<ProxyAccount, 'username' | 'password'>, spec: ProxySpec): Upstream
  locations(level: LocationLevel, query: LocationQuery): Promise<LocationOption[]>
  verify(account: Pick<ProxyAccount, 'username' | 'password'>, spec: ProxySpec): Promise<VerifyResult>
  usage(username: string, period: 'today' | 'hours24', timezone: string): Promise<UsageReport>
  /** Remaining pooled traffic on the team account, for the admin overview. */
  balance(): Promise<number | null>
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
  }
}
