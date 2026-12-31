import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import type http from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, describe, test } from 'node:test'
import type { Account, AuthResult, LocationOption, ProxySpec, Upstream, UsageReport, VerifyResult } from '../../src/shared/api.ts'
import { formatTtl } from '../../src/shared/proxyString.ts'
import { createApp, type AppDeps } from '../src/app.ts'
import { applyPendingRestore, Backups, downloadBackup, openBackup, RESTORE_FILE, sealBackup, signV4 } from '../src/backup.ts'
import { StripeBilling } from '../src/billing/stripe.ts'
import { Db } from '../src/db.ts'
import { GB, PlanCatalog } from '../src/plans.ts'
import { buildGatewayUsername } from '../src/providers/nodemaven.ts'
import type { ProxyAccount, ProxyProvider } from '../src/providers/types.ts'
import { DatabaseSync } from 'node:sqlite'
import { Accounts } from '../src/accounts.ts'
import { EmailCodes } from '../src/codes.ts'
import { createOAuthProviders } from '../src/oauth.ts'
import type { Mailer, MailMessage } from '../src/mail.ts'
import { Site } from '../src/site.ts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

class FakeProvider implements ProxyProvider {
  accounts = new Map<string, ProxyAccount & { limit: number; used: number }>()
  async createAccount(limit: number): Promise<ProxyAccount> {
    const a = { id: crypto.randomUUID(), username: `pfy${this.accounts.size}user`, password: 'secret_pw_123', limit, used: 0 }
    this.accounts.set(a.id, a)
    return a
  }
  async setTrafficLimit(id: string, bytes: number): Promise<void> {
    this.accounts.get(id)!.limit = bytes
  }
  async addTraffic(id: string, bytes: number): Promise<void> {
    this.accounts.get(id)!.limit += bytes
  }
  async resetUsage(id: string): Promise<void> {
    this.accounts.get(id)!.used = 0
  }
  async setPassword(id: string, password: string): Promise<void> {
    this.accounts.get(id)!.password = password
  }
  async accountUsage(id: string): Promise<{ used: number; limit: number }> {
    const a = this.accounts.get(id)!
    return { used: a.used, limit: a.limit }
  }
  upstream(account: { username: string; password: string }, spec: ProxySpec): Upstream {
    return { protocol: spec.protocol, host: 'gate.example.test', port: 8080, username: buildGatewayUsername(account.username, spec), password: account.password }
  }
  async locations(): Promise<LocationOption[]> {
    return [{ code: 'us', name: 'United States' }]
  }
  async verify(): Promise<VerifyResult> {
    return { ok: true, exitIp: '1.2.3.4', observed: { country: 'US' }, mismatched: [], latencyMs: 100, error: null }
  }
  async usage(): Promise<UsageReport> {
    return { labels: [], data: [], domains: [] }
  }
  async balance(): Promise<number | null> {
    return 1000 * GB
  }
}

class CaptureMailer implements Mailer {
  sent: MailMessage[] = []
  async send(msg: MailMessage): Promise<void> {
    this.sent.push(msg)
  }
  lastCode(to: string): string {
    const msg = this.sent.filter((m) => m.to === to).pop()
    assert.ok(msg, `no email sent to ${to}`)
    return /\b(\d{6})\b/.exec(msg.text)![1]
  }
}

const spec: ProxySpec = {
  kind: 'residential',
  protocol: 'http',
  country: 'us',
  region: 'california',
  city: 'los_angeles',
  zip: '',
  carrier: '',
  ipv4Only: false,
  session: 'sticky',
  ttlSeconds: 1800,
  sid: 'abc123def4567',
  filter: 'quality'
}

const wrong = (code: string): string => String((Number(code) + 1) % 1_000_000).padStart(6, '0')

type Call = <T>(method: string, path: string, opts?: { token?: string; body?: unknown }) => Promise<{ status: number; data: T; text: string }>

/** Starts a server on a random port for one describe block. */
function testServer(deps: { db: Db; provider: ProxyProvider; mailer: Mailer } & Partial<AppDeps>): { call: Call; base: () => string } {
  let server: http.Server
  let base = ''
  before(async () => {
    server = createApp({ ...deps, catalog: new PlanCatalog(), billing: { mode: 'dev' }, publicUrl: 'http://placeholder', adminToken: 'admin-secret' })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  after(() => server.close())
  const call: Call = async <T,>(method: string, path: string, opts: { token?: string; body?: unknown } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}), ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    })
    const text = await res.text()
    let data: T
    try {
      data = JSON.parse(text) as T
    } catch {
      data = undefined as T
    }
    return { status: res.status, data, text }
  }
  return { call, base: () => base }
}

