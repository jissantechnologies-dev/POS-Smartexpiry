# Security review: Phase 11

Date: 4 December 2026 · Scope: API, web portal, POS, customer app, Tier 1 and Tier 2 deployment · Release 0.11.0

This is an internal review against the OWASP ASVS 4 level 2 headings and the design's security section. It doesn't replace an external penetration test, which is still needed before the first paying customer (see [Open items](#open-items)).

## Summary

- **Fixed in this phase:** 11 findings. None was exploitable on the demo without other weaknesses, but three would have mattered at Tier 2 scale: the per-process rate limiter, OTP codes in logs, and the public API docs.
- **Verified as sound:** 15 controls, listed below.
- **Open:** 9 items, accepted for now with a plan. Two of them, Super Admin 2FA and the external pen test, should be done before launch.

## Fixed in Phase 11

| # | Finding | Risk | Fix | Proof |
|---|---|---|---|---|
| 1 | The rate limiter counted per API process. With 2 replicas an attacker got twice the limit, and a restart reset it. | Brute force on sign-in and OTP | Shared Redis store (atomic Lua script, blocks persist across replicas); fails open if Redis is down, so an outage doesn't lock out stores | `apps/api/test/ops.e2e.ts`: two app instances share one limit |
| 2 | The console SMS provider printed OTP codes in production logs | Account takeover by anyone who can read logs | Codes are masked when `NODE_ENV=production` (except the demo), with a warning at start-up | ops test "OTP redaction" |
| 3 | Swagger UI and the OpenAPI JSON were public in production | Easier reconnaissance | Shown in production only with `API_DOCS=on` (on for the demo, off for Tier 2) | Tier 2: `/docs` returns 404 |
| 4 | 120 requests a minute per IP: a store's NAT puts every till behind one address | Stores blocked themselves at busy hours | `RATE_LIMIT_PER_MIN`, default 600; sign-in and OTP keep their own strict limits | Load test (one IP, 50 tills) |
| 5 | No `/metrics`, or (once added) it would be public | Information leak | Needs a 24+ character bearer token in production (constant-time compare); Caddy returns 404 for it from outside anyway | ops test "metrics token" |
| 6 | Some request handlers ran several queries at once on one transaction | Pool starvation under load: requests time out (a denial of service) | Queries in a transaction run one after another; pool wait 5 s; pool size configurable | Load test |
| 7 | Monitoring would need the database owner's password | Over-privileged credential on the monitoring stack | `smartexpiry_monitor` role with `pg_monitor` only | `provision.mjs` |
| 8 | Postgres could crash-loop when WAL archiving was asynchronous (orphan processes reaped by the postmaster) | Database outage | Archiving synchronous; `init: true` on the container | Stable through backups and drills |
| 9 | Production logs were coloured text including debug lines (every audit event) | Hard to search for attacks; noisy | One JSON object per line, debug off | `appLogger` in `config.ts` |
| 10 | No first-admin bootstrap: a fresh production database needed the demo seed or manual SQL | Demo passwords in production | `bootstrap.ts` creates the first Super Admin from env (random password if none) and GST rates, writes an audit row, and refuses to run twice | ops test "bootstrap leaves an existing database alone" |
| 11 | Sign-in, PIN, OTP and password-reset routes allowed 5–10 requests a minute **per IP** | A supermarket's staff share one NAT address: the 11th cashier signing in at shift change was refused (found by the browser tests once the limiter became shared) | Per-IP caps of 30–60 a minute; guessing is already stopped **per account** (below) | ops test "locks out guessing per account" |

## Verified as sound

| Area | Control |
|---|---|
| Passwords | Argon2id at the OWASP minimum (19 MiB, 2 passes); 12–128 characters; PINs hashed separately |
| Brute force | Per account: 5 wrong passwords or 5 wrong PINs lock that account for 15 minutes (whatever the IP); a one-time code allows 5 tries; code sends are capped per mobile |
| Sessions | Access JWT 15 min, HS256 pinned (no `alg` confusion), 32+ byte secret enforced at start-up |
| Refresh | Rotating refresh token in an `HttpOnly; Secure; SameSite=Strict` cookie, with reuse detection that revokes the whole family |
| Tenant isolation | Postgres row-level security on every tenant table; the API connects as `smartexpiry_app` **without BYPASSRLS**, so a missing `where` can't leak another tenant. The restore drill re-checks this on every backup. |
| Authorisation | Permission per route (`@RequirePermissions`) and store scope per role; tested per role in the API suite |
| Input | Global `ValidationPipe` with `whitelist` + `forbidNonWhitelisted`; 1 MB body limit (413); UUID params parsed |
| Output | React escapes by default; no `dangerouslySetInnerHTML` on user data; CSV export neutralises `= + - @` formula injection |
| Headers | CSP, HSTS (1 year), `nosniff`; framing refused (`DENY` from Caddy for the web app, `SAMEORIGIN` from the API); no `Server` or `X-Powered-By` header |
| CORS | Allow-list of portal origins only, credentials only for those |
| Integrations | HMAC-SHA256 signed requests with a timestamp window, compared with `timingSafeEqual`; keys shown once, stored hashed |
| Webhooks | Outbound URLs must be HTTPS and are checked against private, loopback and link-local ranges (SSRF guard), re-checked at send time |
| Audit | Append-only audit log (no update or delete grant for the runtime role); every admin and money action recorded with before and after |
| Secrets | Validated at start-up (the API refuses weak ones); never in the repo; Tier 2 secrets in `chmod 600` files; backups AES-256 encrypted |
| Transport | TLS everywhere (Caddy with automatic Let's Encrypt; Render, Vercel and Neon with TLS); Postgres and Redis not exposed outside the Docker network on Tier 2 |
| Server | UFW (SSH, 80, 443 only), fail2ban, SSH keys only, no root login, unattended security upgrades; monitoring UIs bound to 127.0.0.1 (SSH tunnel) |

## Open items

| # | Item | Severity | Plan |
|---|---|---|---|
| O1 | No second factor for Super Admins | High (one stolen password = every tenant) | TOTP for the Super Admin role before launch; then optional for retailer owners |
| O2 | No external penetration test | High | Commission one against a Tier 2 staging copy before the first paying customer |
| O3 | DPDP Act: no legal review of the privacy notice, consent wording and data-retention periods | Medium | Legal review; the product already records consent per customer and supports export and deletion |
| O4 | CSP allows `'unsafe-inline'` styles (Tailwind and chart libraries inject styles) | Low (scripts are still restricted) | Move to nonce-based styles when the chart library allows |
| O5 | No WAF or bot protection | Medium | Put Tier 2 behind Cloudflare's proxy (set `TRUST_PROXY_HOPS=2`); the free plan covers basic DDoS and bot rules |
| O6 | Alloy reads the Docker socket (read-only) to collect logs | Low (it has no inbound ports) | Accepted; the alternative is a log driver per container |
| O7 | 2 moderate `minimatch` advisories (ReDoS) in Expo build tooling | Low (build time only, not shipped) | Clears with the next Expo SDK upgrade; CI's `pnpm audit --prod --audit-level high` gate passes |
| O8 | No signed-in "change password" screen; a password changes only through the SMS reset | Low | Add **Account → Password** with the current password, ending other sessions |
| O9 | Passwords are not checked against known-breached lists (only length) | Low | Add a k-anonymity check (Have I Been Pwned range API) at sign-up and reset |

Also noted, not a vulnerability: moving a tenant from Tier 1 to Tier 2 (or to a dedicated database) has no tooling yet. It will be a manual export and import when the first customer needs it.

## How to repeat this review

- `pnpm audit --prod` (CI runs it on every push).
- `pnpm --filter @smartexpiry/api test`: the API suite, including `ops.e2e.ts` for the controls above.
- Playwright (`e2e/`) and the restore drill run in CI against the full Tier 2 stack.
- Headers check: `curl -sI https://<site>/` and <https://securityheaders.com>.
- Repeat this document's checklist for every phase that adds an endpoint, a role or an integration.
