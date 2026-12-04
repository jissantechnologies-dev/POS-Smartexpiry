#!/usr/bin/env bash
# Database backup with pgBackRest (Phase 11). The systemd timers from setup-vps.sh run:
#   weekly  scripts/backup.sh full     (Sunday 01:30 IST)
#   nightly scripts/backup.sh diff     (01:30 IST)
# WAL is archived continuously (at least every 15 minutes), so any moment can be restored.
# On success it records the time for Prometheus (alert BackupStale) through node-exporter's textfile collector.
set -euo pipefail
cd "$(dirname "$0")/.."
ENV_FILE=${ENV_FILE:-.env}
type=${1:-diff}
case "$type" in full|diff|incr) ;; *) echo "usage: backup.sh [full|diff|incr]" >&2; exit 2 ;; esac

pgbr() { docker compose --env-file "$ENV_FILE" exec -T -u postgres postgres pgbackrest "$@"; }

# Idempotent: creates the stanza the first time, checks it matches afterwards.
pgbr stanza-create > /dev/null
pgbr check
started=$(date +%s)
pgbr --type="$type" backup
pgbr info

textfile=/var/lib/node_exporter/textfile
if [ -d "$textfile" ]; then
  cat > "$textfile/pgbackrest.prom.$$" <<EOF
# HELP smartexpiry_backup_last_success_timestamp_seconds Last successful pgBackRest backup.
# TYPE smartexpiry_backup_last_success_timestamp_seconds gauge
smartexpiry_backup_last_success_timestamp_seconds{type="$type"} $(date +%s)
smartexpiry_backup_duration_seconds{type="$type"} $(( $(date +%s) - started ))
EOF
  mv "$textfile/pgbackrest.prom.$$" "$textfile/pgbackrest-$type.prom"
fi
echo "Backup ($type) finished in $(( $(date +%s) - started ))s"
