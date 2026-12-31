import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import type { Db } from './db.ts'

const gzip = promisify(zlib.gzip)
const gunzip = promisify(zlib.gunzip)
const MAGIC = Buffer.from('PFYB1')
const FIRST_RUN_DELAY_MS = 5 * 60_000

/** An S3-compatible bucket: Cloudflare R2, Backblaze B2, AWS S3, Wasabi, … */
export interface BackupConfig {
  /** For example https://<account>.r2.cloudflarestorage.com or https://s3.us-west-004.backblazeb2.com */
  endpoint: string
  bucket: string
  /** "auto" for R2; the bucket's region for B2 and S3 (e.g. us-west-004). */
  region: string
  accessKeyId: string
  secretAccessKey: string
  /** Folder inside the bucket, ending in "/". */
  prefix: string
  intervalHours: number
}

export interface BackupStatus {
  configured: boolean
  lastSuccessAt: number | null
  lastKey: string | null
  lastBytes: number | null
  lastErrorAt: number | null
  lastError: string | null
  nextAt: number | null
}

const sha256 = (data: string | Buffer): string => crypto.createHash('sha256').update(data).digest('hex')
const hmac = (key: crypto.BinaryLike, data: string): Buffer => crypto.createHmac('sha256', key).update(data).digest()

/**
 * AWS Signature Version 4 for one request. `headers` must include host, x-amz-date and x-amz-content-sha256;
 * every header passed is signed. Returns the Authorization header value.
 */
export function signV4(req: {
  method: string
  url: URL
  headers: Record<string, string>
  payloadHash: string
  region: string
  accessKeyId: string
  secretAccessKey: string
}): string {
  const amzDate = req.headers['x-amz-date']
  const day = amzDate.slice(0, 8)
  const names = Object.keys(req.headers)
    .map((h) => h.toLowerCase())
    .sort()
  const lower = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), v.trim().replace(/\s+/g, ' ')]))
  const query = [...req.url.searchParams]
    .map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&')
  const canonical = [
    req.method,
    req.url.pathname.split('/').map((s) => encodeRfc3986(decodeURIComponent(s))).join('/'),
    query,
    names.map((n) => `${n}:${lower[n]}\n`).join(''),
    names.join(';'),
    req.payloadHash
  ].join('\n')
  const scope = `${day}/${req.region}/s3/aws4_request`
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n')
  const key = hmac(hmac(hmac(hmac(`AWS4${req.secretAccessKey}`, day), req.region), 's3'), 'aws4_request')
  const signature = crypto.createHmac('sha256', key).update(toSign).digest('hex')
  return `AWS4-HMAC-SHA256 Credential=${req.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`
}

function encodeRfc3986(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
}

function backupKey(dataKey: Buffer): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', dataKey, Buffer.alloc(0), 'proxify-backup-v1', 32))
}

/** gzip, then AES-256-GCM with a key derived from DATA_KEY, so the bucket only ever holds ciphertext. */
export async function sealBackup(db: Buffer, dataKey: Buffer): Promise<Buffer> {
  const iv = crypto.randomBytes(12)
  const c = crypto.createCipheriv('aes-256-gcm', backupKey(dataKey), iv)
  const body = Buffer.concat([c.update(await gzip(db)), c.final()])
  return Buffer.concat([MAGIC, iv, c.getAuthTag(), body])
}

export async function openBackup(blob: Buffer, dataKey: Buffer): Promise<Buffer> {
  if (!blob.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Not a Proxify backup file.')
  const iv = blob.subarray(MAGIC.length, MAGIC.length + 12)
  const tag = blob.subarray(MAGIC.length + 12, MAGIC.length + 28)
  const d = crypto.createDecipheriv('aes-256-gcm', backupKey(dataKey), iv)
  d.setAuthTag(tag)
  try {
    return await gunzip(Buffer.concat([d.update(blob.subarray(MAGIC.length + 28)), d.final()]))
  } catch {
    throw new Error('This backup was made with a different DATA_KEY, or the file is damaged.')
  }
}

function stamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
}

/** Uploads an encrypted snapshot of the database to a bucket on a schedule, and on demand from the admin page. */
export class Backups {
  private timer: NodeJS.Timeout | null = null
  private running: Promise<{ key: string; bytes: number }> | null = null
  private nextAt: number | null = null

  constructor(
    private readonly db: Db,
    private readonly dataKey: Buffer,
    private readonly dataDir: string,
    private readonly cfg: BackupConfig | null
  ) {}

  get configured(): boolean {
    return !!this.cfg
  }

  status(): BackupStatus {
    const last = JSON.parse(this.db.getMeta('backup') ?? '{}') as Partial<BackupStatus>
    return {
      configured: !!this.cfg,
      lastSuccessAt: last.lastSuccessAt ?? null,
      lastKey: last.lastKey ?? null,
      lastBytes: last.lastBytes ?? null,
      lastErrorAt: last.lastErrorAt ?? null,
      lastError: last.lastError ?? null,
      nextAt: this.nextAt
    }
  }

