# Client demo deployment (Render + Neon + Upstash + Vercel)

```
Browser ──► Vercel  smartexpiry-demo.vercel.app   static web app
              │  /api/*  rewrite (same origin, so the refresh cookie stays SameSite=Strict)
              ▼
            Render  smartexpiry-api                NestJS API, Singapore
              ├──► Neon     PostgreSQL 17          Singapore (aws-ap-southeast-1)
              └──► Upstash  Redis                  Singapore (ap-southeast-1)
```

Demo data only. No real customer or business data goes on this stack. The GST table is sample data.

**Automatic deploys (Phase 11).** Once the secrets listed in `.github/workflows/deploy-tier1.yml` are set and Render's
Auto-Deploy is off, every commit on `main` that passes CI is migrated and deployed by the **Deploy Tier 1** workflow
([runbook](runbooks/deploy-and-rollback.md#tier-1-the-demo)). The steps below are the first-time setup and the
manual fallback.

## 1. Neon (database)

1. Create a project `smartexpiry-demo`, Postgres 17, region **AWS Asia Pacific (Singapore)**.
2. Copy the **direct** connection string for the owner role (`neondb_owner`, "Connection pooling" off).
3. On your machine, copy `.env.deploy.example` to `.env.deploy` and fill in `DATABASE_URL` and a long random
   `APP_DB_PASSWORD` (letters, digits, `-`, `_`). `.env.deploy` is git-ignored. Don't paste it into chat.
4. Run `pnpm db:provision:seed`. It checks the owner can bypass RLS (needed by the two SECURITY DEFINER
   functions), creates the `smartexpiry_app` runtime role **without** BYPASSRLS, applies migrations and loads the
   demo data. It prints the `APP_DATABASE_URL` template for Render: Neon's **pooled** host
   (`...-pooler...`) with user `smartexpiry_app`.

Re-run `pnpm db:provision` (no `:seed`) after a release with new migrations. `pnpm db:provision:seed` resets
the demo to fresh data. Expiry dates are relative to the day of seeding, so reset before an important demo.

## 2. Upstash (Redis)

Create a Redis database, region **ap-southeast-1 (Singapore)**, TLS on. Copy the `rediss://default:...@...:6379`
URL. Used for SMS codes, login lockout and rate limits.

## 3. Render (API)

1. The code must be on GitHub (Render deploys from a repository).
2. Render → **New → Blueprint** → choose the repo. It reads `render.yaml`.
3. When asked, fill in `APP_DATABASE_URL` (from step 1) and `REDIS_URL` (from step 2). `JWT_SECRET` is generated.
4. Plan: `free` (no card needed). It sleeps after 15 minutes idle and the first request then takes about a
   minute, so open the health URL a couple of minutes before a client demo. Change to `starter` for always-on.
5. Check `https://<service>.onrender.com/api/v1/health` returns `"status":"ok"`.

If Render gives the service a different URL than `smartexpiry-api.onrender.com`, update the destination in
`apps/web/public/vercel.json` before step 4.

## 4. Vercel (web)

```
pnpm deploy:web                     # builds apps/web in demo mode (lists the demo accounts on sign-in)
cd apps/web/dist
vercel whoami                        # must be the Jissan account
vercel deploy --prod --yes --scope jissan --name smartexpiry-demo
```

## What differs from a real production setup

| Setting | Demo | Production (Tier 2, [runbooks](runbooks/README.md)) |
|---|---|---|
| SMS | `DEMO_MODE=true`: codes are shown on screen; nothing is sent | `SMS_PROVIDER=msg91` with DLT templates; `OTP_DEV_ECHO` refused |
| Push and email | Console providers: messages land in the inbox and the API log | `PUSH_PROVIDER=expo` or `fcm`, `SMTP_URL` |
| Background work | In the API process (`WORKERS=on`); the free plan sleeps, so reminders go out when it wakes | A separate always-on worker (`node apps/api/dist/worker.js`) and `WORKERS=off` on the API |
| Sign-in page | Lists the seeded demo accounts | Hidden |
| Data | Seeded sample businesses, password `SmartExpiry@2026` | Real tenants; seed refuses to run against a remote database without `SEED_ALLOW_REMOTE=yes` |
| Region | Singapore | India (Mumbai) for data residency |
| API docs | `API_DOCS=on`: `/docs` is public for the client | Off: `/docs` returns 404 |
| Logs | JSON lines in Render's log view | JSON lines in Loki (Grafana), 30 days |

Everything else is production behaviour: `NODE_ENV=production`, secure cookies, rate limits on, RLS enforced
through a role without BYPASSRLS.
