import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { after, before, describe, test } from 'node:test'
import { instanceProfileDir, nextPort, withInstances } from '../src/main/apps.ts'
import { Relay } from '../src/main/relay.ts'
import type { AppTarget } from '../src/shared/types.ts'

const base = (over: Partial<AppTarget>): AppTarget => ({
  id: 'edge',
  name: 'Microsoft Edge',
  kind: 'chromium',
  exePath: 'msedge.exe',
  args: '',
  processNames: [],
  builtIn: true,
  profileId: 'p1',
  localPort: 24002,
  enabled: false,
  instances: [],
  ...over
})

describe('app windows', () => {
  test('an existing browser becomes its first window, keeping its proxy and port', () => {
    const app = withInstances(base({}), [])
    assert.deepEqual(app.instances, [{ id: 'main', name: 'Window 1', profileId: 'p1', localPort: 24002 }])
  })

  test('custom apps call them instances; system targets have none', () => {
    assert.equal(withInstances(base({ kind: 'custom' }), []).instances[0].name, 'Instance 1')
    assert.deepEqual(withInstances(base({ kind: 'system', id: 'system' }), []).instances, [])
  })

  test('new ports skip every window of every app', () => {
    const apps = [
      base({ id: 'system', kind: 'system', localPort: 24001 }),
      base({ localPort: 24002, instances: [{ id: 'main', name: 'Window 1', profileId: null, localPort: 24002 }, { id: 'b', name: 'Window 2', profileId: null, localPort: 24003 }] })
    ]
    assert.equal(nextPort(apps), 24004)
  })

  test('each window has its own browser profile; the first keeps the original folder', () => {
    assert.equal(instanceProfileDir('/p', 'edge', 'main'), path.join('/p', 'edge'))
    assert.equal(instanceProfileDir('/p', 'edge', 'x1'), path.join('/p', 'edge--x1'))
  })
})

describe('switching a window to another proxy', () => {
  let upstream: http.Server
  let target: net.Server
  let upPort = 0
  let targetPort = 0

  before(async () => {
    target = net.createServer((s) => s.on('data', (d) => s.write(d)))
    upstream = http.createServer()
    upstream.on('connect', (req, socket) => {
      const [, port] = req.url!.split(':')
      const out = net.connect(Number(port), '127.0.0.1', () => {
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        out.pipe(socket)
        socket.pipe(out)
      })
      out.on('error', () => socket.destroy())
      socket.on('error', () => out.destroy())
    })
    targetPort = await new Promise((r) => target.listen(0, '127.0.0.1', () => r((target.address() as net.AddressInfo).port)))
    upPort = await new Promise((r) => upstream.listen(0, '127.0.0.1', () => r((upstream.address() as net.AddressInfo).port)))
  })
  after(() => {
    upstream.close()
    target.close()
  })

  async function openTunnel(relayPort: number): Promise<net.Socket> {
    const s = net.connect(relayPort, '127.0.0.1')
    await new Promise((r) => s.once('connect', r))
    s.write(`CONNECT 127.0.0.1:${targetPort} HTTP/1.1\r\nHost: x\r\n\r\n`)
    await new Promise<void>((resolve) => {
      let buf = ''
      const on = (d: Buffer): void => {
        buf += d
        if (buf.includes('\r\n\r\n')) {
          s.off('data', on)
          resolve()
        }
      }
      s.on('data', on)
    })
    return s
  }

  const closed = (s: net.Socket, ms: number): Promise<boolean> =>
    new Promise((r) => {
      if (s.destroyed) return r(true)
      const t = setTimeout(() => r(false), ms)
      s.once('close', () => {
        clearTimeout(t)
        r(true)
      })
    })

  test('open connections are dropped only when the exit actually changes', async () => {
    const up = { protocol: 'http' as const, host: '127.0.0.1', port: upPort, username: 'u-sid-aaa', password: 'pw' }
    const relay = new Relay(up, 0)
    await relay.start()
    const port = (relay as unknown as { server: net.Server }).server.address() as net.AddressInfo
    try {
      const a = await openTunnel(port.port)
      relay.setUpstream({ ...up })
      assert.equal(await closed(a, 300), false, 'same proxy keeps the connection')
      relay.setUpstream({ ...up, username: 'u-sid-bbb' })
      assert.equal(await closed(a, 1000), true, 'new proxy drops the old connection')
      const b = await openTunnel(port.port)
      assert.equal(b.destroyed, false, 'new connections work on the new proxy')
      b.destroy()
    } finally {
      await relay.stop()
    }
  })
})
