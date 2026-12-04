# Incident response

## First five minutes

1. **Is it real?**
   - Open `https://<site>/api/v1/health`, then sign in to the portal.
   - Uptime Kuma (through the SSH tunnel) shows what customers see.
2. **How bad is it?**
   - **SEV1:** stores can't bill, or data is lost or exposed. Work on it now, day or night.
   - **SEV2:** the portal is down or slow, but tills bill offline. Work on it now during store hours (08:00–23:00 IST).
   - **SEV3:** one feature or report is broken. Next working day.
3. **Tell people.** For a SEV1 or SEV2, post in the ops channel: what's broken, since when, who is on it. Update it every 30 minutes.
4. **Write down what you do and when.** You need the timeline for the review.

Remember: **tills keep billing offline**. A server outage delays sync; it doesn't stop sales. Don't take risky shortcuts to save minutes.

## Where to look

On the server: `cd /opt/smartexpiry`.

```bash
docker compose ps                                  # what is running and healthy
docker compose logs --since 15m api | grep -E '"level":"(error|fatal)"' | tail -50   # API errors (one JSON object per line)
docker compose logs --since 15m caddy postgres worker
cat .deploy-state                                  # which release is live
df -h; free -m
```

Grafana dashboard **SmartExpiry**:
- request rate, p95 by route, 5xx rate
- DB connections
- Redis memory
- disk
- last backup

Use Loki *Explore* to search logs across all containers. API errors: `{service="api"} | json | level=~"error|fatal"`. Postgres logs every query slower than 500 ms: `{service="postgres"} |= "duration:"`.

**Did something change?** Most incidents follow a deploy. If the trouble started within an hour of one, roll back first and investigate after ([deploy-and-rollback.md](deploy-and-rollback.md)):

```bash
bash scripts/deploy.sh --rollback
```

## api-down

**ApiReplicaDown / NoApiReplicas.** The portal shows errors; tills go offline.

1. `docker compose ps api`: are the replicas restarting? Read the cause in `docker compose logs --tail 50 api`.
   - `Config error` / `env`: a bad `.env`. Fix it, then `docker compose up -d`.
   - `Can't reach database` / `P1001`: see [database](#database).
   - `ECONNREFUSED ...6379` / `NOAUTH`: Redis is down or its password changed. Run `docker compose up -d redis`.
   - Out of memory (`OOMKilled` in `docker inspect`): see [disk and memory](#disk).
2. Restarted after a deploy and still failing? `bash scripts/deploy.sh --rollback`.
3. If nothing is obvious: `docker compose restart api`.

**Tier 1:** Render dashboard → Logs. The free plan sleeps after 15 minutes idle; the first request takes about 50 s. That's expected, not an incident.

## slow

**ReadLatencyHigh / WriteLatencyHigh** (p95 above 300 ms / 600 ms).

1. On the Grafana p95-by-route panel, is it one route or all of them?
   - **One route:** a slow query, usually a report over a big tenant. Find it with
     ```sql
     select query, mean_exec_time, calls from pg_stat_statements order by mean_exec_time desc limit 10;
     ```
     Postgres also logs every statement slower than 500 ms (see Loki above). Then add an index (expand-only migration) or narrow the report.
   - **All routes:** check the DB connections panel. At the pool limit: the API waits for connections. Look for long transactions:
     ```sql
     select pid, now()-xact_start, state, query from pg_stat_activity where state <> 'idle' order by 2 desc;
     ```
     End a runaway one with `select pg_cancel_backend(<pid>)`.
   - **CPU or memory pegged** (`docker stats`): too much traffic for this server. Short term, `API_REPLICAS=3` in `.env` and `docker compose up -d`. Long term, a bigger server.
2. During a sync storm (many tills reconnecting after an outage), latency spikes for a few minutes, then settles. Watch it before acting.

## errors

**ServerErrors** (more than 2% of responses are 5xx).

1. Loki: `{service="api"} | json | level=~"error|fatal"` shows the stack traces.
2. All from one route right after a deploy: roll back.
3. `Unable to start a transaction in the given time` (P2028) or `Timed out fetching a new connection` (P2024): every pooled connection is busy; see [slow](#slow).
4. 502/504 from Caddy: no healthy replica; see [api-down](#api-down).
5. Errors from one tenant only: check its subscription and data in the admin console before touching the server.

## database

**PostgresDown**, or the API can't connect.

1. `docker compose ps postgres` and `docker compose logs --tail 100 postgres`.
   - `No space left on device`: see [disk](#disk). Postgres won't start until there is room.
   - `could not write lock file` / permission errors after a host change: check the volume is mounted.
   - Crash loops: note the exit code and the last lines. **Don't delete anything in the data volume.**
2. `docker compose up -d postgres` and wait for `healthy`. Start-up after a crash replays WAL and can take a few minutes.
3. Data looks wrong or lost: stop, read [backup-restore.md](backup-restore.md), and restore a copy first.
4. Out of connections (`too many clients`):
   ```sql
   select usename, count(*) from pg_stat_activity group by 1;
   ```
   The API uses at most `API_REPLICAS × DATABASE_POOL_MAX` connections, plus the worker.

**Tier 1:** Neon console → Monitoring. The free plan suspends compute when idle; the first query wakes it.

## disk

**DiskSpaceLow** (under 15% free), or containers killed for memory.

```bash
df -h; docker system df
du -sh /var/lib/docker/volumes/smartexpiry-tier2_*
```

**Disk:**
1. **Old images:** `docker image prune -a --filter "until=168h"` (keeps the last week, so rollback still works).
2. **Logs:** Loki keeps 30 days (720 h). Lower `retention_period` in `monitoring/loki.yml` if needed.
3. **WAL building up in `pgdata`:** archiving is failing; see [backup-restore.md](backup-restore.md#archiving-fails).
4. **Local backup volume growing** (no R2 configured): configure R2 in `backup.env`. Local backups don't survive the server anyway.
5. Still short: grow the disk at the provider. Hetzner and most providers can do it live.

**Memory:**
1. Find the big consumer with `docker stats --no-stream`.
2. Postgres uses `PG_SHARED_BUFFERS` plus work memory; Redis is capped by its `maxmemory`.
3. Lower the setting or move to a bigger server.

## Security incident

Examples: a leaked secret, a suspected account takeover, data seen by the wrong tenant.

1. **SEV1.** Don't wipe or rebuild anything yet; keep the evidence.
2. Rotate the exposed secret ([secrets-rotation.md](secrets-rotation.md)). `JWT_SECRET` signs everyone out.
3. Suspend the affected user or tenant in the admin console.
4. The audit log is append-only. Export the relevant window from **Admin → Audit log** for the investigation.
5. Personal data exposed: India's DPDP Act requires telling the Data Protection Board and the affected people. Bring in the founder and legal the same day.

## After the incident

Within 3 working days, write a short review in `docs/incidents/YYYY-MM-DD-<topic>.md`:
- timeline
- impact (stores, minutes, data)
- cause
- what went well
- follow-up actions, each with an owner

No blame; fix the system. If an alert was missing or noisy, change `monitoring/alerts.yml` as one of the actions.
