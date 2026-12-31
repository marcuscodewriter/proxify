import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { after, before, describe, test } from 'node:test'
import { Relay } from '../src/main/relay.ts'

const USER = 'user-country-us-sid-abc'
const PASS = 'secret_pw'

function listen(server: net.Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port)))
}

/** Target web server that echoes what it received. */
function makeTarget(): http.Server {
  return http.createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ method: req.method, url: req.url, host: req.headers.host, body, proxyAuth: req.headers['proxy-authorization'] ?? null }))
    })
  })
}

const flakySeen = new Set<string>()

/** Minimal authenticated HTTP proxy (CONNECT + absolute-URI) that behaves like the real gateway. */
function makeHttpUpstream(seen: string[]): http.Server {
  const expected = `Basic ${Buffer.from(`${USER}:${PASS}`).toString('base64')}`
  const server = http.createServer((req, res) => {
    seen.push(String(req.headers['proxy-authorization']))
    if (req.headers['proxy-authorization'] !== expected) {
      res.writeHead(407).end()
      return
    }
    const url = new URL(req.url!)
    const headers = { ...req.headers }
    delete headers['proxy-authorization']
    const fwd = http.request({ host: url.hostname, port: url.port, path: url.pathname + url.search, method: req.method, headers }, (r) => {
      res.writeHead(r.statusCode!, r.headers)
      r.pipe(res)
    })
    req.pipe(fwd)
  })
  server.on('connect', (req, socket, head) => {
    seen.push(String(req.headers['proxy-authorization']))
    if (req.headers['proxy-authorization'] !== expected) {
      // gate.nodemaven.com answers with bare LF line endings.
      socket.end('HTTP/1.1 407 Proxy Authentication Required\nProxy-Authenticate: Basic realm="Invalid credentials"\nConnection: close\n\n')
      return
    }
    const [host, port] = req.url!.split(':')
    if (host === 'dead.test' || (host === 'flaky.test' && !flakySeen.has(port))) {
      if (host === 'flaky.test') flakySeen.add(port)
      socket.end('HTTP/1.1 503 Service Unavailable\nConnection: close\n\n')
      return
    }
    const up = net.connect(Number(port), host === 'flaky.test' ? '127.0.0.1' : host, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) up.write(head)
      up.pipe(socket)
      socket.pipe(up)
    })
    up.on('error', () => socket.destroy())
  })
  return server
}

/** Minimal SOCKS5 server with username/password auth. */
function makeSocksUpstream(seen: string[]): net.Server {
  return net.createServer((c) => {
    c.once('data', (greet: Buffer) => {
      assert.equal(greet[0], 5)
      c.write(Buffer.from([5, 2]))
      c.once('data', (auth: Buffer) => {
        const ulen = auth[1]
        const user = auth.subarray(2, 2 + ulen).toString()
        const plen = auth[2 + ulen]
        const pass = auth.subarray(3 + ulen, 3 + ulen + plen).toString()
        seen.push(`${user}:${pass}`)
        if (user !== USER || pass !== PASS) {
          c.end(Buffer.from([1, 1]))
          return
        }
        c.write(Buffer.from([1, 0]))
        c.once('data', (req: Buffer) => {
          let host: string
          let off: number
          if (req[3] === 3) {
            host = req.subarray(5, 5 + req[4]).toString()
            off = 5 + req[4]
          } else {
            host = [...req.subarray(4, 8)].join('.')
            off = 8
          }
          const port = req.readUInt16BE(off)
          const up = net.connect(port, host, () => {
            c.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]))
            const rest = req.subarray(off + 2)
            if (rest.length) up.write(rest)
            up.pipe(c)
            c.pipe(up)
          })
          up.on('error', () => c.end(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0])))
        })
      })
    })
  })
}

function rawRequest(port: number, payload: string | Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(payload))
    let out = ''
    s.on('data', (d) => (out += d))
    s.on('end', () => resolve(out))
    s.on('error', reject)
    setTimeout(() => {
      s.destroy()
      resolve(out)
    }, 3000)
  })
}

