// Decrypts an off-site backup into a plain SQLite file.
//   npm run backup:open -- <backup file or bucket key> <output.db>
// The input is a downloaded .db.gz.enc file, or its key in the bucket (e.g. proxify/proxify-20261211T031700Z.db.gz.enc)
// when the BACKUP_S3_* variables are set, as they are inside the Railway container.
// Writing the output as proxify.restore.db in the data folder makes the server switch to it on its next start.
// DATA_KEY must be the key the server used when the backup was taken.
import fs from 'node:fs'
import path from 'node:path'
import { downloadBackup, openBackup } from './backup.ts'
import { backupConfig } from './config.ts'

const [input, output] = process.argv.slice(2)
if (!input || !output) {
  console.error('Usage: npm run backup:open -- <backup.db.gz.enc or bucket key> <output.db>')
  process.exit(1)
}
const envFile = path.join(import.meta.dirname, '..', '.env')
if (!process.env.DATA_KEY && fs.existsSync(envFile)) process.loadEnvFile(envFile)
const raw = process.env.DATA_KEY ?? ''
const key = Buffer.from(raw, /^[0-9a-f]{64}$/i.test(raw) ? 'hex' : 'base64')
if (key.length !== 32) {
  console.error('Set DATA_KEY to the server key (64 hex characters) that was in use when the backup was taken.')
  process.exit(1)
}
if (fs.existsSync(output)) {
  console.error(`${output} already exists. Choose a new file name so nothing is overwritten.`)
  process.exit(1)
}
try {
  let blob: Buffer
  if (fs.existsSync(input)) {
    blob = fs.readFileSync(input)
  } else {
    const cfg = backupConfig(process.env)
    if (!cfg) throw new Error(`${input} isn't a file here, and the BACKUP_S3_* variables aren't set to download it from the bucket.`)
    console.log(`Downloading ${input} from ${cfg.bucket}…`)
    blob = await downloadBackup(cfg, input)
  }
  fs.writeFileSync(output, await openBackup(blob, key))
  console.log(`Restored database written to ${output}`)
  if (path.basename(output) === 'proxify.restore.db') console.log('Restart the server to switch to it. The current database is kept as a copy.')
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
}
