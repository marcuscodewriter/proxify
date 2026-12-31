import net from 'node:net'
import type { RelayStats } from '../shared/types'
import type { Upstream } from '../shared/proxyString'

const HANDSHAKE_TIMEOUT_MS = 20_000
const MAX_HEADER_BYTES = 64 * 1024
const RETRY_STATUSES = new Set([502, 503, 504])

/**
 * A failure talking to the upstream. `fatal` means every connection will fail (bad credentials,
 * gateway unreachable); otherwise only this destination failed through the current exit IP.
 */
export class TunnelError extends Error {
  constructor(
    message: string,
    readonly fatal: boolean,
    readonly status?: number
  ) {
    super(message)
  }
}

/** Accumulates socket data so handshakes can read exact byte counts. */
class SocketReader {
  private buf = Buffer.alloc(0)
  private waiter: (() => void) | null = null
  private failure: Error | null = null
  private readonly onData = (chunk: Buffer): void => {
    this.buf = Buffer.concat([this.buf, chunk])
    this.wake()
  }
  private readonly onEnd = (): void => this.fail(new Error('Connection closed during handshake'))
  private readonly onError = (err: Error): void => this.fail(err)

  constructor(private readonly socket: net.Socket) {
    socket.on('data', this.onData)
    socket.on('end', this.onEnd)
    socket.on('error', this.onError)
  }

  private wake(): void {
    const w = this.waiter
    this.waiter = null
    w?.()
  }

  private fail(err: Error): void {
    this.failure ??= err
    this.wake()
  }

  private async waitFor(ready: () => boolean): Promise<void> {
    while (!ready()) {
      if (this.failure) throw this.failure
      await new Promise<void>((resolve) => (this.waiter = resolve))
    }
  }

  async read(n: number): Promise<Buffer> {
    await this.waitFor(() => this.buf.length >= n)
    const out = this.buf.subarray(0, n)
    this.buf = this.buf.subarray(n)
    return out
  }

  /** Reads an HTTP header block, tolerating bare LF line endings (some proxy gateways send them). */
  async readHeaders(): Promise<string> {
    let end = -1
    await this.waitFor(() => {
      const crlf = this.buf.indexOf('\r\n\r\n')
      const lf = this.buf.indexOf('\n\n')
      if (crlf !== -1 && (lf === -1 || crlf + 2 <= lf)) end = crlf + 4
      else if (lf !== -1) end = lf + 2
      else end = -1
      if (end === -1 && this.buf.length > MAX_HEADER_BYTES) throw new Error('Header too large')
      return end !== -1
    })
    const out = this.buf.subarray(0, end)
    this.buf = this.buf.subarray(end)
    return out.toString('latin1')
  }

  /** Stops buffering and returns any bytes read past the handshake. */
  detach(): Buffer {
    this.socket.off('data', this.onData)
    this.socket.off('end', this.onEnd)
    this.socket.off('error', this.onError)
    const rest = this.buf
    this.buf = Buffer.alloc(0)
    return rest
  }
}

function connectTcp(host: string, port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const s = net.connect({ host, port })
    s.setNoDelay(true)
    const timer = setTimeout(() => {
      s.destroy()
      reject(new Error(`Timed out connecting to ${host}:${port}`))
    }, HANDSHAKE_TIMEOUT_MS)
    s.once('connect', () => {
      clearTimeout(timer)
      resolve(s)
    })
    s.once('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
  })
}

function socksAddress(host: string): Buffer {
  if (net.isIPv4(host)) return Buffer.from([0x01, ...host.split('.').map(Number)])
  if (net.isIPv6(host)) {
    const full = expandIPv6(host)
    const bytes = full.split(':').flatMap((g) => {
      const v = parseInt(g, 16)
      return [v >> 8, v & 0xff]
    })
    return Buffer.from([0x04, ...bytes])
  }
  const name = Buffer.from(host)
  return Buffer.concat([Buffer.from([0x03, name.length]), name])
}

function expandIPv6(addr: string): string {
  const [head, tail] = addr.split('::')
  const h = head ? head.split(':') : []
  const t = tail !== undefined && tail ? tail.split(':') : []
  const fill = tail !== undefined ? new Array(8 - h.length - t.length).fill('0') : []
  return [...h, ...fill, ...t].map((g) => g.padStart(4, '0')).join(':')
}