/** HTTP CONNECT through the relay, then a GET over the tunnel. */
function viaConnect(relayPort: number, targetPort: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const s = net.connect(relayPort, '127.0.0.1', () => s.write(`CONNECT 127.0.0.1:${targetPort} HTTP/1.1\r\nHost: 127.0.0.1:${targetPort}\r\n\r\n`))
    let buf = ''
    let tunneled = false
    s.on('data', (d) => {
      buf += d
      if (!tunneled && buf.includes('\r\n\r\n')) {
        if (!buf.startsWith('HTTP/1.1 200')) return reject(new Error(buf.split('\r\n')[0]))
        tunneled = true
        buf = ''
        s.write(`GET /tunnel?x=1 HTTP/1.1\r\nHost: 127.0.0.1:${targetPort}\r\nConnection: close\r\n\r\n`)
      }
    })
    s.on('end', () => resolve(buf))
    s.on('error', reject)
  })
}

/** SOCKS5 (no auth) through the relay, then a GET. */
function viaSocks(relayPort: number, targetPort: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const s = net.connect(relayPort, '127.0.0.1')
    let stage = 0
    let buf = Buffer.alloc(0)
    let body = ''
    s.on('connect', () => s.write(Buffer.from([5, 1, 0])))
    s.on('data', (d: Buffer) => {
      if (stage === 2) {
        body += d
        return
      }
      buf = Buffer.concat([buf, d])
      if (stage === 0 && buf.length >= 2) {
        assert.deepEqual([...buf.subarray(0, 2)], [5, 0])
        buf = buf.subarray(2)
        stage = 1
        const host = Buffer.from('localhost')
        const port = Buffer.alloc(2)
        port.writeUInt16BE(targetPort)
        s.write(Buffer.concat([Buffer.from([5, 1, 0, 3, host.length]), host, port]))
      }
      if (stage === 1 && buf.length >= 10) {
        if (buf[1] !== 0) return reject(new Error(`socks reply ${buf[1]}`))
        stage = 2
        s.write(`POST /socks HTTP/1.1\r\nHost: localhost:${targetPort}\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello`)
      }
    })
    s.on('end', () => resolve(body))
    s.on('error', reject)
  })
}

const jsonBody = (raw: string): Record<string, unknown> => JSON.parse(raw.slice(raw.indexOf('\r\n\r\n') + 4))

