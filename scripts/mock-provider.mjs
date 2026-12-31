// Dev helper: a fake upstream proxy-provider API for running the Proxify server without a real team key.
// Run: node scripts/mock-provider.mjs
// Then: PROVIDER_API_KEY=demo-key PROVIDER_API_BASE=http://127.0.0.1:4545 npm run server
import crypto from 'node:crypto'
import http from 'node:http'

const GB = 1024 ** 3
const now = new Date()
const hours = Array.from({ length: 24 }, (_, i) => new Date(now.getTime() - (23 - i) * 3600_000).toISOString())

/** @type {Map<string, { id: string, proxy_username: string, proxy_password: string, used_traffic: number, traffic_limit: number }>} */
const subUsers = new Map()

const list = (results) => ({ count: results.length, next: null, results })

const routes = {
  'GET /account/balance/': () => ({ traffic_remaining: 950 * GB, updated_at: now.toISOString() }),
  'GET /statistics/data/': () => ({
    labels: hours,
    data: hours.map((_, i) => Math.round((Math.sin(i / 3) + 1.4) * 60 * 1024 ** 2 * (0.6 + ((i * 37) % 10) / 12)))
  }),
  'GET /statistics/domains/': () => ({
    data: [
      ['www.amazon.com', 0.71 * GB, 6204],
      ['www.google.com', 0.43 * GB, 14211],
      ['www.instagram.com', 0.3 * GB, 3123],
      ['api.ebay.com', 0.18 * GB, 2012],
      ['cdn.shopify.com', 0.04 * GB, 1301]
    ].map(([domain_name, data, requests]) => ({ domain_name, data: Math.round(data), requests }))
  }),
  'GET /locations/countries/': () =>
    list(
      [
        ['us', 'United States'],
        ['gb', 'United Kingdom'],
        ['de', 'Germany'],
        ['fr', 'France'],
        ['ca', 'Canada'],
        ['br', 'Brazil'],
        ['jp', 'Japan'],
        ['au', 'Australia']
      ].map(([code, name]) => ({ code, name }))
    ),
  'GET /locations/regions/': () => list([{ code: 'california', name: 'California' }, { code: 'new_york', name: 'New York' }, { code: 'texas', name: 'Texas' }]),
  'GET /locations/cities/': () => list([{ code: 'los_angeles', name: 'Los Angeles' }, { code: 'san_francisco', name: 'San Francisco' }, { code: 'san_diego', name: 'San Diego' }]),
  'GET /locations/isps/': () => ({ isps: [{ code: 'verizon', name: 'Verizon' }, { code: 'att', name: 'AT&T' }, { code: 'comcast', name: 'Comcast' }] }),
  'GET /sub-users/': (_body, url) => {
    const id = url.searchParams.get('id')
    const payload = [...subUsers.values()].filter((s) => !id || s.id === id).map((s) => ({ ...s, used_traffic: Math.min(s.used_traffic, s.traffic_limit) }))
    return { success: true, payload, errors: [], description: '' }
  },
  'POST /sub-users/': (body) => {
    const sub = { id: crypto.randomUUID(), proxy_username: body.proxy_username, proxy_password: body.proxy_password, used_traffic: 1.66 * GB, traffic_limit: body.traffic_limit ?? 0 }
    subUsers.set(sub.id, sub)
    return { success: true, payload: sub, errors: [], description: '' }
  },
  'PUT /sub-users/': (body) => {
    const sub = subUsers.get(body.id)
    if (!sub) return [404, { detail: 'sub-user not found' }]
    if (typeof body.traffic_limit === 'number') sub.traffic_limit = body.traffic_limit
    if (typeof body.traffic_limit_increment_bytes === 'number') sub.traffic_limit += body.traffic_limit_increment_bytes
    return { success: true, payload: sub, errors: [], description: '' }
  },
  'POST /sub-users/reset/usage': (body) => {
    for (const id of body.ids ?? []) if (subUsers.has(id)) subUsers.get(id).used_traffic = 0
    return { success: true }
  },
  'POST /proxy-checks/location': (body) => {
    const t = body.config?.targeting ?? {}
    return {
      status: 'ok',
      exit_ip: '73.162.18.' + (10 + Math.floor(Math.random() * 200)),
      observed: { country: t.country ?? 'us', region: t.region ?? 'california', city: t.city ?? 'los_angeles', isp: t.isp ?? 'comcast' },
      mismatched: [],
      latency_ms: 420 + Math.floor(Math.random() * 300)
    }
  }
}

http
  .createServer((req, res) => {
    const url = new URL(req.url, 'http://x')
    const handler = routes[`${req.method} ${url.pathname}`]
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      res.setHeader('content-type', 'application/json')
      if (req.headers.authorization !== 'x-api-key demo-key') {
        res.statusCode = 401
        return res.end(JSON.stringify({ error: { code: 'invalid_api_key', message: 'The API key is invalid, expired, or revoked.' } }))
      }
      if (!handler) {
        res.statusCode = 404
        return res.end(JSON.stringify({ detail: `mock: no route for ${req.method} ${url.pathname}` }))
      }
      const out = handler(raw ? JSON.parse(raw) : {}, url)
      const [status, body] = Array.isArray(out) && typeof out[0] === 'number' ? out : [200, out]
      res.statusCode = status
      res.end(JSON.stringify(body))
    })
  })
  .listen(4545, '127.0.0.1', () => console.log('mock provider API on http://127.0.0.1:4545'))
