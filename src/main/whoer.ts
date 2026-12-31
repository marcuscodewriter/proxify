import type { SessionCheck } from '../shared/api'

/** Decodes an HTTP chunked body. Chunk sizes count bytes, so this must run before decoding text. */
export function dechunk(body: Buffer): Buffer {
  const out: Buffer[] = []
  let i = 0
  while (i < body.length) {
    const nl = body.indexOf('\r\n', i)
    if (nl === -1) break
    const size = parseInt(body.subarray(i, nl).toString('latin1'), 16)
    if (!size) break
    out.push(body.subarray(nl + 2, nl + 2 + size))
    i = nl + 2 + size + 2
  }
  return Buffer.concat(out)
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

function plainText(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#\d+|[a-z]+);/gi, (m, e: string) => (e[0] === '#' ? String.fromCharCode(Number(e.slice(1))) : (ENTITIES[e.toLowerCase()] ?? m)))
    .replace(/\s+/g, ' ')
    .trim()
}

/** whoer.to lays its results out as label cell + value cell. */
function valueAfter(html: string, label: string): string | null {
  const at = html.search(new RegExp(`>\\s*${label}\\s*<`, 'i'))
  if (at < 0) return null
  const m = /<td[^>]*>([\s\S]*?)<\/td>/i.exec(html.slice(at))
  return m ? plainText(m[1]) : null
}

/**
 * Reads a whoer.to report: the visitor report on the home page (`remote_addr4`, "Black listed") or the
 * lookup at /check?host=<ip> (`remote_addr`, "Black listed IP"). Returns null if the page is neither.
 */
export function parseWhoer(html: string): Pick<SessionCheck, 'ip' | 'country' | 'city' | 'isp' | 'blacklisted' | 'blacklistNote'> | null {
  const ip = /id="remote_addr4?"[^>]*>\s*([0-9a-f.:]+)\s*</i.exec(html)?.[1] ?? null
  if (!ip) return null
  const country = valueAfter(html, 'Country')
  const listed = valueAfter(html, 'Black listed(?: IP)?')
  return {
    ip,
    country: country ? (/\(([A-Z]{2})\)/.exec(country)?.[1] ?? country) : null,
    city: valueAfter(html, 'City') || null,
    isp: valueAfter(html, 'ISP') || null,
    blacklisted: listed ? /^yes\b/i.test(listed) : null,
    blacklistNote: listed ? (/\(\s*([^)]+?)\s*\)/.exec(listed)?.[1] ?? null) : null
  }
}

/** A short description of a page that isn't a report, for error messages: its title, or how much came back. */
export function describePage(html: string): string {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]
  if (title && plainText(title)) return `"${plainText(title).slice(0, 60)}"`
  return html.trim() ? `${html.length} characters without a report` : 'an empty page'
}