describe('Relay', () => {
  const target = makeTarget()
  const httpSeen: string[] = []
  const socksSeen: string[] = []
  const httpUp = makeHttpUpstream(httpSeen)
  const socksUp = makeSocksUpstream(socksSeen)
  let targetPort = 0
  let httpUpPort = 0
  let socksUpPort = 0

  before(async () => {
    targetPort = await listen(target)
    httpUpPort = await listen(httpUp)
    socksUpPort = await listen(socksUp)
  })
  after(() => {
    target.close()
    httpUp.close()
    socksUp.close()
  })

  for (const upstreamKind of ['http', 'socks5'] as const) {
    describe(`with ${upstreamKind} upstream`, () => {
      let relay: Relay
      before(async () => {
        relay = new Relay({ protocol: upstreamKind, host: '127.0.0.1', port: upstreamKind === 'http' ? httpUpPort : socksUpPort, username: USER, password: PASS }, 0)
        // Port 0 is not allowed by the app, but lets tests grab a free port.
        await relay.start()
      })
      after(() => relay.stop())

      const port = (): number => ((relay as unknown as { server: net.Server }).server.address() as net.AddressInfo).port

      test('tunnels HTTP CONNECT', async () => {
        const res = jsonBody(await viaConnect(port(), targetPort))
        assert.equal(res.url, '/tunnel?x=1')
        assert.equal(res.proxyAuth, null, 'credentials must never leak to the destination')
      })

      test('accepts SOCKS5 from apps and forwards bodies', async () => {
        const res = jsonBody(await viaSocks(port(), targetPort))
        assert.equal(res.method, 'POST')
        assert.equal(res.body, 'hello')
      })

      test('forwards plain HTTP absolute-URI requests', async () => {
        const raw = await rawRequest(port(), `GET http://127.0.0.1:${targetPort}/plain HTTP/1.1\r\nHost: 127.0.0.1:${targetPort}\r\nProxy-Connection: keep-alive\r\n\r\n`)
        assert.match(raw, /^HTTP\/1\.1 200/)
        const res = jsonBody(raw)
        assert.equal(res.url, '/plain')
        assert.equal(res.proxyAuth, null)
      })

      test('counts traffic and remembers destinations', () => {
        assert.ok(relay.stats.bytesDown > 0 && relay.stats.bytesUp > 0)
        assert.ok(relay.stats.totalConnections >= 3)
        assert.ok(relay.stats.recentHosts.length > 0)
      })

      test('reports bad credentials as a 502 with a clear reason', async () => {
        relay.setUpstream({ protocol: upstreamKind, host: '127.0.0.1', port: upstreamKind === 'http' ? httpUpPort : socksUpPort, username: USER, password: 'wrong_pw' })
        const raw = await rawRequest(port(), `CONNECT 127.0.0.1:${targetPort} HTTP/1.1\r\n\r\n`)
        assert.match(raw, /^HTTP\/1\.1 502/)
        assert.match(raw, /credentials/)
        relay.setUpstream({ protocol: upstreamKind, host: '127.0.0.1', port: upstreamKind === 'http' ? httpUpPort : socksUpPort, username: USER, password: PASS })
      })
    })
  }

  describe('per-site failures', () => {
    let relay: Relay
    const port = (): number => ((relay as unknown as { server: net.Server }).server.address() as net.AddressInfo).port
    before(async () => {
      relay = new Relay({ protocol: 'http', host: '127.0.0.1', port: httpUpPort, username: USER, password: PASS }, 0)
      await relay.start()
    })
    after(() => relay.stop())

    test('retries a transient 503 once and succeeds', async () => {
      const raw = await rawRequest(port(), `CONNECT flaky.test:${targetPort} HTTP/1.1\r\n\r\n`)
      assert.match(raw, /^HTTP\/1\.1 200/)
      assert.equal(relay.stats.errors, 0)
    })

    test('reports a site that stays unreachable as non-fatal', async () => {
      const raw = await rawRequest(port(), `CONNECT dead.test:443 HTTP/1.1\r\n\r\n`)
      assert.match(raw, /^HTTP\/1\.1 502/)
      assert.match(relay.stats.lastError ?? '', /dead\.test couldn't be reached/)
      assert.equal(relay.stats.lastErrorFatal, false)
    })

    test('ignores clients that hang up before sending a request', async () => {
      const before = relay.stats.errors
      await new Promise<void>((resolve) => {
        const s = net.connect(port(), '127.0.0.1', () => s.end())
        s.on('close', () => resolve())
      })
      await new Promise((r) => setTimeout(r, 50))
      assert.equal(relay.stats.errors, before)
    })

    test('marks bad credentials as fatal', async () => {
      relay.setUpstream({ protocol: 'http', host: '127.0.0.1', port: httpUpPort, username: USER, password: 'nope' })
      await rawRequest(port(), `CONNECT 127.0.0.1:${targetPort} HTTP/1.1\r\n\r\n`)
      assert.equal(relay.stats.lastErrorFatal, true)
    })
  })

  test('upstreams received the configured credentials', () => {
    assert.ok(httpSeen.includes(`Basic ${Buffer.from(`${USER}:${PASS}`).toString('base64')}`))
    assert.ok(socksSeen.includes(`${USER}:${PASS}`))
  })

  test('reports a busy local port clearly', async () => {
    const blocker = net.createServer()
    const busy = await listen(blocker)
    const r = new Relay({ protocol: 'http', host: '127.0.0.1', port: 1, username: '', password: '' }, busy)
    await assert.rejects(r.start(), /already in use/)
    blocker.close()
  })
})
