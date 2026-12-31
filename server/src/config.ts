import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_TERMS_VERSION } from './accounts.ts'
import type { BackupConfig } from './backup.ts'
import type { MailProvider } from './mail.ts'
import { oauthConfigFromEnv, type OAuthConfig } from './oauth.ts'

const MAIL_PROVIDERS: MailProvider[] = ['console', 'resend', 'postmark']

export interface Config {
  port: number
  /** Interface to listen on. Keep 127.0.0.1 behind a reverse proxy; use 0.0.0.0 inside containers. */
  host: string
  /**
   * How many reverse proxies sit in front of the server (Caddy or Railway's edge = 1; Cloudflare's orange
   * cloud in front of those = 2). The client address is read that many entries from the end of X-Forwarded-For.
   */
  trustProxy: number
  /** Public base URL of this server, used for checkout return pages. */
  publicUrl: string
  dataDir: string
  /** 32-byte key used to encrypt proxy passwords at rest. */
  dataKey: Buffer
  providerApiKey: string
  providerApiBase: string
  /**
   * Hostname handed to apps for proxy connections. Point a DNS CNAME you own (e.g. gate.yourdomain.com)
   * at the provider's gateway so customers never see the provider's hostname.
   */
  gatewayHost: string
  billingMode: 'stripe' | 'dev'
  stripeSecretKey: string
  stripeWebhookSecret: string
  /** Where verification and password reset codes are sent from. "console" prints them to the log. */
  mailProvider: MailProvider
  mailApiKey: string
  mailFrom: string
  /** Credentials for "Continue with Google/GitHub". Unset providers are hidden (simulated in dev). */
  oauth: OAuthConfig
  adminToken: string
  /** Optional JSON file overriding the built-in plan catalog. */
  plansFile: string
  /** Folder with the download website, served for every path the API doesn't use. Empty disables it. */
  siteDir: string
  /** Folder or release URL the website's download buttons point at, ending in "/". */
  downloadsUrl: string
  /** Where the website (and /terms, /privacy) lives. Defaults to PUBLIC_URL, which serves it too. */
  websiteUrl: string
  /** Bump (e.g. to the date) when the Terms change; everyone is asked to accept them again. */
  termsVersion: string
  /** Off-site database backups; null when the BACKUP_S3_* variables aren't set. */
  backup: BackupConfig | null
}