describe('Proxify server', () => {
  const provider = new FakeProvider()
  const mailer = new CaptureMailer()
  const db = new Db(':memory:', crypto.randomBytes(32))
  const srv = testServer({ db, provider, mailer })
  const call = srv.call
  let base = ''
  before(() => {
    base = srv.base()
  })

  let token = ''

  test('signs up, rejects duplicates and bad passwords', async () => {
    const r = await call<AuthResult>('POST', '/v1/auth/signup', { body: { name: 'Ana', email: 'Ana@Example.com', password: 'correct horse', acceptTerms: true } })
    assert.equal(r.status, 201)
    assert.equal(r.data.account.user.email, 'ana@example.com')
    assert.equal(r.data.account.user.emailVerified, false)
    assert.equal(r.data.account.canConnect, false)
    assert.equal(r.data.account.termsAccepted, true)
    token = r.data.token
    assert.equal((await call('POST', '/v1/auth/signup', { body: { email: 'ana@example.com', password: 'another pw', acceptTerms: true } })).status, 409)
    assert.equal((await call('POST', '/v1/auth/signup', { body: { email: 'b@example.com', password: 'short', acceptTerms: true } })).status, 400)
  })

  test('sign-up requires accepting the Terms and records when', async () => {
    const missing = await call<{ error: { code: string } }>('POST', '/v1/auth/signup', { body: { email: 'noterms@example.com', password: 'password123' } })
    assert.equal(missing.status, 400)
    assert.equal(missing.data.error.code, 'terms_required')
    assert.equal(db.userByEmail('noterms@example.com'), undefined)
    const ana = db.userByEmail('ana@example.com')!
    assert.ok(ana.terms_accepted_at && Date.now() - ana.terms_accepted_at < 60_000)
    assert.equal(ana.terms_version, '2026-12-11')
    const meta = await call<{ termsUrl: string; termsVersion: string }>('GET', '/v1/meta')
    assert.equal(meta.data.termsUrl, 'http://placeholder/terms')
    assert.equal(meta.data.termsVersion, '2026-12-11')
  })

  test('requires a verified email before buying', async () => {
    const blocked = await call<{ error: { code: string } }>('POST', '/v1/billing/checkout', { token, body: { kind: 'plan', id: 'pro' } })
    assert.equal(blocked.status, 403)
    assert.equal(blocked.data.error.code, 'email_unverified')
    const code = mailer.lastCode('ana@example.com')
    assert.equal((await call('POST', '/v1/auth/verify-email', { token, body: { code: wrong(code) } })).status, 400)
    const ok = await call<Account>('POST', '/v1/auth/verify-email', { token, body: { code } })
    assert.equal(ok.status, 200)
    assert.equal(ok.data.user.emailVerified, true)
  })

  test('logs in with the right password only', async () => {
    assert.equal((await call('POST', '/v1/auth/login', { body: { email: 'ana@example.com', password: 'wrong password' } })).status, 401)
    const r = await call<AuthResult>('POST', '/v1/auth/login', { body: { email: 'ANA@example.com', password: 'correct horse' } })
    assert.equal(r.status, 200)
    assert.ok(r.data.token)
  })

  test('requires a session for account endpoints', async () => {
    assert.equal((await call('GET', '/v1/me')).status, 401)
    assert.equal((await call('GET', '/v1/me', { token: 'nope' })).status, 401)
  })

  test('refuses proxy credentials without a plan', async () => {
    const r = await call<{ error: { message: string } }>('POST', '/v1/proxy/upstream', { token, body: spec })
    assert.equal(r.status, 402)
    assert.match(r.data.error.message, /plan/)
  })

  test('buying a plan creates a limited provider account', async () => {
    const start = await call<{ url: string; id: string }>('POST', '/v1/billing/checkout', { token, body: { kind: 'plan', id: 'pro' } })
    assert.equal(start.status, 200)
    assert.match(start.data.url, /\/dev\/checkout\//)
    const pageHtml = await (await fetch(`${base}/dev/checkout/${start.data.id}`)).text()
    assert.match(pageHtml, /Pay \$85\.00/)
    await fetch(`${base}/dev/checkout/${start.data.id}/confirm`, { method: 'POST' })
    await fetch(`${base}/dev/checkout/${start.data.id}/confirm`, { method: 'POST' })

    const me = await call<Account>('GET', '/v1/me', { token })
    assert.equal(me.data.subscription.status, 'active')
    assert.equal(me.data.subscription.planName, 'Pro')
    assert.equal(me.data.traffic?.limit, 20 * GB)
    assert.equal(me.data.canConnect, true)
    assert.equal(provider.accounts.size, 1, 'confirming twice must not create a second account')
  })

  test('hands out upstream credentials built server-side', async () => {
    const r = await call<Upstream>('POST', '/v1/proxy/upstream', { token, body: spec })
    assert.equal(r.status, 200)
    assert.equal(r.data.host, 'gate.example.test')
    assert.match(r.data.username, /^pfy0user-country-us-region-california-city-los_angeles-sid-abc123def4567-ttl-30m-filter-medium$/)
  })

  test('rejects targeting values that could inject username options', async () => {
    const r = await call('POST', '/v1/proxy/upstream', { token, body: { ...spec, city: 'x-sid-evil' } })
    assert.equal(r.status, 400)
  })

  test('builds one upstream per session id from the same setup', async () => {
    const r = await call<Upstream[]>('POST', '/v1/proxy/upstreams', { token, body: { spec, sids: ['1fd298574b1d4', '92adaa29d3a14', '1fd298574b1d4'] } })
    assert.equal(r.status, 200)
    assert.deepEqual(
      r.data.map((u) => /-sid-(\w+)-/.exec(u.username)![1]),
      ['1fd298574b1d4', '92adaa29d3a14']
    )
    assert.equal((await call('POST', '/v1/proxy/upstreams', { token, body: { spec, sids: ['bad-sid'] } })).status, 400)
    assert.equal((await call('POST', '/v1/proxy/upstreams', { token, body: { spec, sids: Array.from({ length: 51 }, (_, i) => `s${i}`) } })).status, 400)
  })

  test('saved proxies keep their session list, with the active session always in it', async () => {
    const put = await call<{ sessions: string[] }>('PUT', '/v1/profiles/multi', { token, body: { ...spec, name: 'Multi', sessions: ['92adaa29d3a14'] } })
    assert.deepEqual(put.data.sessions, ['abc123def4567', '92adaa29d3a14'])
    const rotating = await call<{ sessions: string[] }>('PUT', '/v1/profiles/rot', { token, body: { ...spec, session: 'rotating', sid: '', name: 'Rot' } })
    assert.deepEqual(rotating.data.sessions, [])
    await call('DELETE', '/v1/profiles/multi', { token })
    await call('DELETE', '/v1/profiles/rot', { token })
  })

  test('traffic boosts add to the limit', async () => {
    const start = await call<{ id: string }>('POST', '/v1/billing/checkout', { token, body: { kind: 'addon', id: 'boost-5' } })
    await fetch(`${base}/dev/checkout/${start.data.id}/confirm`, { method: 'POST' })
    const me = await call<Account>('GET', '/v1/me?fresh=1', { token })
    assert.equal(me.data.traffic?.limit, 25 * GB)
  })

  test('syncs saved proxies per account', async () => {
    const put = await call('PUT', '/v1/profiles/p1', { token, body: { ...spec, name: 'LA sticky', color: '#8b5cf6' } })
    assert.equal(put.status, 200)
    const other = await call<AuthResult>('POST', '/v1/auth/signup', { body: { email: 'other@example.com', password: 'password123', acceptTerms: true } })
    assert.deepEqual((await call<unknown[]>('GET', '/v1/profiles', { token: other.data.token })).data, [])
    const list = await call<{ id: string; name: string }[]>('GET', '/v1/profiles', { token })
    assert.deepEqual(
      list.data.map((p) => [p.id, p.name]),
      [['p1', 'LA sticky']]
    )
    await call('DELETE', '/v1/profiles/p1', { token })
    assert.equal((await call<unknown[]>('GET', '/v1/profiles', { token })).data.length, 0)
  })

  test('canceling cuts off plan traffic at the provider', async () => {
    const portal = await call<{ url: string }>('POST', '/v1/billing/portal', { token })
    const id = portal.data.url.split('/').pop()
    await fetch(`${base}/dev/portal/${id}/cancel`, { method: 'POST' })
    const me = await call<Account>('GET', '/v1/me', { token })
    assert.equal(me.data.subscription.status, 'canceled')
    assert.equal(me.data.canConnect, false)
    assert.equal([...provider.accounts.values()][0].limit, 0)
    assert.equal((await call('POST', '/v1/proxy/upstream', { token, body: spec })).status, 402)
  })

  test('admin overview needs the admin token', async () => {
    assert.equal((await call('GET', '/v1/admin/overview', { token })).status, 401)
    const r = await call<{ users: number }>('GET', '/v1/admin/overview', { token: 'admin-secret' })
    assert.equal(r.data.users, 2)
  })
})

describe('pay as you go', () => {
  const provider = new FakeProvider()
  const mailer = new CaptureMailer()
  const db = new Db(':memory:', crypto.randomBytes(32))
  const { call, base } = testServer({ db, provider, mailer })
  let token = ''
  const account = (): { limit: number; used: number } => [...provider.accounts.values()][0]
  const me = async (): Promise<Account> => (await call<Account>('GET', '/v1/me?fresh=1', { token })).data
  const buy = async (kind: string, id: string): Promise<void> => {
    const start = await call<{ id: string }>('POST', '/v1/billing/checkout', { token, body: { kind, id } })
    assert.equal(start.status, 200)
    await fetch(`${base()}/dev/checkout/${start.data.id}/confirm`, { method: 'POST' })
  }
  const portal = async (action: 'renew' | 'cancel'): Promise<void> => {
    const id = (await call<{ url: string }>('POST', '/v1/billing/portal', { token })).data.url.split('/').pop()
    await fetch(`${base()}/dev/portal/${id}/${action}`, { method: 'POST' })
  }

  before(async () => {
    token = (await call<AuthResult>('POST', '/v1/auth/signup', { body: { email: 'payg@example.com', password: 'password123', acceptTerms: true } })).data.token
    await call('POST', '/v1/auth/verify-email', { token, body: { code: mailer.lastCode('payg@example.com') } })
  })

  test('lists pay-as-you-go packs and shows them on the test checkout', async () => {
    const catalog = (await call<{ payg: { id: string }[] }>('GET', '/v1/plans')).data
    assert.deepEqual(
      catalog.payg.map((p) => p.id),
      ['payg-1', 'payg-5', 'payg-10', 'payg-25']
    )
    const start = await call<{ id: string }>('POST', '/v1/billing/checkout', { token, body: { kind: 'payg', id: 'payg-5' } })
    const html = await (await fetch(`${base()}/dev/checkout/${start.data.id}`)).text()
    assert.match(html, /Pay-as-you-go traffic · 5 GB/)
    assert.match(html, /Pay \$30\.00</)
    assert.equal((await call('POST', '/v1/billing/checkout', { token, body: { kind: 'payg', id: 'nope' } })).status, 400)
  })

  test('credit works without a subscription', async () => {
    await buy('payg', 'payg-5')
    let m = await me()
    assert.equal(m.subscription.status, 'none')
    assert.equal(m.canConnect, true)
    assert.deepEqual(m.traffic, { limit: 5 * GB, used: 0, remaining: 5 * GB, paygRemaining: 5 * GB })
    assert.equal((await call('POST', '/v1/proxy/upstream', { token, body: spec })).status, 200)

    account().used = 5 * GB
    m = await me()
    assert.equal(m.canConnect, false)
    assert.match(m.reason!, /pay-as-you-go traffic\. Buy more/)
  })

  test('topping up after running out starts a fresh count', async () => {
    account().used = 4 * GB
    await buy('payg', 'payg-1')
    assert.equal(account().limit, 2 * GB, '1 GB left over + 1 GB bought')
    assert.equal(account().used, 0)
    assert.equal((await me()).traffic?.paygRemaining, 2 * GB)
  })

  test('unused credit carries over into a plan and survives renewals', async () => {
    account().used = 1 * GB
    await buy('plan', 'starter')
    assert.equal(account().used, 0)
    assert.equal(account().limit, 6 * GB, '5 GB plan + 1 GB unused credit')

    account().used = 3 * GB
    assert.equal((await me()).traffic?.paygRemaining, 1 * GB, 'plan traffic is spent first')
    await portal('renew')
    assert.equal(account().limit, 6 * GB)

    account().used = 5.5 * GB
    assert.equal((await me()).traffic?.paygRemaining, 0.5 * GB)
    await portal('renew')
    assert.equal(account().limit, 5.5 * GB)
  })

  test('subscribers can top up credit, and canceling keeps it', async () => {
    await buy('payg', 'payg-1')
    assert.equal(account().limit, 6.5 * GB)
    account().used = 5 * GB
    await portal('cancel')
    const m = await me()
    assert.equal(m.subscription.status, 'canceled')
    assert.equal(m.canConnect, true)
    assert.equal(account().limit, 1.5 * GB)
    assert.equal(account().used, 0)
  })
})

describe('admin tools, Terms updates and app updates', () => {
  const provider = new FakeProvider()
  const mailer = new CaptureMailer()
  const db = new Db(':memory:', crypto.randomBytes(32))
  const { call, base } = testServer({ db, provider, mailer, downloadsUrl: 'https://downloads.example.test/v1.2.0/' })
  const ADMIN = 'admin-secret'
  let token = ''
  let userId = ''
  const account = (): ProxyAccount & { limit: number; used: number } => [...provider.accounts.values()][0]

  before(async () => {
    const r = await call<AuthResult>('POST', '/v1/auth/signup', { body: { email: 'abuser@example.com', password: 'password123', acceptTerms: true } })
    token = r.data.token
    userId = r.data.account.user.id
    await call('POST', '/v1/auth/verify-email', { token, body: { code: mailer.lastCode('abuser@example.com') } })
  })

  test('finds customers by part of their email', async () => {
    assert.equal((await call('GET', '/v1/admin/users?q=abuser', { token })).status, 401, 'customer tokens are not admin tokens')
    const r = await call<{ total: number; users: { id: string; email: string }[] }>('GET', '/v1/admin/users?q=ABUSER', { token: ADMIN })
    assert.equal(r.data.total, 1)
    assert.equal(r.data.users[0].id, userId)
    assert.equal((await call<{ total: number }>('GET', '/v1/admin/users?q=nobody%', { token: ADMIN })).data.total, 0, 'LIKE wildcards are matched literally')
  })

  test('grants and takes back pay-as-you-go credit', async () => {
    const grant = await call<{ changedBytes: number }>('POST', `/v1/admin/users/${userId}/credit`, { token: ADMIN, body: { gb: 3, note: 'welcome gift' } })
    assert.equal(grant.data.changedBytes, 3 * GB)
    assert.equal(account().limit, 3 * GB)
    assert.equal((await call<Account>('GET', '/v1/me?fresh=1', { token })).data.canConnect, true)

    account().used = 0.5 * GB
    const take = await call<{ changedBytes: number }>('POST', `/v1/admin/users/${userId}/credit`, { token: ADMIN, body: { gb: -10 } })
    assert.equal(take.data.changedBytes, -2.5 * GB, 'only unspent credit can be taken back')
    assert.equal(account().limit, 0.5 * GB)
    assert.equal((await call('POST', `/v1/admin/users/${userId}/credit`, { token: ADMIN, body: { gb: 0 } })).status, 400)

    await call('POST', `/v1/admin/users/${userId}/credit`, { token: ADMIN, body: { gb: 2 } })
    const detail = await call<{ log: { action: string; detail: string }[] }>('GET', `/v1/admin/users/${userId}`, { token: ADMIN })
    assert.deepEqual(
      detail.data.log.map((l) => l.detail),
      ['+2.00 GB pay-as-you-go credit', '-2.50 GB pay-as-you-go credit', '+3.00 GB pay-as-you-go credit · welcome gift']
    )
  })

  test('banning signs out, blocks sign-in and kills copied proxy strings', async () => {
    const before = (await call<Upstream>('POST', '/v1/proxy/upstream', { token, body: spec })).data.password
    assert.equal((await call('POST', `/v1/admin/users/${userId}/ban`, { token: ADMIN, body: {} })).status, 400, 'a reason is required')
    assert.equal((await call('POST', `/v1/admin/users/${userId}/ban`, { token: ADMIN, body: { reason: 'card testing' } })).status, 200)
    assert.notEqual(account().password, before)
    assert.equal((await call('GET', '/v1/me', { token })).status, 401)
    const login = await call<{ error: { code: string } }>('POST', '/v1/auth/login', { body: { email: 'abuser@example.com', password: 'password123' } })
    assert.equal(login.status, 403)
    assert.equal(login.data.error.code, 'account_suspended')

    await call('POST', `/v1/admin/users/${userId}/unban`, { token: ADMIN, body: {} })
    token = (await call<AuthResult>('POST', '/v1/auth/login', { body: { email: 'abuser@example.com', password: 'password123' } })).data.token
    const after = (await call<Upstream>('POST', '/v1/proxy/upstream', { token, body: spec })).data.password
    assert.equal(after, account().password, 'the app gets the new password; old copies stay dead')
  })

  test('changed Terms turn proxies off until accepted again', async () => {
    db.updateUser(userId, { terms_version: '2020-01-01' })
    let me = (await call<Account>('GET', '/v1/me', { token })).data
    assert.equal(me.termsAccepted, false)
    assert.equal(me.canConnect, false)
    assert.equal((await call('POST', '/v1/proxy/upstream', { token, body: spec })).status, 402)
    me = (await call<Account>('POST', '/v1/auth/accept-terms', { token, body: {} })).data
    assert.equal(me.termsAccepted, true)
    assert.equal(me.canConnect, true)
  })

  test('the update feed redirects to the downloads folder', async () => {
    const r = await fetch(`${base()}/v1/updates/latest.yml`, { redirect: 'manual' })
    assert.equal(r.status, 302)
    assert.equal(r.headers.get('location'), 'https://downloads.example.test/v1.2.0/latest.yml')
    assert.equal((await fetch(`${base()}/v1/updates/..%2Fsecret`, { redirect: 'manual' })).status, 404)
  })

  test('serves the admin page with a strict content policy', async () => {
    const r = await fetch(`${base()}/admin`)
    assert.equal(r.status, 200)
    assert.match(r.headers.get('content-security-policy')!, /default-src 'self'/)
    assert.match(await r.text(), /<script src="\/admin\/app.js">/)
    assert.equal((await fetch(`${base()}/admin/app.js`)).status, 200)
  })

  test('limits wrong admin tokens', async () => {
    let last = 0
    for (let i = 0; i < 11; i++) last = (await call('GET', '/v1/admin/overview', { token: `guess-${i}` })).status
    assert.equal(last, 429)
  })
})

describe('off-site backups', () => {
  test('signs requests exactly like AWS Signature V4', () => {
    const auth = signV4({
      method: 'GET',
      url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'),
      headers: {
        host: 'examplebucket.s3.amazonaws.com',
        range: 'bytes=0-9',
        'x-amz-content-sha256': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
        'x-amz-date': '20130524T000000Z'
      },
      payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      region: 'us-east-1',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'
    })
    assert.match(auth, /SignedHeaders=host;range;x-amz-content-sha256;x-amz-date/)
    assert.match(auth, /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/)
  })

  test('backups only open with the same DATA_KEY', async () => {
    const key = crypto.randomBytes(32)
    const sealed = await sealBackup(Buffer.from('hello database'), key)
    assert.equal((await openBackup(sealed, key)).toString(), 'hello database')
    await assert.rejects(openBackup(sealed, crypto.randomBytes(32)), /different DATA_KEY/)
  })

  test('uploads an encrypted, restorable snapshot to the bucket', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pfy-backup-'))
    const key = crypto.randomBytes(32)
    const db = new Db(path.join(dir, 'proxify.db'), key)
    db.createUser({ email: 'kept@example.com', name: '', passwordHash: 'x' })
    const uploads: { url: string; auth: string; body: Buffer }[] = []
    const bucket = (await import('node:http')).createServer(async (req, res) => {
      if (req.method === 'GET') {
        const found = uploads.find((u) => u.url === req.url)
        return found ? res.writeHead(200).end(found.body) : res.writeHead(404).end('NoSuchKey')
      }
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      uploads.push({ url: req.url!, auth: String(req.headers.authorization), body: Buffer.concat(chunks) })
      res.writeHead(200).end()
    })
    await new Promise<void>((r) => bucket.listen(0, '127.0.0.1', () => r()))
    try {
      const cfg = {
        endpoint: `http://127.0.0.1:${(bucket.address() as AddressInfo).port}`,
        bucket: 'my-backups',
        region: 'auto',
        accessKeyId: 'AK',
        secretAccessKey: 'SK',
        prefix: 'proxify/',
        intervalHours: 24
      }
      const backups = new Backups(db, key, dir, cfg)
      const r = await backups.runNow()
      assert.match(r.key, /^proxify\/proxify-\d{8}T\d{6}Z\.db\.gz\.enc$/)
      assert.equal(uploads.length, 1)
      assert.equal(uploads[0].url, `/my-backups/${r.key}`)
      assert.match(uploads[0].auth, /^AWS4-HMAC-SHA256 Credential=AK\/\d{8}\/auto\/s3\/aws4_request/)
      assert.ok(!uploads[0].body.includes('kept@example.com'), 'the bucket only sees ciphertext')

      assert.equal(backups.status().lastKey, r.key)
      assert.deepEqual(
        fs.readdirSync(dir).filter((f) => f.startsWith('.backup')),
        [],
        'the temporary snapshot is removed'
      )

      // Restore: stage the downloaded backup, then the next start swaps it in and keeps the old database.
      db.createUser({ email: 'after-backup@example.com', name: '', passwordHash: 'x' })
      db.close()
      fs.writeFileSync(path.join(dir, RESTORE_FILE), await openBackup(await downloadBackup(cfg, r.key), key))
      const kept = applyPendingRestore(dir)!
      assert.ok(fs.existsSync(kept))
      const check = new DatabaseSync(path.join(dir, 'proxify.db'))
      assert.deepEqual(
        (check.prepare('SELECT email FROM users').all() as { email: string }[]).map((u) => u.email),
        ['kept@example.com']
      )
      check.close()
      assert.equal(applyPendingRestore(dir), null, 'nothing happens without a staged file')
      await assert.rejects(downloadBackup(cfg, 'proxify/missing.db.gz.enc'), /404/)
    } finally {
      bucket.close()
      try {
        db.close()
      } catch {
        // Already closed for the restore.
      }
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('client address and website', () => {
  const db = new Db(':memory:', crypto.randomBytes(32))
  const siteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxify-site-'))
  fs.writeFileSync(path.join(siteDir, 'index.html'), '<a href="%DOWNLOADS_URL%Proxify-Setup-x64.exe">Windows</a>')
  fs.writeFileSync(path.join(siteDir, 'terms.html'), '<h1>Terms</h1>')
  fs.writeFileSync(path.join(siteDir, '404.html'), '<h1>Lost</h1>')
  fs.writeFileSync(path.join(os.tmpdir(), 'proxify-secret.txt'), 'secret')
  let server: http.Server
  let base = ''
  const start = async (trustProxy: number): Promise<void> => {
    server = createApp({
      db,
      provider: new FakeProvider(),
      mailer: new CaptureMailer(),
      catalog: new PlanCatalog(),
      billing: { mode: 'dev' },
      publicUrl: 'http://x',
      adminToken: 'x',
      trustProxy,
      site: new Site(siteDir, { DOWNLOADS_URL: 'https://downloads.example.test/latest/' })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  }
  after(() => server.close())

  test('serves the website with download links filled in, and keeps API errors as JSON', async () => {
    await start(1)
    const home = await fetch(`${base}/`)
    assert.equal(home.headers.get('content-type'), 'text/html; charset=utf-8')
    assert.equal(await home.text(), '<a href="https://downloads.example.test/latest/Proxify-Setup-x64.exe">Windows</a>')
    assert.equal(await (await fetch(`${base}/terms`)).text(), '<h1>Terms</h1>')
    const missing = await fetch(`${base}/nope`)
    assert.equal(missing.status, 404)
    assert.equal(await missing.text(), '<h1>Lost</h1>')
    assert.equal((await fetch(`${base}/..%2fproxify-secret.txt`)).status, 404)
    assert.equal((await fetch(`${base}/%2e%2e/proxify-secret.txt`)).status, 404)
    const api = await fetch(`${base}/v1/nope`)
    assert.equal(api.headers.get('content-type'), 'application/json')
    assert.equal((await (await fetch(`${base}/health`)).json() as { ok: boolean }).ok, true)
  })

  test('rate limits use the address the trusted proxies saw', async () => {
    // 20 sign-in attempts per address are allowed in 10 minutes.
    const login = (xff: string): Promise<Response> =>
      fetch(`${base}/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': xff }, body: '{"email":"a@b.co","password":"x"}' })
    for (let i = 0; i < 20; i++) assert.equal((await login(`forged-${i}, 198.51.100.7`)).status, 401)
    assert.equal((await login('forged-x, 198.51.100.7')).status, 429, 'forged leading entries are ignored')
    assert.equal((await login('198.51.100.8')).status, 401, 'another client is unaffected')

    server.close()
    await start(2)
    for (let i = 0; i < 20; i++) assert.equal((await login(`203.0.113.9, 172.70.0.${i}`)).status, 401)
    assert.equal((await login('203.0.113.9, 172.70.0.99')).status, 429, 'behind Cloudflare the client is one entry further back')
  })
})

describe('password reset and email codes', () => {
  const mailer = new CaptureMailer()
  const db = new Db(':memory:', crypto.randomBytes(32))
  const { call } = testServer({ db, provider: new FakeProvider(), mailer })
  const email = 'reset@example.com'
  let oldToken = ''

  before(async () => {
    oldToken = (await call<AuthResult>('POST', '/v1/auth/signup', { body: { email, password: 'old password', acceptTerms: true } })).data.token
  })

  test('answers the same for unknown emails and sends nothing', async () => {
    const before = mailer.sent.length
    const r = await call<{ ok: boolean }>('POST', '/v1/auth/forgot-password', { body: { email: 'nobody@example.com' } })
    assert.equal(r.status, 200)
    assert.equal(r.data.ok, true)
    assert.equal(mailer.sent.length, before)
  })

  test('resets the password with the emailed code, verifies the email and signs out other devices', async () => {
    assert.equal((await call('POST', '/v1/auth/forgot-password', { body: { email: 'RESET@example.com' } })).status, 200)
    const code = mailer.lastCode(email)
    assert.match(mailer.sent.at(-1)!.subject, /password reset/)
    assert.equal((await call('POST', '/v1/auth/reset-password', { body: { email, code: wrong(code), password: 'new password' } })).status, 400)
    assert.equal((await call('POST', '/v1/auth/reset-password', { body: { email, code, password: 'short' } })).status, 400)
    const r = await call<AuthResult>('POST', '/v1/auth/reset-password', { body: { email, code, password: 'new password' } })
    assert.equal(r.status, 200)
    assert.equal(r.data.account.user.emailVerified, true)
    assert.equal((await call('GET', '/v1/me', { token: oldToken })).status, 401, 'old sessions are revoked')
    assert.equal((await call('GET', '/v1/me', { token: r.data.token })).status, 200)
    assert.equal((await call('POST', '/v1/auth/reset-password', { body: { email, code, password: 'another one' } })).status, 400, 'a code works once')
    assert.equal((await call('POST', '/v1/auth/login', { body: { email, password: 'old password', acceptTerms: true } })).status, 401)
    assert.equal((await call('POST', '/v1/auth/login', { body: { email, password: 'new password' } })).status, 200)
  })

  test('limits guesses per code, resends and codes per day', async () => {
    const user = db.userByEmail(email)!
    const codes = new EmailCodes(db, mailer)
    db.deleteEmailCode(user.id, 'reset')
    assert.deepEqual(await codes.issue(user, 'reset'), { sent: true })
    const r = await codes.issue(user, 'reset')
    assert.equal(r.sent === false && r.reason, 'cooldown')

    const code = mailer.lastCode(email)
    for (let i = 0; i < 5; i++) assert.throws(() => codes.check(user, 'reset', wrong(code)), /incorrect/)
    assert.throws(() => codes.check(user, 'reset', code), /Too many/, 'the right code is refused after 5 wrong guesses')

    for (let i = 0; i < 4; i++) {
      db.sql.prepare('UPDATE email_codes SET sent_at = 0 WHERE user_id = ?').run(user.id)
      assert.deepEqual(await codes.issue(user, 'reset'), { sent: true })
    }
    db.sql.prepare('UPDATE email_codes SET sent_at = 0 WHERE user_id = ?').run(user.id)
    const capped = await codes.issue(user, 'reset')
    assert.equal(capped.sent === false && capped.reason, 'daily_limit')
  })

  test('accounts that existed before verification stay usable', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'proxify-')), 'old.db')
    const old = new DatabaseSync(file)
    old.exec("CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL DEFAULT '', password_hash TEXT NOT NULL, created_at INTEGER NOT NULL, plan_id TEXT, plan_status TEXT NOT NULL DEFAULT 'none', period_end INTEGER, cancel_at_period_end INTEGER NOT NULL DEFAULT 0, stripe_customer_id TEXT, stripe_subscription_id TEXT, proxy_account_id TEXT, proxy_username TEXT, proxy_password TEXT, traffic_limit INTEGER NOT NULL DEFAULT 0)")
    old.exec("INSERT INTO users (id, email, password_hash, created_at) VALUES ('u1', 'early@example.com', 'x', 1)")
    old.close()
    const migrated = new Db(file, crypto.randomBytes(32))
    assert.equal(migrated.userById('u1')!.email_verified, 1)
    assert.equal(migrated.createUser({ email: 'new@example.com', name: '', passwordHash: 'x' }).email_verified, 0)
    migrated.close()
  })
})

describe('sign in with Google or GitHub', () => {
  const mailer = new CaptureMailer()
  const db = new Db(':memory:', crypto.randomBytes(32))
  const oauthProviders = createOAuthProviders({}, { simulate: true, publicUrl: 'http://placeholder' })
  let base = ''
  let server: http.Server
  before(async () => {
    server = createApp({ db, provider: new FakeProvider(), mailer, oauthProviders, catalog: new PlanCatalog(), billing: { mode: 'dev' }, publicUrl: 'http://placeholder', adminToken: 'x' })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  after(() => server.close())

  const post = async <T,>(path: string, body: unknown): Promise<{ status: number; data: T }> => {
    const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    return { status: res.status, data: (await res.json()) as T }
  }

  /** Runs the browser part of a sign-in and returns where the browser lands on the app's loopback port. */
  const browserSignIn = async (provider: string, identity: Record<string, string>): Promise<{ url: URL; verifier: string }> => {
    const verifier = crypto.randomBytes(32).toString('base64url')
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
    const start = await fetch(`${base}/v1/oauth/${provider}/start?port=51234&challenge=${challenge}`, { redirect: 'manual' })
    assert.equal(start.status, 302)
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!
    const cb = await fetch(`${base}/v1/oauth/${provider}/callback?${new URLSearchParams({ state, ...identity })}`, { redirect: 'manual' })
    assert.equal(cb.status, 302)
    const url = new URL(cb.headers.get('location')!)
    assert.equal(url.origin, 'http://127.0.0.1:51234')
    return { url, verifier }
  }

  const signIn = async (provider: string, identity: Record<string, string>): Promise<AuthResult> => {
    const { url, verifier } = await browserSignIn(provider, identity)
    assert.ok(url.searchParams.get('code'), `sign-in failed: ${url.searchParams.get('error')}`)
    const r = await post<AuthResult>('/v1/oauth/exchange', { code: url.searchParams.get('code'), verifier })
    assert.equal(r.status, 200)
    return r.data
  }

  test('lists the enabled providers', async () => {
    const list = (await (await fetch(`${base}/v1/auth/providers`)).json()) as { id: string }[]
    assert.deepEqual(
      list.map((p) => p.id),
      ['google', 'github']
    )
  })

  test('rejects malformed starts and unknown or reused states', async () => {
    assert.equal((await fetch(`${base}/v1/oauth/google/start?port=80&challenge=x`, { redirect: 'manual' })).status, 400)
    assert.equal((await fetch(`${base}/v1/oauth/nope/start?port=5000&challenge=${'a'.repeat(43)}`, { redirect: 'manual' })).status, 404)
    assert.equal((await fetch(`${base}/v1/oauth/google/callback?state=forged&email=a@b.co`, { redirect: 'manual' })).status, 400)
  })

  test('creates a verified account and signs the same identity back in', async () => {
    const first = await signIn('google', { email: 'gina@example.com', name: 'Gina', verified: '1' })
    assert.equal(first.account.user.emailVerified, true)
    assert.equal(first.account.user.name, 'Gina')
    assert.equal(first.account.termsAccepted, true, 'the Terms notice sits next to the sign-in buttons')
    const again = await signIn('google', { email: 'gina@example.com', verified: '1' })
    assert.equal(again.account.user.id, first.account.user.id)
    const pw = await post('/v1/auth/login', { email: 'gina@example.com', password: '!' })
    assert.equal(pw.status, 401, 'provider-only accounts have no usable password')
  })

  test('the one-time code needs the app verifier and works once', async () => {
    const { url, verifier } = await browserSignIn('github', { email: 'gh@example.com', verified: '1' })
    const code = url.searchParams.get('code')
    assert.equal((await post('/v1/oauth/exchange', { code, verifier: crypto.randomBytes(32).toString('base64url') })).status, 400)
    assert.equal((await post('/v1/oauth/exchange', { code, verifier })).status, 200)
    assert.equal((await post('/v1/oauth/exchange', { code, verifier })).status, 400)
  })

  test('links a verified provider email to an existing account', async () => {
    const pw = await post<AuthResult>('/v1/auth/signup', { email: 'link@example.com', password: 'password123', acceptTerms: true })
    db.updateUser(pw.data.account.user.id, { email_verified: 1 })
    const viaGitHub = await signIn('github', { email: 'link@example.com', verified: '1' })
    assert.equal(viaGitHub.account.user.id, pw.data.account.user.id)
    assert.equal((await post('/v1/auth/login', { email: 'link@example.com', password: 'password123', acceptTerms: true })).status, 200, 'the password still works')
  })

  test('never links an unverified provider email to an existing account', async () => {
    const { url } = await browserSignIn('google', { email: 'link@example.com' })
    assert.equal(url.searchParams.get('code'), null)
    assert.match(url.searchParams.get('error')!, /already uses link@example\.com/)
  })

  test('new accounts with an unverified provider email must verify it', async () => {
    const r = await signIn('github', { email: 'unverified@example.com' })
    assert.equal(r.account.user.emailVerified, false)
    assert.ok(mailer.lastCode('unverified@example.com'))
  })

  test('takes over an unverified look-alike account from whoever pre-registered it', async () => {
    const squatter = await post<AuthResult>('/v1/auth/signup', { email: 'victim@example.com', password: 'squatter-pw', acceptTerms: true })
    const victim = await signIn('google', { email: 'victim@example.com', verified: '1' })
    assert.equal(victim.account.user.id, squatter.data.account.user.id)
    assert.equal((await fetch(`${base}/v1/me`, { headers: { Authorization: `Bearer ${squatter.data.token}` } })).status, 401)
    assert.equal((await post('/v1/auth/login', { email: 'victim@example.com', password: 'squatter-pw' })).status, 401)
  })

  test('reports a canceled sign-in back to the app', async () => {
    const { url } = await browserSignIn('google', { error: 'access_denied' })
    assert.equal(url.searchParams.get('error'), 'Sign-in was canceled.')
  })
})

describe('Stripe webhooks', () => {
  const db = new Db(':memory:', crypto.randomBytes(32))
  const provider = new FakeProvider()
  const accounts = new Accounts(db, provider, new PlanCatalog())
  const stripe = new StripeBilling(db, accounts, 'sk_test_x', 'whsec_test', 'http://x')

  const sign = (body: string, t = Math.floor(Date.now() / 1000)): string =>
    `t=${t},v1=${crypto.createHmac('sha256', 'whsec_test').update(`${t}.${body}`).digest('hex')}`

  test('verifies signatures and rejects stale or forged ones', () => {
    const body = '{"id":"evt_1"}'
    assert.equal(stripe.verifySignature(Buffer.from(body), sign(body)), true)
    assert.equal(stripe.verifySignature(Buffer.from(body), sign(body, Math.floor(Date.now() / 1000) - 3600)), false)
    assert.equal(stripe.verifySignature(Buffer.from(body + ' '), sign(body)), false)
    assert.equal(stripe.verifySignature(Buffer.from(body), undefined), false)
  })

  test('subscription deletion cancels access once', async () => {
    const user = db.createUser({ email: 'c@example.com', name: '', passwordHash: 'x' })
    await accounts.activatePlan(user.id, 'starter', Date.now() + 86400_000, true)
    db.updateUser(user.id, { stripe_subscription_id: 'sub_1' })
    const event = { id: 'evt_del', type: 'customer.subscription.deleted', data: { object: { id: 'sub_1', status: 'canceled', cancel_at_period_end: false } } }
    await stripe.handleEvent(event)
    assert.equal(db.userById(user.id)!.plan_status, 'canceled')
    await accounts.activatePlan(user.id, 'starter', Date.now() + 86400_000, true)
    await stripe.handleEvent(event)
    assert.equal(db.userById(user.id)!.plan_status, 'active', 'replayed events are ignored')
  })
})

// Expected strings are the provider's documented examples.
describe('gateway usernames', () => {
  const base: ProxySpec = { ...spec, country: '', region: '', city: '', session: 'rotating', ttlSeconds: 0 }

  test('rotating, US, default filter', () => {
    assert.equal(buildGatewayUsername('USERNAME', { ...base, country: 'us' }), 'USERNAME-country-us-filter-medium')
  })
  test('sticky Los Angeles', () => {
    assert.equal(
      buildGatewayUsername('USERNAME', { ...base, session: 'sticky', country: 'us', region: 'california', city: 'Los Angeles' }),
      'USERNAME-country-us-region-california-city-los_angeles-sid-abc123def4567-filter-medium'
    )
  })
  test('mobile UK sticky', () => {
    assert.equal(
      buildGatewayUsername('USERNAME', { ...base, kind: 'mobile', session: 'sticky', country: 'gb', region: 'england' }),
      'USERNAME-country-gb-region-england-type-mobile-sid-abc123def4567-filter-medium'
    )
  })
  test('no rotating, IPv4 only', () => {
    assert.equal(
      buildGatewayUsername('USERNAME', { ...base, session: 'no_rotation', country: 'us', region: 'california', ipv4Only: true }),
      'USERNAME-country-us-region-california-ipv4-true-sid-abc123def4567-filter-medium-norotate-true'
    )
  })
  test('zip replaces region/city; carrier, ttl and speed filter order', () => {
    assert.equal(
      buildGatewayUsername('U', { ...base, session: 'sticky', ttlSeconds: 500, country: 'us', region: 'california', city: 'x', zip: '90039', carrier: 'verizon', filter: 'speed' }),
      'U-country-us-zip-90039-isp-verizon-sid-abc123def4567-ttl-8m20s-speed-fast'
    )
  })
  test('max pool adds no filter', () => {
    assert.equal(buildGatewayUsername('U', { ...base, filter: 'max_pool' }), 'U')
  })
  test('ttl formatting', () => {
    assert.equal(formatTtl(500), '8m20s')
    assert.equal(formatTtl(3600), '1h')
    assert.equal(formatTtl(10), '1m')
    assert.equal(formatTtl(999999), '24h')
  })
})
