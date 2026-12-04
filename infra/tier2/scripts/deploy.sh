#!/usr/bin/env bash
# Deploys one release to this Tier 2 server and rolls back on failure (Phase 11).
#
#   scripts/deploy.sh <tag>        e.g. scripts/deploy.sh sha-56f0ce9   (the CD pipeline runs this)
#   scripts/deploy.sh --rollback   back to the release before the current one
#
# Order: pull images -> migrate (one-shot) -> API replicas, worker, Caddy -> wait healthy -> smoke test.
# Migrations only ever add (expand/contract, docs/runbooks/deploy-and-rollback.md), so the previous
# release still runs on the migrated schema and a rollback never touches the database.
set -euo pipefail
cd "$(dirname "$0")/.."

[ -f .env ] || { echo "No .env here. Copy .env.example and fill it in (docs/runbooks/tier2-setup.md)." >&2; exit 1; }
STATE=.deploy-state
touch "$STATE"
current=$(grep -E '^current=' "$STATE" | cut -d= -f2 || true)
previous=$(grep -E '^previous=' "$STATE" | cut -d= -f2 || true)

if [ "${1:-}" = "--rollback" ]; then
  [ -n "$previous" ] || { echo "No previous release recorded." >&2; exit 1; }
  target=$previous
else
  target=${1:?usage: deploy.sh <image-tag> | --rollback}
fi

set_tag() { sed -i -E "s|^IMAGE_TAG=.*|IMAGE_TAG=$1|" .env; grep -q '^IMAGE_TAG=' .env || echo "IMAGE_TAG=$1" >> .env; }
site=$(grep -E '^SITE_ADDRESS=' .env | cut -d= -f2-)
compose() { docker compose --env-file .env "$@"; }

smoke() {
  local url="https://${site}/api/v1/health" body
  for _ in $(seq 1 30); do
    body=$(curl -fsS --max-time 5 "$url" 2>/dev/null || true)
    if echo "$body" | grep -q '"status":"ok"'; then echo "Healthy: $body"; return 0; fi
    sleep 4
  done
  echo "Smoke test failed: $url -> ${body:-no answer}" >&2
  return 1
}

echo "==> Deploying $target (current: ${current:-none})"
set_tag "$target"
compose pull --quiet
if compose up -d --remove-orphans --wait --wait-timeout 300 && smoke; then
  if [ "$target" != "$current" ]; then
    printf 'current=%s\nprevious=%s\n' "$target" "${current:-}" > "$STATE"
  fi
  docker image prune -f --filter "until=168h" > /dev/null
  echo "==> $target is live"
  exit 0
fi

echo "==> $target failed. Migrate log:" >&2
compose logs --tail 50 migrate >&2 || true
if [ -n "$current" ] && [ "$current" != "$target" ]; then
  echo "==> Rolling back to $current" >&2
  set_tag "$current"
  compose up -d --remove-orphans --wait --wait-timeout 300 && smoke && echo "==> Rolled back to $current" >&2
fi
exit 1