export function backupConfig(env: NodeJS.ProcessEnv): BackupConfig | null {
  const { BACKUP_S3_ENDPOINT: endpoint, BACKUP_S3_BUCKET: bucket, BACKUP_S3_ACCESS_KEY_ID: accessKeyId, BACKUP_S3_SECRET_ACCESS_KEY: secretAccessKey } = env
  const set = [endpoint, bucket, accessKeyId, secretAccessKey].filter(Boolean).length
  if (set === 0) return null
  if (set < 4) throw new Error('Set all of BACKUP_S3_ENDPOINT, BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID and BACKUP_S3_SECRET_ACCESS_KEY, or none of them.')
  if (!/^https:\/\//.test(endpoint!)) throw new Error('BACKUP_S3_ENDPOINT must start with https://')
  const hours = Number(env.BACKUP_INTERVAL_HOURS ?? 24)
  return {
    endpoint: endpoint!,
    bucket: bucket!,
    accessKeyId: accessKeyId!,
    secretAccessKey: secretAccessKey!,
    region: env.BACKUP_S3_REGION || 'auto',
    prefix: (env.BACKUP_S3_PREFIX ?? 'proxify/').replace(/^\/+/, '').replace(/([^/])$/, '$1/'),
    intervalHours: Number.isFinite(hours) && hours >= 1 ? hours : 24
  }
}

function parseTrustProxy(raw: string | undefined): number {
  if (raw === 'true') return 1
  const n = Number(raw ?? 0)
  return Number.isInteger(n) && n > 0 ? Math.min(n, 5) : 0
}

function loadDataKey(raw: string | undefined, dataDir: string, dev: boolean): Buffer {
  if (raw) {
    const key = Buffer.from(raw, /^[0-9a-f]{64}$/i.test(raw) ? 'hex' : 'base64')
    if (key.length !== 32) throw new Error('DATA_KEY must be 32 bytes (64 hex characters or base64).')
    return key
  }
  if (!dev) throw new Error('DATA_KEY is required when BILLING_MODE=stripe. Generate one with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"')
  const file = path.join(dataDir, 'dev-data.key')
  if (fs.existsSync(file)) return Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex')
  const key = crypto.randomBytes(32)
  fs.writeFileSync(file, key.toString('hex'), { mode: 0o600 })
  return key
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const billingMode = env.BILLING_MODE === 'stripe' ? 'stripe' : 'dev'
  // Railway sets RAILWAY_VOLUME_MOUNT_PATH when a volume is attached.
  const dataDir = path.resolve(env.DATA_DIR || env.RAILWAY_VOLUME_MOUNT_PATH || path.join(import.meta.dirname, '..', 'data'))
  try {
    fs.mkdirSync(dataDir, { recursive: true })
    fs.accessSync(dataDir, fs.constants.W_OK)
  } catch {
    throw new Error(
      `Can't write to the data folder ${dataDir}. Set DATA_DIR to a folder this user owns, or remove DATA_DIR from server/.env to use server/data when running locally.`
    )
  }
  const port = Number(env.PORT ?? 8787)
  const defaultSite = path.join(import.meta.dirname, '..', '..', 'website')
  // On Railway the container must listen on every interface, and Railway's edge is one proxy hop.
  const railway = Boolean(env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_ENVIRONMENT)
  const fallbackUrl = env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : `http://127.0.0.1:${port}`
  const cfg: Config = {
    port,
    host: env.HOST ?? (railway ? '0.0.0.0' : '127.0.0.1'),
    trustProxy: parseTrustProxy(env.TRUST_PROXY ?? (railway ? '1' : undefined)),
    publicUrl: (env.PUBLIC_URL || fallbackUrl).replace(/\/$/, ''),
    dataDir,
    dataKey: loadDataKey(env.DATA_KEY, dataDir, billingMode === 'dev'),
    providerApiKey: env.PROVIDER_API_KEY ?? '',
    providerApiBase: (env.PROVIDER_API_BASE ?? 'https://api.nodemaven.com/api/v2/base').replace(/\/$/, ''),
    gatewayHost: env.GATEWAY_HOST ?? 'gate.nodemaven.com',
    billingMode,
    stripeSecretKey: env.STRIPE_SECRET_KEY ?? '',
    stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET ?? '',
    mailProvider: (env.MAIL_PROVIDER ?? 'console') as MailProvider,
    mailApiKey: env.MAIL_API_KEY ?? '',
    mailFrom: env.MAIL_FROM ?? '',
    oauth: oauthConfigFromEnv(env),
    adminToken: env.ADMIN_TOKEN ?? '',
    plansFile: env.PLANS_FILE ?? '',
    siteDir: env.SITE_DIR ?? (fs.existsSync(defaultSite) ? defaultSite : ''),
    downloadsUrl: env.DOWNLOADS_URL ? env.DOWNLOADS_URL.replace(/\/?$/, '/') : '',
    websiteUrl: '',
    termsVersion: env.TERMS_VERSION?.trim() || DEFAULT_TERMS_VERSION,
    backup: backupConfig(env)
  }
  cfg.websiteUrl = (env.WEBSITE_URL || cfg.publicUrl).replace(/\/$/, '')
  if (!cfg.providerApiKey) throw new Error('PROVIDER_API_KEY is required (your team key from the proxy provider).')
  if (billingMode === 'stripe' && (!cfg.stripeSecretKey || !cfg.stripeWebhookSecret)) {
    throw new Error('STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET are required when BILLING_MODE=stripe.')
  }
  if (!MAIL_PROVIDERS.includes(cfg.mailProvider)) throw new Error(`MAIL_PROVIDER must be one of ${MAIL_PROVIDERS.join(', ')}.`)
  if (cfg.mailProvider !== 'console' && (!cfg.mailApiKey || !cfg.mailFrom)) {
    throw new Error('MAIL_API_KEY and MAIL_FROM are required when MAIL_PROVIDER is set (e.g. MAIL_FROM="Proxify <no-reply@yourdomain.com>").')
  }
  if (billingMode === 'stripe' && cfg.mailProvider === 'console') {
    throw new Error('Set MAIL_PROVIDER (resend or postmark) with BILLING_MODE=stripe, or customers cannot verify their email or reset passwords.')
  }
  return cfg
}
