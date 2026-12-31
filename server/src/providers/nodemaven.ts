import crypto from 'node:crypto'
import type { IpFilter, LocationLevel, LocationOption, LocationQuery, ProxySpec, Upstream, UsageReport, VerifyResult } from '../../../src/shared/api.ts'
import { formatTtl, normalizeLocation } from '../../../src/shared/proxyString.ts'
import { ProviderError, type ProxyAccount, type ProxyProvider } from './types.ts'

const PORTS = { http: 8080, socks5: 1080 } as const
const LOCATION_CACHE_MS = 6 * 3600_000

const FILTER_SUFFIX: Record<IpFilter, string> = {
  quality: '-filter-medium',
  quality_speed: '-filter-medium-speed-fast',
  speed: '-speed-fast',
  max_pool: ''
}

/**
 * Gateway username in the order the provider documents:
 * USERNAME -country -region -city|-zip -isp -type-mobile -ipv4-true -sid -ttl -filter|-speed -norotate-true
 */
export function buildGatewayUsername(base: string, p: ProxySpec): string {
  let u = base
  if (p.country) u += `-country-${normalizeLocation(p.country)}`
  if (p.zip) {
    u += `-zip-${p.zip.trim()}`
  } else {
    if (p.region) u += `-region-${normalizeLocation(p.region)}`
    if (p.city) u += `-city-${normalizeLocation(p.city)}`
  }
  if (p.carrier) u += `-isp-${normalizeLocation(p.carrier)}`
  if (p.kind === 'mobile') u += '-type-mobile'
  if (p.ipv4Only) u += '-ipv4-true'
  if (p.session !== 'rotating' && p.sid) u += `-sid-${p.sid}`
  if (p.session === 'sticky' && p.ttlSeconds) u += `-ttl-${formatTtl(p.ttlSeconds)}`
  u += FILTER_SUFFIX[p.filter]
  if (p.session === 'no_rotation') u += '-norotate-true'
  return u
}

function randomToken(len: number, alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'): string {
  const bytes = crypto.randomBytes(len)
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('')
}

