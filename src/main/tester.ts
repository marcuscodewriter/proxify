import type net from 'node:net'
import tls from 'node:tls'
import type { ProxyTestResult, SessionCheck } from '../shared/types'
import type { Upstream } from '../shared/proxyString'
import { openTunnel } from './relay'
import { dechunk, describePage, parseWhoer } from './whoer'

const PROBE_HOST = 'ipinfo.io'
const WHOER_HOST = 'whoer.to'
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'

function httpsGet(socket: net.Socket, host: string, path: string, accept: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const secure = tls.connect({ socket, servername: host }, () => {
      secure.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nAccept: ${accept}\r\nAccept-Language: en-US,en\r\nUser-Agent: ${BROWSER_UA}\r\nConnection: close\r\n\r\n`)
    })
    let raw = Buffer.alloc(0)
    let done = false
    const timer = setTimeout(() => secure.destroy(new Error('Timed out waiting for the test response')), 20_000)
    const finish = (): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      secure.destroy()
      const split = raw.indexOf('\r\n\r\n')
      const headers = raw.subarray(0, split).toString('latin1')
      let body: Buffer = raw.subarray(split + 4)
      if (/transfer-encoding:\s*chunked/i.test(headers)) body = dechunk(body)
      resolve({ status: Number(headers.split(' ')[1]) || 0, body: body.toString('utf8') })
    }
    // Some servers keep the connection open despite "Connection: close", so stop once the body is complete.
    secure.on('data', (d: Buffer) => {
      raw = Buffer.concat([raw, d])
      const split = raw.indexOf('\r\n\r\n')
      if (split === -1) return
      const headers = raw.subarray(0, split).toString('latin1')
      const length = /content-length:\s*(\d+)/i.exec(headers)
      if (length && raw.length - split - 4 >= Number(length[1])) finish()
      else if (/transfer-encoding:\s*chunked/i.test(headers) && raw.subarray(-5).toString('latin1') === '0\r\n\r\n') finish()
    })
    secure.on('error', (e) => {
      clearTimeout(timer)
      if (!done) reject(e)
    })
    secure.on('end', finish)
    secure.on('close', () => raw.length && finish())
  })
}

export async function testUpstream(up: Upstream): Promise<ProxyTestResult> {
  const started = Date.now()
  try {
    const { socket } = await openTunnel(up, PROBE_HOST, 443)
    const res = await httpsGet(socket, PROBE_HOST, '/json', 'application/json')
    let info: Record<string, unknown>
    try {
      info = JSON.parse(res.body) as Record<string, unknown>
    } catch {
      throw new Error(`Unexpected response from ${PROBE_HOST} (HTTP ${res.status})`)
    }
    return {
      ok: true,
      latencyMs: Date.now() - started,
      ip: String(info.ip ?? ''),
      city: info.city as string | undefined,
      region: info.region as string | undefined,
      country: info.country as string | undefined,
      org: info.org as string | undefined
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e), latencyMs: Date.now() - started }
  }
}

/** whoer.to's lookup page for any IP, loaded directly rather than through the proxy. */
async function lookupOnWhoer(ip: string): Promise<{ status: number; body: string }> {
  const res = await fetch(`https://${WHOER_HOST}/check?host=${encodeURIComponent(ip)}`, {
    headers: { Accept: 'text/html', 'Accept-Language': 'en-US,en', 'User-Agent': BROWSER_UA },
    signal: AbortSignal.timeout(20_000)
  })
  return { status: res.status, body: await res.text() }
}

/**
 * Loads whoer.to through the session, so the report is about the exit IP that session's apps get. Some exit IPs
 * get a challenge or a cut-off page instead of the report, and keep getting it; for those, the session's IP is
 * looked up on whoer.to from this computer instead.
 */
export async function checkSession(up: Upstream, sid: string): Promise<SessionCheck> {
  const started = Date.now()
  const base = { sid, ok: false, ip: null, country: null, city: null, isp: null, blacklisted: null, blacklistNote: null }
  const done = (parsed: NonNullable<ReturnType<typeof parseWhoer>>): SessionCheck => ({
    ...base,
    ...parsed,
    ok: true,
    latencyMs: Date.now() - started,
    checkedAt: Date.now(),
    error: null
  })
  try {
    let viaProxy = 'no answer'
    try {
      const { socket } = await openTunnel(up, WHOER_HOST, 443)
      const res = await httpsGet(socket, WHOER_HOST, '/', 'text/html')
      const parsed = parseWhoer(res.body)
      if (parsed) return done(parsed)
      viaProxy = `${describePage(res.body)} (HTTP ${res.status})`
    } catch (e) {
      viaProxy = e instanceof Error ? e.message : String(e)
    }

    const exit = await testUpstream(up)
    if (!exit.ok || !exit.ip) throw new Error(`Couldn't reach the internet through this session: ${exit.error ?? 'no IP returned'}`)
    const res = await lookupOnWhoer(exit.ip)
    const parsed = parseWhoer(res.body)
    if (parsed) return done(parsed)
    throw new Error(
      `whoer.to didn't return a report for ${exit.ip}. Through the proxy it showed ${viaProxy}; directly it showed ${describePage(res.body)} (HTTP ${res.status}).`
    )
  } catch (e) {
    return { ...base, latencyMs: Date.now() - started, checkedAt: Date.now(), error: e instanceof Error ? e.message : String(e) }
  }
}