/** Opens a tunnel to host:port, retrying once when the gateway reports a transient failure. */
export async function openTunnel(up: Upstream, host: string, port: number): Promise<{ socket: net.Socket; head: Buffer }> {
  try {
    return await openTunnelOnce(up, host, port)
  } catch (e) {
    if (!(e instanceof TunnelError) || e.status === undefined || !RETRY_STATUSES.has(e.status)) throw e
    await new Promise((r) => setTimeout(r, 300))
    return openTunnelOnce(up, host, port)
  }
}

function describeRefusal(status: number, host: string, line: string): TunnelError {
  if (status === 407) return new TunnelError('The proxy rejected the credentials (407)', true, status)
  if (status === 402) return new TunnelError('No traffic left on your plan (402)', true, status)
  if (RETRY_STATUSES.has(status)) return new TunnelError(`${host} couldn't be reached through the current IP (${status})`, false, status)
  if (status === 403) return new TunnelError(`${host} is blocked by the proxy network (403)`, false, status)
  return new TunnelError(`${host}: proxy refused the connection (${line})`, false, status)
}

async function openTunnelOnce(up: Upstream, host: string, port: number): Promise<{ socket: net.Socket; head: Buffer }> {
  let socket: net.Socket
  try {
    socket = await connectTcp(up.host, up.port)
  } catch (e) {
    throw new TunnelError(`Can't reach the proxy server: ${e instanceof Error ? e.message : String(e)}`, true)
  }
  socket.setTimeout(HANDSHAKE_TIMEOUT_MS, () => socket.destroy(new Error('Upstream handshake timed out')))
  const reader = new SocketReader(socket)
  try {
    if (up.protocol === 'http') {
      const target = net.isIPv6(host) ? `[${host}]:${port}` : `${host}:${port}`
      const auth = up.username ? `Proxy-Authorization: Basic ${Buffer.from(`${up.username}:${up.password}`).toString('base64')}\r\n` : ''
      socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${auth}Proxy-Connection: keep-alive\r\n\r\n`)
      const header = await reader.readHeaders()
      const status = Number(header.split(' ')[1])
      if (status !== 200) throw describeRefusal(status, host, header.split(/\r?\n/)[0])
    } else {
      const methods = up.username ? [0x00, 0x02] : [0x00]
      socket.write(Buffer.from([0x05, methods.length, ...methods]))
      const [, method] = await reader.read(2)
      if (method === 0x02) {
        const u = Buffer.from(up.username)
        const p = Buffer.from(up.password)
        socket.write(Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([p.length]), p]))
        const [, status] = await reader.read(2)
        if (status !== 0x00) throw new TunnelError('The proxy rejected the credentials (SOCKS5)', true)
      } else if (method !== 0x00) {
        throw new TunnelError('The proxy server offered no acceptable SOCKS5 login method', true)
      }
      const portBuf = Buffer.alloc(2)
      portBuf.writeUInt16BE(port)
      socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), socksAddress(host), portBuf]))
      const [, rep, , atyp] = await reader.read(4)
      if (rep !== 0x00) throw new TunnelError(`${host} couldn't be reached through the current IP (SOCKS5 code ${rep})`, false)
      if (atyp === 0x01) await reader.read(4 + 2)
      else if (atyp === 0x04) await reader.read(16 + 2)
      else if (atyp === 0x03) await reader.read((await reader.read(1))[0] + 2)
    }
    socket.setTimeout(0)
    return { socket, head: reader.detach() }
  } catch (e) {
    reader.detach()
    socket.destroy()
    if (e instanceof TunnelError) throw e
    throw new TunnelError(`Proxy handshake failed: ${e instanceof Error ? e.message : String(e)}`, true)
  }
}

function emptyStats(): RelayStats {
  return {
    bytesUp: 0,
    bytesDown: 0,
    rateUp: 0,
    rateDown: 0,
    connections: 0,
    totalConnections: 0,
    errors: 0,
    lastError: null,
    lastErrorAt: null,
    lastErrorFatal: false,
    recentHosts: []
  }
}

