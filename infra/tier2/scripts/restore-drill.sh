#!/usr/bin/env bash
# Restore drill (Phase 11; monthly, from the systemd timer). Restores the newest backup, or a point in
# time, into a THROWAWAY container next to production, checks it, and writes a report. Production is
# never touched: the copy has archiving off and listens on no network.
#
#   scripts/restore-drill.sh                                   latest (backup + all archived WAL)
#   scripts/restore-drill.sh --time "2026-12-03 14:30:00+05:30" point-in-time
#   scripts/restore-drill.sh --keep                            leave the copy running to inspect
#
# Checks: restore completes and promotes; every migration and RLS policy is there; the runtime role
# has no BYPASSRLS; the audit log (append-only) matches production byte for byte up to the restored
# point; how far behind production the copy is (RPO); how long it all took (RTO).
set -euo pipefail
cd "$(dirname "$0")/.."
ENV_FILE=${ENV_FILE:-.env}

target_time="" keep=0
while [ $# -gt 0 ]; do
  case "$1" in
    --time) target_time=$2; shift 2 ;;
    --keep) keep=1; shift ;;
    *) echo "usage: restore-drill.sh [--time 'YYYY-MM-DD HH:MM:SS+05:30'] [--keep]" >&2; exit 2 ;;
  esac
done

project=${COMPOSE_PROJECT_NAME:-smartexpiry-tier2}
name="${project}-restore-drill"
pg_container=$(docker compose --env-file "$ENV_FILE" ps -q postgres)
[ -n "$pg_container" ] || { echo "Postgres isn't running." >&2; exit 1; }
image=$(docker inspect --format '{{.Config.Image}}' "$pg_container")
started=$(date +%s)
mkdir -p drills
report="drills/restore-drill-$(date +%Y%m%d-%H%M%S).md"
envfile=$(mktemp "drills/.pgbackrest-env.XXXXXX"); chmod 600 "$envfile"
cleanup() { rm -f "$envfile"; [ "$keep" = 1 ] || docker rm -f "$name" > /dev/null 2>&1 || true; }
trap cleanup EXIT

live()  { docker exec "$pg_container" psql -U smartexpiry -d smartexpiry -AtX -c "$1"; }
copy()  { docker exec -u postgres "$name" psql -U smartexpiry -d smartexpiry -AtX -c "$1"; }

# The same repository settings production uses (cipher pass included), from the running container.
docker exec "$pg_container" env | grep '^PGBACKREST_' > "$envfile"
restore_args=""
[ -n "$target_time" ] && restore_args="--type=time --target='$target_time' --target-action=promote"

echo "==> Restoring into $name from $image ${target_time:+(to $target_time)}"
docker rm -f "$name" > /dev/null 2>&1 || true
docker run -d --name "$name" --env-file "$envfile" -u postgres \
  -v "${project}_pgbackrest:/var/lib/pgbackrest:ro" \
  --entrypoint bash "$image" -c "
    set -e
    mkdir -p /var/lib/postgresql/drill && chmod 700 /var/lib/postgresql/drill
    pgbackrest --stanza=main --pg1-path=/var/lib/postgresql/drill $restore_args restore
    # Recovery needs max_connections (and similar) at least as high as production's.
    exec postgres -D /var/lib/postgresql/drill -c archive_mode=off -c listen_addresses='' -c max_connections=200
  " > /dev/null

echo "==> Waiting for recovery to finish"
for i in $(seq 1 720); do
  state=$(docker exec -u postgres "$name" psql -U smartexpiry -d smartexpiry -AtX -c "SELECT pg_is_in_recovery()" 2>/dev/null || true)
  [ "$state" = "f" ] && break
  if [ "$(docker inspect -f '{{.State.Running}}' "$name" 2>/dev/null)" != "true" ]; then
    docker logs --tail 40 "$name" >&2; echo "Restore failed." >&2; exit 1
  fi
  sleep 5
  [ "$i" = 720 ] && { echo "Recovery did not finish in an hour." >&2; exit 1; }
done
rto=$(( $(date +%s) - started ))

fails=0
check() { # name, expected, actual
  if [ "$2" = "$3" ]; then printf '| %s | ok | %s |\n' "$1" "$3" >> "$report.tmp"
  else printf '| %s | **FAIL** | expected %s, got %s |\n' "$1" "$2" "$3" >> "$report.tmp"; fails=$((fails + 1)); fi
}
: > "$report.tmp"
check "Migrations applied" "$(live "SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL")" "$(copy "SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL")"
check "Row-level security policies" "$(live "SELECT count(*) FROM pg_policies")" "$(copy "SELECT count(*) FROM pg_policies")"
check "Runtime role without BYPASSRLS" "f" "$(copy "SELECT rolbypassrls OR rolsuper FROM pg_roles WHERE rolname = 'smartexpiry_app'")"
max_id=$(copy "SELECT coalesce(max(id), 0) FROM audit_logs")
digest="SELECT md5(coalesce(string_agg(id::text || action || entity || coalesce(entity_id, '') || coalesce(after::text, ''), '|' ORDER BY id), '')) FROM audit_logs WHERE id <= $max_id"
check "Audit log identical up to event #$max_id" "$(live "$digest")" "$(copy "$digest")"

newest="SELECT coalesce(extract(epoch FROM max(at))::bigint, 0) FROM audit_logs"
live_newest=$(live "$newest"); copy_newest=$(copy "$newest")
rpo=$(( live_newest - copy_newest )); [ "$rpo" -lt 0 ] && rpo=0

counts=""
for t in tenants stores users products batches stock_movements sales sale_lines payments customers households household_items notifications audit_logs; do
  counts+="| $t | $(live "SELECT count(*) FROM $t") | $(copy "SELECT count(*) FROM $t") |"$'\n'
done

{
  echo "# Restore drill $(date '+%Y-%m-%d %H:%M %Z')"
  echo
  echo "- Image: \`$image\`"
  echo "- Target: ${target_time:-latest (all archived WAL)}"
  echo "- **RTO measured: ${rto}s** (target 4 h for Tier 2)"
  echo "- **Data behind production: ${rpo}s** at the newest audit event (target 15 min; 0 when nothing changed since)"
  echo "- Result: $([ $fails = 0 ] && echo PASS || echo "FAIL ($fails checks)")"
  echo
  echo "| Check | Result | Detail |"
  echo "|---|---|---|"
  cat "$report.tmp"
  echo
  echo "Row counts (production keeps changing while the drill runs, so small differences are expected):"
  echo
  echo "| Table | Production now | Restored copy |"
  echo "|---|---:|---:|"
  printf '%s' "$counts"
  echo
  echo '```'
  docker exec -u postgres "$pg_container" pgbackrest info 2>/dev/null | sed -n '1,25p' || true
  echo '```'
} > "$report"
rm -f "$report.tmp"
cat "$report"

if [ $fails = 0 ] && [ -d /var/lib/node_exporter/textfile ] && [ -z "$target_time" ]; then
  printf 'smartexpiry_restore_drill_last_success_timestamp_seconds %s\nsmartexpiry_restore_drill_rto_seconds %s\n' "$(date +%s)" "$rto" \
    > /var/lib/node_exporter/textfile/restore-drill.prom
fi
[ "$keep" = 1 ] && echo "Copy left running: docker exec -it -u postgres $name psql -d smartexpiry   (remove: docker rm -f $name)"
[ $fails = 0 ]
