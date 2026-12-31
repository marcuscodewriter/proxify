import { formatTtl } from '../../shared/proxyString'
import type { ProxySpec } from '../../shared/types'
import { titleCase } from './util'

export function describeLocation(p: ProxySpec): string {
  if (!p.country) return 'Any country'
  const parts = [p.zip ? `ZIP ${p.zip}` : '', p.city ? titleCase(p.city) : '', !p.zip && p.region ? titleCase(p.region) : '', p.country.toUpperCase()].filter(Boolean)
  return parts.join(', ') + (p.carrier ? ` · ${titleCase(p.carrier)}` : '')
}

export function describeSession(p: ProxySpec): string {
  if (p.session === 'rotating') return 'Rotating'
  if (p.session === 'no_rotation') return 'No rotation'
  return `Sticky · ${formatTtl(p.ttlSeconds)}`
}

export function describeFilter(p: ProxySpec): string | null {
  if (p.filter === 'max_pool') return null
  return p.filter === 'speed' ? 'Fast IPs' : p.filter === 'quality_speed' ? 'Quality + Speed' : 'Quality IPs'
}