/** Letters and digits only (the provider's rule), without look-alike characters. */
export function newPassword(): string {
  return randomToken(24, 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789')
}

function errorMessage(status: number, body: unknown): string {
  const e = (body as { error?: { message?: string; details?: { field?: string | null; issue?: string }[] }; detail?: string } | null) ?? null
  const parts: string[] = []
  if (e?.error?.message) parts.push(e.error.message)
  for (const d of e?.error?.details ?? []) if (d.issue) parts.push(d.field ? `${d.field}: ${d.issue}` : d.issue)
  if (!parts.length && typeof e?.detail === 'string') parts.push(e.detail)
  return parts.join(' · ') || `Proxy network error (${status})`
}

type Query = Record<string, string | number | boolean | undefined | null>

export class NodeMavenProvider implements ProxyProvider {
  private cache = new Map<string, { at: number; value: LocationOption[] }>()

  constructor(
    private readonly apiKey: string,
    private readonly base: string,
    private readonly gatewayHost: string
  ) {}

  private async request<T>(method: string, path: string, opts: { query?: Query; body?: unknown } = {}): Promise<T> {
    const url = new URL(this.base + path)
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v))
    let res: Response
    try {
      res = await fetch(url, {
        method,
        headers: {
          Authorization: `x-api-key ${this.apiKey}`,
          Accept: 'application/json',
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {})
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(30_000)
      })
    } catch (e) {
      throw new ProviderError(`Proxy network unreachable: ${e instanceof Error ? e.message : String(e)}`, 502)
    }
    const text = await res.text()
    let json: unknown
    try {
      json = text ? JSON.parse(text) : undefined
    } catch {
      json = undefined
    }
    if (!res.ok) throw new ProviderError(errorMessage(res.status, json), res.status)
    return json as T
  }

  async createAccount(trafficLimitBytes: number): Promise<ProxyAccount> {
    const username = `pfy${randomToken(12)}`
    const password = newPassword()
    const res = await this.request<{ payload: { id: string } }>('POST', '/sub-users/', {
      body: { proxy_username: username, proxy_password: password, is_traffic_limited: true, traffic_limit: trafficLimitBytes }
    })
    return { id: res.payload.id, username, password }
  }

  async setTrafficLimit(accountId: string, bytes: number): Promise<void> {
    await this.request('PUT', '/sub-users/', { body: { id: accountId, is_traffic_limited: true, traffic_limit: Math.max(0, Math.round(bytes)) } })
  }

  async addTraffic(accountId: string, bytes: number): Promise<void> {
    await this.request('PUT', '/sub-users/', { body: { id: accountId, is_traffic_limited: true, traffic_limit_increment_bytes: Math.round(bytes) } })
  }

  async resetUsage(accountId: string): Promise<void> {
    await this.request('POST', '/sub-users/reset/usage', { body: { ids: [accountId] } })
  }

  async setPassword(accountId: string, password: string): Promise<void> {
    await this.request('PUT', '/sub-users/', { body: { id: accountId, proxy_password: password } })
  }

  async accountUsage(accountId: string): Promise<{ used: number; limit: number }> {
    const res = await this.request<{ payload: { id: string; used_traffic: number; traffic_limit: number | null }[] }>('GET', '/sub-users/', { query: { id: accountId } })
    const sub = (res.payload ?? []).find((s) => s.id === accountId)
    if (!sub) throw new ProviderError('Proxy account not found', 404)
    return { used: Number(sub.used_traffic) || 0, limit: Number(sub.traffic_limit) || 0 }
  }

  upstream(account: Pick<ProxyAccount, 'username' | 'password'>, spec: ProxySpec): Upstream {
    return { protocol: spec.protocol, host: this.gatewayHost, port: PORTS[spec.protocol], username: buildGatewayUsername(account.username, spec), password: account.password }
  }

  private async paged(path: string, query: Query): Promise<LocationOption[]> {
    const out: LocationOption[] = []
    const limit = 1000
    for (let offset = 0; offset < 20_000; offset += limit) {
      const page = await this.request<{ results?: LocationOption[]; next?: string | null }>('GET', path, { query: { ...query, limit, offset } })
      const items = page.results ?? []
      out.push(...items)
      if (!page.next || items.length < limit) break
    }
    return out
  }

  async locations(level: LocationLevel, q: LocationQuery): Promise<LocationOption[]> {
    const key = JSON.stringify([level, q.type, q.country, q.region, q.city])
    const hit = this.cache.get(key)
    if (hit && Date.now() - hit.at < LOCATION_CACHE_MS) return hit.value
    const connection_type = q.type
    let list: LocationOption[]
    if (level === 'countries') list = await this.paged('/locations/countries/', { connection_type })
    else if (!q.country) list = []
    else if (level === 'regions') list = await this.paged('/locations/regions/', { connection_type, country__code: q.country })
    else if (level === 'cities') list = await this.paged('/locations/cities/', { connection_type, country__code: q.country, region__code: q.region || undefined })
    else {
      const res = await this.request<{ isps?: LocationOption[]; results?: { isps?: LocationOption[] }[] }>('GET', '/locations/isps/', {
        query: { connection_type, country__code: q.country, region__code: q.region || undefined, city__code: q.city || undefined, limit: 1000, offset: 0 }
      })
      list = Array.isArray(res.isps) ? res.isps : (res.results ?? []).flatMap((r) => r.isps ?? [])
    }
    const value = list.map((l) => ({ code: l.code, name: l.name || l.code }))
    this.cache.set(key, { at: Date.now(), value })
    return value
  }

  async verify(account: Pick<ProxyAccount, 'username' | 'password'>, spec: ProxySpec): Promise<VerifyResult> {
    const targeting: Record<string, string> = {}
    if (spec.country) targeting.country = spec.country
    if (spec.zip) targeting.zipcode = spec.zip
    else {
      if (spec.region) targeting.region = spec.region
      if (spec.city) targeting.city = spec.city
    }
    if (spec.carrier) targeting.isp = spec.carrier
    const r = await this.request<{
      status: 'ok' | 'failed'
      exit_ip: string | null
      observed: VerifyResult['observed']
      mismatched: { level: string; expected: string; observed: string }[]
      latency_ms: number | null
      error_message?: string | null
    }>('POST', '/proxy-checks/location', {
      body: {
        credentials: { username: account.username, password: account.password },
        config: {
          proxy_type: spec.kind,
          protocol: spec.protocol,
          session_mode: spec.session,
          ttl_seconds: spec.session === 'sticky' ? spec.ttlSeconds : undefined,
          targeting: Object.keys(targeting).length ? targeting : undefined
        },
        // The check endpoint rejects anything above 20 seconds.
        timeout_seconds: 20
      }
    })
    return {
      ok: r.status === 'ok',
      exitIp: r.exit_ip,
      observed: r.observed,
      mismatched: r.mismatched ?? [],
      latencyMs: r.latency_ms,
      error: r.error_message ?? null
    }
  }

  async usage(username: string, period: 'today' | 'hours24', timezone: string): Promise<UsageReport> {
    const [data, domains] = await Promise.all([
      this.request<{ labels: string[]; data: number[] }>('GET', '/statistics/data/', { query: { proxy_username: username, period, granularity: 'hour', timezone } }),
      this.request<{ data: { domain_name: string; data: number; requests: number }[] }>('GET', '/statistics/domains/', {
        query: { proxy_username: username, period, limit: 10, timezone }
      }).catch(() => ({ data: [] }))
    ])
    return {
      labels: data.labels ?? [],
      data: (data.data ?? []).map(Number),
      domains: (domains.data ?? []).map((d) => ({ domain: d.domain_name, bytes: Number(d.data) || 0, requests: Number(d.requests) || 0 }))
    }
  }

  async balance(): Promise<number | null> {
    const b = await this.request<{ traffic_remaining: number }>('GET', '/account/balance/')
    return typeof b.traffic_remaining === 'number' ? b.traffic_remaining : null
  }
}
