# Rotating secrets

Rotate a secret right away if it leaked: committed, pasted in chat, or someone with access left. Otherwise rotate yearly.

Generate a value with:

```bash
openssl rand -base64 33 | tr -d '/+=' | cut -c1-40
```

Every Tier 2 secret lives in `/opt/smartexpiry/.env` (chmod 600) or `backup.env`. Keep a copy in the password manager. Each step below starts in `/opt/smartexpiry`.

## Tier 2

| Secret | Effect of rotating | Steps |
|---|---|---|
| `JWT_SECRET` | **Everyone is signed out**, including POS sessions (cashiers sign in again; offline bills are kept and sync after sign-in). Do it after store hours. | Edit `.env`, then `docker compose up -d api worker` |
| `METRICS_TOKEN` | None | Edit `.env`, then `docker compose up -d --force-recreate api prometheus` (it reaches Prometheus as a compose secret, which a plain `up` may not refresh) |
| `REDIS_PASSWORD` | A few seconds of queue pause | Edit `.env`, then `docker compose up -d redis api worker` |
| `APP_DB_PASSWORD` | A few seconds of API restart | Edit `.env`. Run `docker compose run --rm migrate`, which sets the role's password from `.env`. Then `docker compose up -d api worker` |
| `MONITOR_DB_PASSWORD` | Database metrics gap | Edit `.env`, then `docker compose run --rm migrate` and `docker compose up -d postgres-exporter` |
| `POSTGRES_PASSWORD` (owner) | None for users | `docker compose exec postgres psql -U smartexpiry -c "alter role smartexpiry password '<new>'"`. Then edit `.env`. (The init scripts only read it on an empty volume.) |
| `GRAFANA_ADMIN_PASSWORD` | None | In Grafana → Profile → Change password. Then update `.env` to match. |
| R2 keys (`backup.env`) | None | Create the new token in Cloudflare. Edit `backup.env`, then `docker compose up -d postgres` (a 10 s restart, do it off-hours). Run `docker compose exec -u postgres postgres pgbackrest check`, then delete the old token. |
| `PGBACKREST_CIPHER_PASS` | **Can't be rotated in place**: existing backups need the old key. | Keep the old key until its backups expire. New key = new repository path (`PGBACKREST_REPO1_PATH`), `stanza-create`, a full backup. |
| Super Admin password | Every session of that account ends | Sign-in → *Forgot password*: a code goes by SMS to the registered mobile. This needs a real SMS provider (`SMS_PROVIDER=msg91`). Production logs mask the code, so until SMS is set up, keep the bootstrap password in the password manager. |
| SSH deploy key | Pipeline fails until updated | Generate a new key; add it to `~deploy/.ssh/authorized_keys`; update GitHub secret `TIER2_SSH_KEY`; remove the old key line. |

Messaging providers (`MSG91_AUTH_KEY`, `EXPO_ACCESS_TOKEN`, `FCM_SERVICE_ACCOUNT`, `SMTP_URL`):
1. Create the new key at the provider.
2. Edit `.env`, then `docker compose up -d api worker`.
3. Revoke the old key once a test message arrives.

Retailers' integration API keys and webhook secrets are rotated by the retailer in **Settings → Integrations**. The old key stops working at once.

## Tier 1 (demo)

| Secret | Where |
|---|---|
| `JWT_SECRET`, `METRICS_TOKEN` | Render → `smartexpiry-api` → Environment. Saving redeploys. |
| `APP_DB_PASSWORD` | Change it in Render's environment and the GitHub secret, then run **Deploy Tier 1**: provisioning sets the role's password. |
| Neon owner password | Neon console → Roles → Reset. Update GitHub secret `NEON_DATABASE_URL` and Render's `MIGRATE_DATABASE_URL`, if set. |
| Upstash Redis | Upstash → Reset password. Update `REDIS_URL` on Render. |
| `RENDER_DEPLOY_HOOK_URL` | Render → Settings → Deploy Hook → regenerate. Update the GitHub secret. |
| `VERCEL_TOKEN` | Vercel → Account → Tokens. Update the GitHub secret, then delete the old token. |

## GitHub

- `GHCR_PULL_TOKEN` (classic PAT, `read:packages` only): replace it before it expires. On the server, `docker login ghcr.io` with the new token.
- Check **Settings → Secrets** yearly; delete what isn't used.

## After any rotation

- `/api/v1/health` is OK.
- Sign in works.
- On Tier 2: `pgbackrest check` passes and Grafana shows metrics.
- Record what you rotated and when in the ops log.