/**
 * A local, credential-free proxy listening on 127.0.0.1 that speaks both HTTP (CONNECT + absolute-URI)
 * and SOCKS5 on the same port, and forwards everything through the authenticated upstream.
 */
export class Relay {
  readonly stats: RelayStats = emptyStats()
  private server: net.Server | null = null
  private sockets = new Set<net.Socket>()
  private lastSample = { up: 0, down: 0, at: Date.now() }

  constructor(
    private upstream: Upstream,
    readonly port: number
  ) {}

  /** Open connections are dropped when the exit changes, so the app reconnects on the new IP straight away. */
  setUpstream(up: Upstream): void {
    const prev = this.upstream
    this.upstream = up
    const same = prev.protocol === up.protocol && prev.host === up.host && prev.port === up.port && prev.username === up.username && prev.password === up.password
    if (same) return
    for (const s of this.sockets) s.destroy()
    this.sockets.clear()
  }

  get upstreamNow(): Upstream {
    return this.upstream
  }

  get listening(): boolean {
    return !!this.server?.listening
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = net.createServer((client) => this.handle(client))
      server.once('error', (e: NodeJS.ErrnoException) => {
        reject(e.code === 'EADDRINUSE' ? new Error(`Local port ${this.port} is already in use by another program`) : e)
      })
      server.listen(this.port, '127.0.0.1', () => {
        this.server = server
        server.on('error', () => undefined)
        resolve()
      })
    })
  }

  async stop(): Promise<void> {
    for (const s of this.sockets) s.destroy()
    this.sockets.clear()
    const server = this.server
    this.server = null
    if (server) await new Promise<void>((r) => server.close(() => r()))
  }

  /** Updates bytes/sec figures; call roughly once per second. */
  sample(): void {
    const now = Date.now()
    const dt = Math.max(0.001, (now - this.lastSample.at) / 1000)
    this.stats.rateUp = (this.stats.bytesUp - this.lastSample.up) / dt
    this.stats.rateDown = (this.stats.bytesDown - this.lastSample.down) / dt
    this.lastSample = { up: this.stats.bytesUp, down: this.stats.bytesDown, at: now }
  }

  private track(socket: net.Socket): void {
    this.sockets.add(socket)
    socket.once('close', () => this.sockets.delete(socket))
  }

  /** Only upstream failures are reported; clients hanging up mid-handshake is normal browser behaviour. */
  private noteError(err: unknown): void {
    if (!(err instanceof TunnelError)) return
    this.stats.errors++
    this.stats.lastError = err.message
    this.stats.lastErrorAt = Date.now()
    this.stats.lastErrorFatal = err.fatal
  }

  private noteHost(host: string, port: number): void {
    const label = port === 443 || port === 80 ? host : `${host}:${port}`
    const list = this.stats.recentHosts.filter((h) => h !== label)
    list.unshift(label)
    this.stats.recentHosts = list.slice(0, 8)
  }

  private async handle(client: net.Socket): Promise<void> {
    this.track(client)
    client.setNoDelay(true)
    client.setTimeout(HANDSHAKE_TIMEOUT_MS, () => client.destroy())
    client.on('error', () => undefined)
    const reader = new SocketReader(client)
    try {
      const [first] = await reader.read(1)
      if (first === 0x05) await this.handleSocks(client, reader)
      else await this.handleHttp(client, reader, Buffer.from([first]))
    } catch (e) {
      this.noteError(e)
      reader.detach()
      client.destroy()
    }
  }

  private splice(client: net.Socket, upstream: net.Socket, clientHead: Buffer, upstreamHead: Buffer): void {
    this.track(upstream)
    client.setTimeout(0)
    this.stats.connections++
    this.stats.totalConnections++
    let closed = false
    const close = (): void => {
      if (closed) return
      closed = true
      this.stats.connections--
      client.destroy()
      upstream.destroy()
    }
    upstream.on('error', close)
    client.on('error', close)
    upstream.on('close', close)
    client.on('close', close)
    client.on('data', (d: Buffer) => (this.stats.bytesUp += d.length))
    upstream.on('data', (d: Buffer) => (this.stats.bytesDown += d.length))
    if (upstreamHead.length) {
      this.stats.bytesDown += upstreamHead.length
      client.write(upstreamHead)
    }
    if (clientHead.length) {
      this.stats.bytesUp += clientHead.length
      upstream.write(clientHead)
    }
    client.pipe(upstream)
    upstream.pipe(client)
  }

  private async handleSocks(client: net.Socket, reader: SocketReader): Promise<void> {
    const [nMethods] = await reader.read(1)
    await reader.read(nMethods)
    client.write(Buffer.from([0x05, 0x00]))
    const [, cmd, , atyp] = await reader.read(4)
    let host: string
    if (atyp === 0x01) host = [...(await reader.read(4))].join('.')
    else if (atyp === 0x03) host = (await reader.read((await reader.read(1))[0])).toString()
    else if (atyp === 0x04) {
      const b = await reader.read(16)
      host = Array.from({ length: 8 }, (_, i) => b.readUInt16BE(i * 2).toString(16)).join(':')
    } else throw new Error('Unsupported SOCKS5 address type')
    const port = (await reader.read(2)).readUInt16BE(0)
    const reply = (code: number): Buffer => Buffer.from([0x05, code, 0x00, 0x01, 0, 0, 0, 0, 0, 0])

    if (cmd !== 0x01) {
      client.end(reply(0x07))
      throw new Error('Only SOCKS5 CONNECT is supported by the local relay')
    }
    this.noteHost(host, port)
    let tunnel
    try {
      tunnel = await openTunnel(this.upstream, host, port)
    } catch (e) {
      client.end(reply(0x05))
      throw e
    }
    client.write(reply(0x00))
    this.splice(client, tunnel.socket, reader.detach(), tunnel.head)
  }

  private async handleHttp(client: net.Socket, reader: SocketReader, firstByte: Buffer): Promise<void> {
    const head = firstByte.toString('latin1') + (await reader.readHeaders())
    const [requestLine, ...headerLines] = head.split(/\r?\n/).filter((l) => l !== '')
    const [method, target, version] = requestLine.split(' ')

    if (method === 'CONNECT') {
      const m = target.match(/^\[?([^\]]+?)\]?:(\d+)$/)
      if (!m) throw new Error(`Bad CONNECT target ${target}`)
      const host = m[1]
      const port = Number(m[2])
      this.noteHost(host, port)
      let tunnel
      try {
        tunnel = await openTunnel(this.upstream, host, port)
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        client.end(`HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(msg)}\r\n\r\n${msg}`)
        throw e
      }
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      this.splice(client, tunnel.socket, reader.detach(), tunnel.head)
      return
    }

    let url: URL
    try {
      url = new URL(target)
    } catch {
      const body = 'Proxify is running. Configure your application to use this address as its proxy.'
      client.end(`HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`)
      reader.detach()
      return
    }
    const port = Number(url.port) || (url.protocol === 'https:' ? 443 : 80)
    this.noteHost(url.hostname, port)

    // One request per connection keeps credential injection simple for plain-HTTP traffic.
    const headers = headerLines.filter((l) => !/^(proxy-connection|proxy-authorization|connection|keep-alive):/i.test(l))
    headers.push('Connection: close')

    let upstream: net.Socket
    let upstreamHead: Buffer
    let requestHead: string
    if (this.upstream.protocol === 'http') {
      try {
        upstream = await connectTcp(this.upstream.host, this.upstream.port)
      } catch (e) {
        throw new TunnelError(`Can't reach the proxy server: ${e instanceof Error ? e.message : String(e)}`, true)
      }
      upstreamHead = Buffer.alloc(0)
      if (this.upstream.username) {
        headers.push(`Proxy-Authorization: Basic ${Buffer.from(`${this.upstream.username}:${this.upstream.password}`).toString('base64')}`)
      }
      requestHead = `${method} ${target} ${version}\r\n${headers.join('\r\n')}\r\n\r\n`
    } else {
      const tunnel = await openTunnel(this.upstream, url.hostname, port)
      upstream = tunnel.socket
      upstreamHead = tunnel.head
      requestHead = `${method} ${url.pathname}${url.search} ${version}\r\n${headers.join('\r\n')}\r\n\r\n`
    }
    upstream.write(requestHead, 'latin1')
    this.stats.bytesUp += Buffer.byteLength(requestHead, 'latin1')
    this.splice(client, upstream, reader.detach(), upstreamHead)
  }
}
