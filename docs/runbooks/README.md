# SmartExpiry runbooks

For whoever is on call or setting up an environment. Each runbook says when to use it, what to run, and how to tell it worked.

| Runbook | Use it when |
|---|---|
| [Tier 2 server setup](tier2-setup.md) | Standing up a new shared VPS for retailers |
| [Deploy and roll back](deploy-and-rollback.md) | Releasing to the demo (Tier 1) or a Tier 2 server; undoing a bad release |
| [Backup and restore](backup-restore.md) | Checking backups, restoring after data loss, the monthly drill |
| [Incident response](incident-response.md) | Something is down, slow, or erroring |
| [Secrets rotation](secrets-rotation.md) | A secret leaked, someone left, or it's the yearly rotation |

Environments:

| | Tier 1 (demo) | Tier 2 (shared VPS) |
|---|---|---|
| Web | Vercel, `smartexpiry-demo` | Caddy on the VPS |
| API | Render, `smartexpiry-api` (sleeps when idle) | 2 API replicas + 1 worker on the VPS |
| Database | Neon (Singapore) | Postgres 17 on the VPS, pgBackRest to Cloudflare R2 |
| Redis | Upstash | Redis on the VPS |
| Monitoring | Render and Vercel dashboards | Prometheus, Grafana, Loki, Uptime Kuma (SSH tunnel) |
| Deploys | `Deploy Tier 1` workflow (or [deploy-demo.md](../deploy-demo.md) by hand) | `Deploy Tier 2` workflow |
| Targets | Best effort | 99.5% a month, RPO 15 min, RTO 4 h |

Tier 3 (dedicated cloud per enterprise) isn't built yet; see the Phase 1 design, section 13.

Related: [security review](../security-review.md) (findings and open items) · [load test](../load-test.md) (capacity and how to measure it) · [restore drill reports](../drills/).