  /** Schedules the next run from the last successful one, so frequent redeploys neither skip nor repeat backups. */
  start(): void {
    if (!this.cfg) return
    const every = this.cfg.intervalHours * 3600_000
    const last = this.status().lastSuccessAt ?? 0
    this.schedule(Math.max(FIRST_RUN_DELAY_MS, last + every - Date.now()))
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.nextAt = null
  }

  private schedule(delay: number): void {
    if (this.timer) clearTimeout(this.timer)
    this.nextAt = Date.now() + delay
    this.timer = setTimeout(() => {
      void this.runNow()
        .catch(() => undefined)
        .finally(() => {
          // Retry sooner after a failure.
          const ok = (this.status().lastSuccessAt ?? 0) > (this.status().lastErrorAt ?? 0)
          this.schedule(ok ? this.cfg!.intervalHours * 3600_000 : 3600_000)
        })
    }, delay)
    this.timer.unref()
  }

  runNow(): Promise<{ key: string; bytes: number }> {
    this.running ??= this.run().finally(() => (this.running = null))
    return this.running
  }

  private async run(): Promise<{ key: string; bytes: number }> {
    if (!this.cfg) throw new Error('Backups are not configured. Set the BACKUP_S3_* variables.')
    const tmp = path.join(this.dataDir, `.backup-${process.pid}-${Date.now()}.db`)
    const record = (patch: Partial<BackupStatus>): void => this.db.setMeta('backup', JSON.stringify({ ...this.status(), ...patch, configured: undefined, nextAt: undefined }))
    try {
      this.db.snapshot(tmp)
      const sealed = await sealBackup(await fs.promises.readFile(tmp), this.dataKey)
      const key = `${this.cfg.prefix}proxify-${stamp(new Date())}.db.gz.enc`
      await this.upload(key, sealed)
      record({ lastSuccessAt: Date.now(), lastKey: key, lastBytes: sealed.length })
      console.log(`Backup uploaded: ${key} (${sealed.length} bytes)`)
      return { key, bytes: sealed.length }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      record({ lastErrorAt: Date.now(), lastError: message.slice(0, 500) })
      console.error('Backup failed:', message)
      throw e
    } finally {
      await fs.promises.rm(tmp, { force: true })
    }
  }

  private async upload(key: string, body: Buffer): Promise<void> {
    const res = await s3Request(this.cfg!, 'PUT', key, body)
    if (!res.ok) throw new Error(`Bucket rejected the upload (${res.status}): ${(await res.text()).slice(0, 300)}`)
  }
}

async function s3Request(c: BackupConfig, method: 'GET' | 'PUT', key: string, body?: Buffer): Promise<Response> {
  const url = new URL(`${c.endpoint.replace(/\/$/, '')}/${encodeURIComponent(c.bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`)
  const payloadHash = sha256(body ?? '')
  const headers: Record<string, string> = { host: url.host, 'x-amz-date': stamp(new Date()), 'x-amz-content-sha256': payloadHash }
  if (body) headers['content-type'] = 'application/octet-stream'
  const authorization = signV4({ method, url, headers, payloadHash, region: c.region, accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey })
  const { host: _host, ...sent } = headers
  return fetch(url, { method, headers: { ...sent, Authorization: authorization }, body, signal: AbortSignal.timeout(120_000) })
}

/** Downloads one backup object, e.g. "proxify/proxify-20261211T031700Z.db.gz.enc". */
export async function downloadBackup(c: BackupConfig, key: string): Promise<Buffer> {
  const res = await s3Request(c, 'GET', key)
  if (!res.ok) throw new Error(`Couldn't download ${key} from the bucket (${res.status}): ${(await res.text()).slice(0, 300)}`)
  return Buffer.from(await res.arrayBuffer())
}

export const RESTORE_FILE = 'proxify.restore.db'

/**
 * Swaps in a database staged as proxify.restore.db before the server opens the live one. The replaced database
 * is kept as proxify.db.before-restore-<time>, so a restore can be undone the same way.
 */
export function applyPendingRestore(dataDir: string): string | null {
  const staged = path.join(dataDir, RESTORE_FILE)
  if (!fs.existsSync(staged)) return null
  const live = path.join(dataDir, 'proxify.db')
  const kept = `${live}.before-restore-${stamp(new Date())}`
  // The -wal file can hold the newest writes if the last run didn't shut down cleanly; it moves with the old copy.
  for (const suffix of ['', '-wal', '-shm']) if (fs.existsSync(live + suffix)) fs.renameSync(live + suffix, kept + suffix)
  fs.renameSync(staged, live)
  return kept
}
