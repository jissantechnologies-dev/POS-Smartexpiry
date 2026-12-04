# Load test: 50 tills

The design's Tier 2 target is **50 billing terminals at once**, with p95 under **300 ms for reads** and **600 ms for writes**, and under 1% errors.

## How to run it

The authoritative run is the **Load test** workflow (Actions → *Load test* → Run). It runs on a clean Linux runner (4 vCPU) and does the following:

1. Builds the Tier 2 stack from that commit.
2. Loads the demo data.
3. Drives 50 tills for 4 minutes with [k6](../infra/loadtest/tills.js).
4. Writes the results and the 10 slowest queries (`pg_stat_statements`) into the run summary.

Run it before a release that touches billing, sync or reports.

To run it locally against the stack in `infra/tier2` (see the README):

```bash
IP=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' smartexpiry-tier2-caddy-1)
docker run --rm --network smartexpiry-tier2_default -e TARGET_IP=$IP -e TILLS=50 -e DURATION=4m \
  -v "$PWD/infra/loadtest:/scripts" -w /scripts grafana/k6 run /scripts/tills.js
```

k6 runs inside the compose network so traffic doesn't cross Docker Desktop's port relay; `TARGET_IP` points `localhost` at Caddy, so TLS and routing are the same as production. Bring the stack up with `RATE_LIMIT_PER_MIN=1000000`: every till comes from one IP here, unlike 50 shops. Restart without it afterwards.

## What each till does

A till bills a customer every 1–3 seconds. That is far busier than a real counter, which manages one bill a minute at peak, so the test has a large safety margin. For each bill:

- **write:** `POST /pos/sales` with 1–4 lines picked at random from up to 40 products;
- **read:** `GET /sales?shiftId=` (the till's recent bills);
- every 10th bill, `GET /pos/snapshot` (the whole store catalogue, the heaviest read);
- every 10th till also polls the manager dashboard.

The tills are spread over FreshMart's stores. The demo data has stock in 2 of them, so about 25 tills per store sell the same few dozen products. That's a contention worst case: the stock rows of a popular item are locked by many bills at once.

## Results

**Not yet run on Linux.** The workflow runs once this code is on GitHub. Until then the only numbers are from a Windows laptop (Docker Desktop), and **they miss the target**:

| Run (local, 4 December 2026) | Requests/s | Read p50 / p95 | Write p50 / p95 | Errors |
|---|---:|---|---|---:|
| 50 tills, stress pace (bill every ~2 s), before the fixes below | 25.9 | 505 / 1,929 ms | 591 / 2,443 ms | 0.19% |
| Same, after the fixes | 23.8 | 549 / 2,105 ms | 845 / 2,833 ms | 0.17% |
| 50 tills, busy real pace (bill every ~15 s per till) | 6.3 | 93 / 519 ms | 109 / 729 ms | 0% |

(A further stress run with the session-check change ran while the VM was stalling, and is left out.)

**Why the laptop misses it.** The time isn't in the database: almost every statement took a few milliseconds and there were no lock waits. It's CPU in the API process, measured on an idle replica:

| | CPU per call (this VM) |
|---|---:|
| `select 1` through the raw `pg` driver | 1.2 ms (about 0.1 ms on a normal Linux server) |
| `select 1` through Prisma | 2.5 ms |
| A small interactive transaction with 2 queries, through Prisma | 8.2 ms |
| `GET /tenant` (session check, principal, 2 transactions, ~8 queries) | 87 ms |
| `GET /sales?shiftId=` | 102 ms |

At about 90 ms of CPU per request, a replica tops out near 10–20 requests a second. Once a replica is saturated, every `await` inside an open transaction waits for the event loop. Transactions then hold their pool connections longer, and requests queue for a connection ("Unable to start a transaction in the given time"). That's the cascade behind the stress-pace p95s. Fixes that cut database work (above) barely move these numbers, because the bottleneck is per-query client overhead.

**What it means for Tier 2.** A real counter bills about once a minute: 50 tills make 2–4 requests a second, roughly 10× less than the stress pace. Even this laptop serves the busy-real-pace run with p50 around 100 ms and no errors. The release gate is the workflow on Linux, where Node and `pg` run 3–10× faster per call than here.

**If the Linux run misses the target**, in order of payoff:

1. Cache the signed-in principal for a few seconds per session: one transaction fewer per request. Revocation then takes up to that long, which needs a security sign-off.
2. Serve the till's recent bills from its own IndexedDB instead of polling `GET /sales`. That's half the till's requests.
3. Add API replicas, one per spare vCPU (`API_REPLICAS`).
4. Move the hottest reads (`GET /sales`, the snapshot) to single raw-SQL queries.

## What the load test found and fixed

| Finding | Effect | Fix |
|---|---|---|
| Listing bills, purchase orders, goods receipts, households and the product master asked Prisma for a relation `_count`. Prisma 7 renders that as a `GROUP BY` over the **entire** child table. | `GET /sales` took 500–800 ms with a few thousand bills, and would keep growing with every bill ever made | Counts are taken for the rows on the page only (`countBy` in `catalogue/common.ts`) |
| No index for bills by shift, returns by bill or shift, or listings by product | Sequential scans on the till's hot path | Migration `20261208090000_hot_path_indexes` (expand-only) |
| Bills locked stock rows in line order | Two tills selling the same items in a different order could deadlock (Postgres aborts one after 1 s) | Stock movements are applied in a fixed order (by batch, then location); integration imports too |
| Each authenticated request opened a transaction just to check the session was live | One extra transaction (3 round trips) per request | The check runs inside the principal's transaction |
| Earlier in Phase 11: per-process rate limiter, parallel queries on one transaction, 2 s pool wait | Pool starvation, 5xx under load | Redis-backed limiter, sequential queries, 5 s pool wait |

`pg_stat_statements` is now on in Tier 2 (and in the workflow), and Postgres logs every statement slower than 500 ms, so a regression shows up by name.

## Reading local numbers

Local runs on Docker Desktop for Windows are **indicative only**. In the runs for this report:

- The Docker VM shared 8 vCPUs and 4 GB with Windows and other projects' containers.
- Each database round trip through Prisma cost about 3 ms, against well under 1 ms on a Linux host. A typical request makes 10–20 round trips.
- One run was voided: the VM froze for 14 minutes (Postgres logged nothing from 05:16:57 to 05:30:40), so every access token expired and every request after that failed.

The recommended Tier 2 server (4 vCPU, 8 GB, NVMe, native Docker) is in a different class. Use the workflow's numbers for decisions.

## Capacity notes

- An API replica is one Node.js process (one core). `API_REPLICAS` should be no more than the server's vCPUs minus one for Postgres. Caddy spreads requests over replicas (`least_conn`); the per-replica request counters in `/metrics` confirmed an even split (10,488 vs 10,554).
- Database connections: `API_REPLICAS × DATABASE_POOL_MAX` (default 2 × 10), plus the worker. Postgres allows 200.
