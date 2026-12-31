import fs from 'node:fs'
import path from 'node:path'
import { createApp } from './app.ts'
import { applyPendingRestore, Backups, RESTORE_FILE } from './backup.ts'
import { loadConfig } from './config.ts'
import { Db } from './db.ts'
import { createMailer } from './mail.ts'
import { createOAuthProviders, SimulatedOAuthProvider } from './oauth.ts'
import { PlanCatalog } from './plans.ts'
import { NodeMavenProvider } from './providers/nodemaven.ts'
import { Site } from './site.ts'

const envFile = path.join(import.meta.dirname, '..', '.env')
if (fs.existsSync(envFile)) process.loadEnvFile(envFile)

const cfg = loadConfig()
const replaced = applyPendingRestore(cfg.dataDir)
if (replaced) console.log(`Restored the database from ${RESTORE_FILE}. The previous one was kept as ${path.basename(replaced)}.`)
const db = new Db(path.join(cfg.dataDir, 'proxify.db'), cfg.dataKey)
const backups = new Backups(db, cfg.dataKey, cfg.dataDir, cfg.backup)
const oauthProviders = createOAuthProviders(cfg.oauth, { simulate: cfg.billingMode === 'dev', publicUrl: cfg.publicUrl })
const server = createApp({
  db,
  provider: new NodeMavenProvider(cfg.providerApiKey, cfg.providerApiBase, cfg.gatewayHost),
  catalog: new PlanCatalog(cfg.plansFile),
  billing: cfg.billingMode === 'stripe' ? { mode: 'stripe', secretKey: cfg.stripeSecretKey, webhookSecret: cfg.stripeWebhookSecret } : { mode: 'dev' },
  mailer: createMailer(cfg.mailProvider, cfg.mailApiKey, cfg.mailFrom),
  oauthProviders,
  publicUrl: cfg.publicUrl,
  adminToken: cfg.adminToken,
  trustProxy: cfg.trustProxy,
  site: cfg.siteDir ? new Site(cfg.siteDir, { DOWNLOADS_URL: cfg.downloadsUrl }) : undefined,
  downloadsUrl: cfg.downloadsUrl,
  websiteUrl: cfg.websiteUrl,
  termsVersion: cfg.termsVersion,
  backups
})

server.listen(cfg.port, cfg.host, () => {
  console.log(`Proxify server listening on ${cfg.host}:${cfg.port}, public URL ${cfg.publicUrl} (billing: ${cfg.billingMode})`)
  console.log(`Data folder: ${cfg.dataDir}${cfg.siteDir ? `, website: ${cfg.siteDir}` : ''}`)
  if (cfg.billingMode === 'dev') console.log('Billing is in TEST mode: checkouts are simulated and nothing is charged.')
  if (cfg.mailProvider === 'console') console.log('Email is in TEST mode: verification and reset codes are printed here instead of sent.')
  const simulated = oauthProviders.filter((p) => p instanceof SimulatedOAuthProvider).map((p) => p.name)
  if (simulated.length) console.log(`Sign-in with ${simulated.join(', ')} is SIMULATED (no credentials configured).`)
  if (cfg.backup) console.log(`Off-site backups every ${cfg.backup.intervalHours}h to ${cfg.backup.bucket}/${cfg.backup.prefix}`)
  else console.log('Off-site backups are OFF (set the BACKUP_S3_* variables to turn them on).')
  if (!cfg.adminToken) console.log('The admin page is disabled until ADMIN_TOKEN is set.')
  backups.start()
})

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    backups.stop()
    server.close()
    db.close()
    process.exit(0)
  })
}
