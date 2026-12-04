# Restore drill 2026-12-04 09:34 IST

- Image: `smartexpiry-local/smartexpiry-postgres:ci`
- Target: latest (all archived WAL)
- **RTO measured: 60s** (target 4 h for Tier 2)
- **Data behind production: 0s** at the newest audit event (target 15 min; 0 when nothing changed since)
- Result: PASS

| Check | Result | Detail |
|---|---|---|
| Migrations applied | ok | 9 |
| Row-level security policies | ok | 103 |
| Runtime role without BYPASSRLS | ok | f |
| Audit log identical up to event #34 | ok | 81cc3a4978f0daffb70d1d907f60340e |

Row counts (production keeps changing while the drill runs, so small differences are expected):

| Table | Production now | Restored copy |
|---|---:|---:|
| tenants | 6 | 6 |
| stores | 13 | 13 |
| users | 13 | 13 |
| products | 17 | 17 |
| batches | 27 | 27 |
| stock_movements | 72 | 72 |
| sales | 6308 | 6308 |
| sale_lines | 12410 | 12410 |
| payments | 6309 | 6309 |
| customers | 3 | 3 |
| households | 2 | 2 |
| household_items | 25 | 25 |
| notifications | 12 | 12 |
| audit_logs | 34 | 34 |


