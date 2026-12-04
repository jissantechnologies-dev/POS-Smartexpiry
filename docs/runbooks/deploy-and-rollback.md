# Deploy and roll back

## How a change reaches production

1. **CI** runs on every push and pull request (`.github/workflows/ci.yml`):
   - typechecks, unit tests, API tests against Postgres with row-level security, a web build and a dependency audit;
   - then the whole Tier 2 stack, built from that commit, runs the Playwright browser tests, a full backup and a restore drill.
2. On `main`, CI publishes images to GHCR: `smartexpiry-api` and `smartexpiry-web`, tagged `sha-<7 chars>` and `main`.
3. **Tier 1 (demo)** deploys itself when CI passes on `main` (`Deploy Tier 1`).
4. **Tier 2** deploys when someone runs `Deploy Tier 2` with a tag. The `tier2` environment can require a reviewer.

## Database changes: expand, then contract

Every deploy migrates first, then starts the new code. A rollback starts the old code on the *new* schema and never undoes a migration. So a migration must leave the schema usable by the release before it:

- **Expand** (any release): add tables, nullable columns, columns with defaults, indexes (`CREATE INDEX CONCURRENTLY` on big tables).
- **Contract** (a later release, once nothing reads the old shape): drop or rename columns, add `NOT NULL` to existing columns.
- Never in one release: renaming a column the running code uses, or changing its type.

Prisma writes the migration; read the SQL before committing it.

## Tier 1: the demo

Automatic after CI on `main`:

1. Migrate Neon.
2. Trigger Render's deploy hook, then wait until `/api/v1/health` reports the new commit (`"build":"<sha>"`).
3. Build the web app and publish it to Vercel.

To reset the demo data, run **Deploy Tier 1** by hand with *Wipe the demo database* ticked.

One-time setup:
1. Add the secrets listed at the top of `.github/workflows/deploy-tier1.yml`.
2. In Render → `smartexpiry-api` → Settings, turn **Auto-Deploy** off, so only commits that passed CI and were migrated go out.

Until then, [deploy-demo.md](../deploy-demo.md) is the manual procedure.

**Roll back Tier 1:** in Render, choose the previous deploy and *Rollback*. In Vercel, *Promote* the previous deployment. Neon needs nothing (migrations only add).

## Tier 2

**Deploy:** Actions → **Deploy Tier 2** → tag `sha-xxxxxxx` (from the CI run's summary). The pipeline:

1. Checks the images exist.
2. Copies the compose and monitoring files to `/opt/smartexpiry`; it never touches `.env` or `backup.env`.
3. Runs `scripts/deploy.sh <tag>`.

`deploy.sh` then:

1. Pulls the images.
2. Runs migrate: runtime role, migrations, then GST rates and the first Super Admin if they're missing.
3. Replaces the API replicas, worker and Caddy, and waits for every health check.
4. Smoke-tests `https://<site>/api/v1/health`.

If any step fails, it puts the previous release back by itself and exits non-zero.

**Roll back by hand:** run the workflow with *Roll back* ticked, or on the server:

```bash
cd /opt/smartexpiry && bash scripts/deploy.sh --rollback
```

`.deploy-state` holds the current and previous tags.

**What users notice:** API replicas restart one after another behind Caddy, which retries a request on another replica, so the portal sees at most a slow request. Tills keep billing offline throughout and sync afterwards.

### Database image

The Postgres image (`smartexpiry-postgres:17`) is built only when `infra/tier2/postgres/` changes (workflow `Postgres image`), so app deploys never restart the database. Rolling out a new one restarts Postgres for about 10 seconds:

1. Take a backup first: `bash scripts/backup.sh incr`.
2. Then: `docker compose pull postgres && docker compose up -d postgres`.
3. Do it outside store hours (after 23:00 IST). Tills queue bills offline meanwhile.

A new Postgres *major* version is a dump-and-restore project, not an image bump. Plan it separately.

## After any deploy

- `/api/v1/health` shows the new build.
- Grafana: error rate flat, p95 under target.
- Sign in as a test retailer and open the dashboard.
- On a till: one bill goes through and shows *synced*.
