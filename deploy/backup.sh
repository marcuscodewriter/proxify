#!/usr/bin/env bash
# Nightly consistent snapshot of the Proxify database, kept 14 days, optionally copied off the server.
# Install: sudo cp deploy/backup.sh /usr/local/bin/proxify-backup && sudo chmod +x /usr/local/bin/proxify-backup
# Cron:    echo '17 3 * * * root /usr/local/bin/proxify-backup' | sudo tee /etc/cron.d/proxify-backup
set -euo pipefail

DATA_DIR="${DATA_DIR:-/var/lib/proxify}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/proxify}"
REMOTE="${REMOTE:-}" # e.g. "r2:proxify-backups" after running `rclone config`

mkdir -p "$BACKUP_DIR"
stamp="$(date -u +%Y%m%d-%H%M%S)"
out="$BACKUP_DIR/proxify-$stamp.db"

# .backup is safe while the server is running (unlike copying the file).
sqlite3 "$DATA_DIR/proxify.db" ".backup '$out'"
gzip "$out"
find "$BACKUP_DIR" -name 'proxify-*.db.gz' -mtime +14 -delete

if [ -n "$REMOTE" ]; then
  rclone copy "$out.gz" "$REMOTE/"
fi
echo "backup ok: $out.gz"
