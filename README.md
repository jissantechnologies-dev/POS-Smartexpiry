# SmartExpiry

Smart retail POS and grocery expiry management for Indian supermarkets, grocery shops and households.

**Current phase:** 11 · Hardening & deployment (Playwright browser tests and a k6 load test of 50 tills; a security review; the Tier 2 stack: Docker images, Caddy with automatic HTTPS, two API replicas and a worker, Postgres 17 with pgBackRest backups to R2 and a monthly restore drill, Prometheus, Grafana, Loki and alerts; CI/CD to the demo (Tier 1) and to a VPS (Tier 2) with automatic rollback; runbooks).
Phase 10 added reports (sales, GST, purchases, stock value, expiry, wastage, best sellers, stores; CSV), audit logs, the Super Admin dashboard, usage and message templates.
Design reference: [docs/phase-1/smartexpiry-phase1.html](docs/phase-1/smartexpiry-phase1.html).

## Repository layout

```
apps/
  api/            NestJS 12 API (ESM). Auth, RBAC guard, tenancy, stores, staff, platform admin,
                  product master, GST rates, catalogue, batches, stock ledger, FEFO, expiry watch,
                  purchasing, POS, integration engine, reminders, reports. `dist/worker.js` runs the
                  background work as a separate process.
  web/            React + Vite + Tailwind v4 PWA: retailer portal, till, integration monitor.
  mobile/         Expo (SDK 58, Expo Router) customer app: households, scanning, pack-date reading, consent
packages/
  db/             Prisma 7 schema, migrations (incl. row-level security), RLS context helper, dev seed
  shared/         Domain rules shared by web, API and mobile: money, GST, expiry/FEFO, reminders,
                  roles & permissions, plan catalogue, Indian mobile / PAN / GSTIN validation,
                  barcodes (GTIN check digits, GS1 batch/expiry strings, weighing-scale labels)
infra/            Docker Compose for development: Postgres 17 + Redis 7
infra/tier2/      Production stack for one VPS (compose, Caddy, Postgres + pgBackRest, monitoring, scripts)
infra/loadtest/   k6 load test (50 tills)
e2e/              Playwright browser tests (portal, till incl. offline, admin, phone layout)
Dockerfile        API and web images (targets `api` and `web`)
.github/workflows CI, image builds, deploys to Tier 1 and Tier 2, load test
docs/runbooks/    Operating SmartExpiry: setup, deploy and roll back, backups, incidents, secrets
docs/phase-1/     SRS and system design
docs/integration-guide.md   For POS vendors: signing, payload, idempotency, webhooks
examples/sample-connector/  Zero-dependency bill sender and webhook receiver
```

## Run it

Requires Node 22+, pnpm and Docker.

```bash
cp .env.example .env
pnpm install
pnpm bootstrap      # starts Postgres + Redis, migrates, seeds
pnpm dev            # API on :3000 (docs at /docs), web on http://localhost:5173
pnpm test           # shared unit tests + API end-to-end suite (uses database smartexpiry_test)
pnpm typecheck
pnpm dev:app        # customer app: press w for the browser, or scan the QR code with a development build
```

The app calls `http://localhost:3000/api/v1` (Android emulator: `10.0.2.2`). On a phone, set
`EXPO_PUBLIC_API_URL=http://<your-PC's-LAN-IP>:3000/api/v1` before `pnpm dev:app`. Barcode scanning works in
Expo Go; reading pack dates with the camera needs a development build (`npx expo run:android`) because ML Kit is
a native module. Everywhere else the app asks you to type what's printed, and parses that the same way.

Browser tests run against the production stack built locally (Docker; it uses the project name `smartexpiry-tier2`, so it
doesn't touch the dev containers):

```bash
cd infra/tier2
docker compose --env-file ci.env -f compose.yml -f compose.build.yml up -d --build --wait
docker compose --env-file ci.env run --rm -e SEED_ALLOW_REMOTE=yes migrate node dist/seed.js
cd ../.. && pnpm --filter @smartexpiry/e2e exec playwright install chromium && pnpm e2e   # https://localhost:8443
```

Set `E2E_BASE_URL=http://localhost:5173` to run them against `pnpm dev` instead.

Postgres listens on **5434** and Redis on **6380** to avoid clashing with other local projects.
Use `127.0.0.1`, not `localhost`, in database URLs: Prisma's engine resolves `localhost` to IPv6 on Windows.

## How tenant isolation works

1. The API connects as `smartexpiry_app`, a role with **no superuser and no BYPASSRLS**.
2. Every request runs in a transaction that first sets `app.tenant_id`, `app.user_id` and `app.platform`
   with `set_config(..., true)` (transaction-local, so pooled connections never leak context).
3. PostgreSQL policies ([migration](packages/db/prisma/migrations/20261202123500_rls/migration.sql)) filter every
   tenant table by those settings. A query with a forgotten `WHERE tenant_id` returns nothing from other tenants.
4. Tenants can never create a platform role or change their own plan; the audit log is append-only
   (the runtime role has no UPDATE or DELETE on it).
5. The guard reloads the user's roles and tenant status on every request, so removing a role, suspending a
   business or signing out takes effect immediately, not when the 15-minute access token expires.

Phase 4, 5 and 6 tables follow the same rules (receipts, adjustments, sales, payments and credit notes are append-only; only a sale line's returned quantity and a sync issue's resolution can be updated). The product master and GST table are readable by everyone; tenants may
only *propose* unverified products as themselves, and only the platform verifies or edits. The stock ledger
and outbox are append-only for the runtime role, and `CHECK (qty >= 0)` backs up the ledger's guarded updates.

`apps/api/test/isolation.e2e.ts` attacks this both through the API and directly in SQL. Weakening a single
policy makes 7 of its 12 tests fail.

## Auth summary

| Who | How | Session |
|---|---|---|
| Staff & admins | Email or mobile + password (Argon2id). 5 failures lock the login for 15 min. | 15-min JWT in memory + rotating refresh token in an httpOnly, SameSite=Strict cookie. Reusing a rotated token ends the session. |
| Shoppers | Mobile + 6-digit SMS code | Same token pair |
| Password reset | SMS code to the staff member's mobile; ends all their sessions | |

SMS codes are stored as HMACs in Redis, expire in 5 min, allow 5 attempts, 3 sends per 15 min and one per 30 s.
SMS goes to the API log in development (`SMS_PROVIDER=console`); `OTP_DEV_ECHO=true` also returns the code to
the browser. Both are refused when `NODE_ENV=production`.

## Preview guide

Sign in at http://localhost:5173. In development the sign-in page lists the seeded accounts;
every one uses the password `SmartExpiry@2026`. Till PINs: Ravi `2580`, Lakshmi `1357`, Vikram `2468`.

| Account | Try this |
|---|---|
| Super Admin (ananya@smartexpiry.in) | **Retailers** → Pending → review *Kochi Fresh Mart* → Approve. **Subscriptions** → change a plan or limit. |
| Pending retailer (thomas@kochifreshmart.in) | Lands on "Awaiting approval". Approve it as Super Admin, then reload. |
| Retailer Admin (vikram@freshmartstores.in) | **Stores & staff**: add a store, add a cashier, remove a role. **Settings**, **Subscription**. |
| Store Manager (lakshmi@freshmartstores.in) | Sees only Koramangala's staff; can add cashiers and inventory staff there only. |
| Cashier (ravi.k@freshmartstores.in) | Lands on the POS. **Products** and **Expiry watch** are read-only for Koramangala. |
| Retailer Admin, Phase 4 | **Products**: scan `8901262150040` (milk) or `(01)08906002480128(17)271231(10)MD2` (GS1: fills batch and expiry); scan `2100176012505` (1.25 kg tomato scale label). Add stock to milk with an expiry months away to see the date warning. **Expiry watch**: one expired Dahi batch, 7/15/30-day buckets, correct a date with a reason. |
| Inventory Manager, Phase 5 (farhan@freshmartstores.in) | **Purchases**: raise a PO and send it for approval (he can't approve his own). **Inventory** → Stock on hand: write off the expired Dahi (valued at cost), move stock between locations, run a stock count. **Alerts**: low stock, 30/15/7-day near-expiry and expired-on-hand. |
| Store Manager, Phase 5 (lakshmi@freshmartstores.in) | **Purchases**: approve Farhan's pending PO, then **Receive goods** on the approved one: scan a GS1 label to fill batch and expiry, split a line across two batches. **Inventory** → Transfers: Indiranagar's Surf transfer is in transit (Vikram receives it, or sign in as an Indiranagar manager). |
| Store Manager, Phase 6 (lakshmi) | Open **/pos** → set this browser up as Koramangala *Counter 2* (or move *Counter 1* here). Then **Switch cashier** in the till menu → Ravi → PIN `2580`. Open a shift with a ₹2,000 float. Scan `8901262150040`, search "maggi", add a line discount and a ₹10 bill discount, mobile `98450 12345` → **Take payment (F8)**: split cash + UPI → print 80 mm or A4. Tick *Business purchase* with GSTIN `29AAGCS4410M1Z8` for a B2B invoice. **F4** holds a bill. |
| Offline, Phase 6 | With the till open, stop the API (or DevTools → Network → Offline). Keep billing: the header turns amber and counts queued bills; numbers continue from this till's reserved block. Start the API again: bills sync, and anything that didn't add up (stock short, price changed) shows under **Invoices → Sync issues**. |
| Returns, Phase 6 | At the till, **Return (F9)** → `KRM-T1-000003` → return an item to the shelf or write it off. As Ravi, a manager approves with their PIN (Lakshmi `1357`). A credit note `KRM-CN-…` prints. |
| Manager, Phase 6 | **Invoices**: yesterday's 8 bills (one B2B, one offline with a price-change issue, one partly returned); reprint, or send the e-bill (the SMS link is in the API log; it opens at `/bill/…`). **Shifts**: yesterday's closed ₹50 short. **Tills**: rename or turn off. **Customers**: by mobile. Close a shift at the till with a cash count to see the variance. |
| Super Admin, Phase 4 | **Product master**: review products retailers propose. **GST rates**: add a rate from a future date; the current one closes the day before. |
| Retailer Admin, Phase 7 (karthik@annapoorna.in) | **POS integration**: the seeded *GoFrugal* connection has 6 bills; about two minutes after the API starts, 4 are imported, 1 waits for mapping (Aavin milk) and 1 has failed (Maggi qty 1.5). **Issue key** → copy the key and secret → run the sample connector (`examples/sample-connector`, see its README) with the receiver as the webhook. **Item mapping** → map Aavin milk → the waiting bills go through. **Bills received** → open the failed one → see why. **Invoices** shows imported bills with an *Imported* badge. |
| Customer app, Phase 8 | `pnpm dev:app` → **w**. Sign in as Priya `98450 12345` (the code is shown in development). **Kitchen**: items by expiry: expired bread, today, this week, ghee with no date ("Expiry needed"), and bills from FreshMart. Filter by Fridge/Freezer/Pantry; open spinach → **Used some** 0.1 kg; open ghee → **Add the date** → type `Mfd 01/2026 best before 12 months` → pick → **Use this date**. **Scan** → type `010890126215004017271231108B42` (a GS1 code: Amul milk, expiry and batch fill in). **Family**: Arjun is a member and Meera (`98450 12347`) has a pending invite: sign in as her to join, or cancel it and invite someone else. **Account** → Linked shops: stop linking Annapoorna (its bills leave Purchase history; items stay), link it again; monthly summary; **Your data** → download, delete with a code. Arjun `98450 12346` shares Priya's kitchen; Rahul `98450 98765` has his own. |
| Till consent, Phase 8 | At the till (Ravi), enter mobile `98450 98765` (Rahul) → **Text them a code to link** → read the consent text → enter the code shown in development → **Link**. Bill him: the items appear in Rahul's app. **Invoices** and **Customers** show *Linked to app*. |
| Super Admin, Phase 9 | **Reminder rules**: version 1 is the SRS table. **Edit and publish v2**: change *8–30 days* to `5d, 1d` → Publish; every dated item is re-planned within a tick. **Notifications**: the log of every in-app, push and email message, with status, provider id and failures; reminders waiting, due in 24 h and overdue (overdue means the worker isn't running). |
| Customer app, Phase 9 | Sign in as Priya. The envelope on **Kitchen** shows unread messages; the **inbox** has seeded reminders and a digest, plus whatever the worker sends (it runs every 30 s: items expiring today get a catch-up reminder). Open an item → **Your reminders** → *Remind me later* (this evening, tomorrow morning, in 2 days). **Account → Reminders**: reminder time, quiet hours, *Send a test*, add an email (the code is shown in development) → *Email me reminders too*; emails appear in the API log. **Family** → your days: *Suggested* follows the rules; pick days to override. On a phone build with an EAS project id (or Android FCM), notifications arrive on the phone and a tap opens the item. |
| UC-08, Phase 9 | As Vikram, **Expiry watch** → correct the date on the Amul Butter batch Priya bought. Her and Arjun's reminders move at once, and within a tick both get a "the shop corrected the date" message. |
| Retailer, Phase 10 (vikram) | **Dashboard**: today's sales, 14 days, stores, expiring stock, wastage. **Reports**: switch tabs (sales by day/store/cashier/hour, GST in GSTR-1 shape, stock value, near expiry, wastage, best sellers, stores side by side) and download any as CSV (opens in Excel with ₹). **Audit log**: open a row for before and after. |
| Super Admin, Phase 10 | **Dashboard**: retailers, MRR, 30-day volume, reminders, integration health. **Usage** per retailer (CSV). **Message templates**: change a reminder's Hindi wording; variables and SMS length are checked. **Audit log** across every tenant. |
| Shopper (web) | "Shoppers" tab → mobile `98450 12345` → the code is shown on screen in development. The full customer experience is the mobile app. |
| New retailer | **Register your business** → "Fill with sample details" → verify the mobile with the on-screen code. |

API docs (OpenAPI) are at http://localhost:3000/docs.

## API surface

| Area | Endpoints |
|---|---|
| Auth | `POST /auth/login` `/auth/refresh` `/auth/logout` `/auth/switch-tenant` `/auth/otp` `/auth/password/reset` `/auth/customer/verify` · `GET /auth/me` |
| Registration | `POST /registrations` (UC-01, needs a REGISTER SMS code) |
| Tenant | `GET /tenant` · `PATCH /tenant/settings` · `GET/POST /stores` · `PATCH /stores/:id` · `GET/POST /users` · `POST /users/:id/roles` · `DELETE /users/:id/roles/:roleId` · `GET /audit` |
| Platform | `GET /admin/overview` `/admin/dashboard` `/admin/tenants` `/admin/tenants/:id` `/admin/audit` `/admin/reports/usage` · `POST /admin/tenants/:id/status` · `PATCH /admin/tenants/:id/subscription` · `GET /admin/templates` · `PUT /admin/templates/:key/:locale` |
| Reports (`format=csv` downloads) | `GET /reports/dashboard` `/reports/sales` `/reports/gst` `/reports/purchases` `/reports/stock-value` `/reports/expiry` `/reports/wastage` `/reports/best-sellers` `/reports/stores` |
| Operations | `GET /health` (version, build) · `GET /metrics` (outside `/api/v1`; bearer `METRICS_TOKEN` in production) |
| Customer app (`X-Client: app` puts the refresh token in the body) | `GET/PATCH /me` · `GET /me/export` · `POST /me/erase/code` `/me/erase` · `GET/POST /me/households` · `PATCH /me/households/:id` · `POST /me/households/:id/default` `/:id/leave` · `PATCH /me/households/:id/me` (reminder settings) · `DELETE /me/households/:id/members/:customerId` · `POST/DELETE /me/households/:id/invites` · `GET /me/invites` · `POST /me/invites/:id/accept` `/decline` · `GET/POST /me/items` · `GET/PATCH /me/items/:id` · `POST /me/items/:id/use` `/discard` `/remove` `/restore` · `PUT /me/items/:id/expiry` · `GET /me/lookup?code=` · `GET /me/summary?month=` · `GET /me/retailers` · `POST/DELETE /me/retailers/:tenantId/consent` · `GET /me/purchases` · `GET /me/consents/log` |
| Reminders (customer) | `GET/PATCH /me/preferences` (time, quiet hours, email reminders) · `POST /me/email` `/me/email/verify` `/me/email/remove` · `POST /me/devices` `/me/devices/remove` · `GET /me/notifications` (inbox, unread) · `POST /me/notifications/read-all` `/me/notifications/test` `/me/notifications/:id/opened` · `POST /me/items/:id/snooze` · `GET /me/reminders` |
| Reminders (Super Admin) | `GET/POST /admin/reminder-rules` (versions; publishing re-plans) · `GET /admin/notifications?channel=&status=` (log and delivery health) |
| Till consent | `POST /pos/consents/code` · `POST /pos/consents` (the shopper reads back the SMS code) |
| Products & GST | `GET /products/lookup?code=` (GTIN, GS1, scale label, SKU) · `GET /products/search?q=` · `POST /products` (409 `POSSIBLE_DUPLICATE` unless `confirmNew`) · `GET /tax-rates` · `GET /tax-rates/resolve?hsn=&on=` · admin: `GET /admin/products` · `PATCH /admin/products/:id` · `POST /admin/tax-rates` |
| Catalogue & stock | `GET/POST /catalogue` · `GET/PATCH /catalogue/:id` · `POST /catalogue/:id/batches` (422 `DATE_WARNINGS` until acknowledged) · `PATCH /batches/:id/expiry` (reason, audit, outbox `batch.expiry_corrected`) · `GET /batches/expiring?withinDays=` · `GET /fefo?tenantProductId=&storeId=&qty=` · `GET /stock/movements` · `GET /stock/locations` |
| Purchasing | `GET/POST /suppliers` · `PATCH /suppliers/:id` · `GET/POST /purchase-orders` · `GET/PATCH /purchase-orders/:id` · `POST /purchase-orders/:id/actions` (submit, approve, reject, cancel, close) · `GET/POST /goods-receipts` (against a PO or direct; 422 `DATE_WARNINGS`, 409 `OVER_RECEIPT`) · `GET /goods-receipts/:id` |
| Stock operations | `GET /stock/on-hand` · `GET/POST /stock-adjustments` (reason codes, valued at batch cost) · `GET/POST /transfers` · `POST /transfers/:id/receive` · `GET/POST /counts` · `GET /counts/:id` · `PATCH /counts/:id/lines` · `POST /counts/:id/post` `/counts/:id/cancel` |
| Alerts | `GET /alerts?status=open\|all&storeId=` · `POST /alerts/scan` · `POST /alerts/:id/acknowledge` · windows set by `PATCH /tenant/settings {alertWindows}` |
| POS tills | `GET/POST /pos/terminals` (plan limit) · `POST /pos/terminals/:id/pair` (returns the device token once) · `PATCH /pos/terminals/:id` · `GET /pos/terminals/:id/session` · `POST /pos/terminals/:id/blocks` (500 invoice numbers) · `GET /pos/snapshot?storeId=` · `GET /pos/customers/lookup?mobile=` · `PUT /pos/pin` · `GET /pos/terminal/staff` and `POST /auth/pin` (with `x-terminal-token`) |
| Sales | `POST /pos/sales` (client UUID, idempotent; 422 `TOTAL_MISMATCH`, `PAYMENT_INVALID`, `EXPIRED_BATCH`) · `POST /pos/sync` (offline bills: created, replayed or rejected; problems become sync issues) · `GET /sales` · `GET /sales/:id` · `POST /sales/:id/ebill` · `GET /sales/customers` · public `GET /public/bills/:token` |
| Integration API (for POS vendors; HMAC-signed, no session) | `POST /integrations/transactions` (202, 200 duplicate, 409 `IDEMPOTENCY_CONFLICT`; `Idempotency-Key` required) · `GET /integrations/transactions?externalTxnId=|importId=` · `GET /integrations/products?code=` · `GET /integrations/health`. Guide: [docs/integration-guide.md](docs/integration-guide.md) |
| Integration monitor | `GET/POST /integrations/connections` (key and secret shown once) · `PATCH /integrations/connections/:id` · `POST /integrations/connections/:id/rotate` `/:id/ping` · `GET /integrations/imports` `/imports/:id` · `POST /integrations/imports/replay` · `GET /integrations/mappings` · `POST /integrations/mappings/:id` (map or ignore; retries waiting bills) · `GET /integrations/deliveries` · `POST /integrations/deliveries/:id/replay` |
| Returns & shifts | `POST /pos/returns` (credit note, restock or write-off, manager PIN for cashiers) · `GET/POST /pos/shifts` · `GET /pos/shifts/:id` · `POST /pos/shifts/:id/close` · `GET /pos/sync-issues` · `POST /pos/sync-issues/:id/resolve` |

All under `/api/v1`. Errors are RFC 9457 problem details with a stable `code` (e.g. `PLAN_LIMIT`, `TENANT_PENDING`).

## Running it in production

- **Tier 1** (demo and the first pilots): Vercel + Render + Neon + Upstash. [docs/deploy-demo.md](docs/deploy-demo.md).
- **Tier 2** (paying customers): one VPS running [infra/tier2](infra/tier2). Start at [docs/runbooks/](docs/runbooks/README.md).
- Security review and open items: [docs/security-review.md](docs/security-review.md). Load test: [docs/load-test.md](docs/load-test.md).
- `GET /api/v1/health` reports the version and build; `/metrics` (Prometheus) needs `METRICS_TOKEN` in production. `/docs` is shown in production only with `API_DOCS=on`.

## Known limits of this phase

- Imported bills create sales only. Returns and edits stay in the source POS (an imported sale can't be returned here). Imported bills for a consenting shopper link to their household like till bills.
- Push needs a phone build: an EAS project id for Expo push (`PUSH_PROVIDER=expo`), or an Android build with Firebase for `PUSH_PROVIDER=fcm` (`FCM_SERVICE_ACCOUNT`). Expo Go and the web preview use the inbox. The demo runs console providers: messages are logged, not sent.
- Email reminders need a verified address, added in the app. A staff email isn't verified by a code yet (the seed marks them verified); staff digests go to verified addresses only.
- SMS goes through MSG91's Flow API with DLT-approved templates (`SMS_PROVIDER=msg91`, `MSG91_TEMPLATES` maps OTP, invite and e-bill keys to template ids). Templates must be registered with the operators first; the demo stays on console.
- Reminders go out at a whole minute set by the customer (India time). A reminder planned while the worker was down is sent late, not skipped, unless the item changed meanwhile.
- Receipt photos read on the server (FR-INT-07, a *Should*) are deferred; pack dates are read on the phone.
- Reading pack dates with the camera needs a development build (ML Kit); Expo Go and the web preview type the date instead.
- App screens are in English; the language setting is stored for messages and reminders. Translations come later.
- A return at the till doesn't reduce the shopper's household items; they mark them used or removed in the app.
- The app's web preview keeps the refresh token in localStorage; on phones it's in the keychain/keystore.
- Connection secrets are sealed with a key derived from `JWT_SECRET`; changing `JWT_SECRET` means rotating every connection's key. Seeded connections have no key until one is issued.
- The webhook address check resolves DNS when sending, so a host that changes its answer between check and connect (DNS rebinding) isn't fully excluded; outbound egress filtering closes this in production.
- Background work (BullMQ imports, webhooks and notification delivery, reminder planning and sending, the outbox relay, alert scans, staff digests) runs inside the API by default. Run it separately with `pnpm --filter @smartexpiry/api start:worker` and `WORKERS=off` on the API. A sweeper re-queues anything the queue lost, so Redis can be emptied without losing bills. On Upstash's free plan BullMQ's polling uses part of the daily command allowance.
- Sale and sync calls use the cashier's session, not the till's device token; the invoice number must still come from that till's reserved block.
- The till downloads the whole store catalogue on each refresh rather than changes since the last one; fine for a few thousand items.
- E-bill SMS uses the console adapter; the link appears in the API log.
- PIN sign-in, opening and closing a shift, and returns need the network; billing and printing do not.
- New staff with an email get a welcome email (no password in it); their admin gives them a temporary password.
- Customer-side tables (households, items, consents) have their own row-level policies keyed on `app.customer_id`; work that crosses between a shop and a shopper goes through narrow `SECURITY DEFINER` functions. A shop sees a shopper's name only after they consented to that shop.
- Managed Postgres (Neon/Supabase) needs the runtime role created with a password, and the owner role must be
  able to bypass RLS for the two `SECURITY DEFINER` functions. `pnpm db:provision` does both (see `docs/deploy-demo.md`).
- The Vercel demo (smartexpiry-demo.vercel.app) runs Phase 10 (see `docs/deploy-demo.md`); once the Deploy Tier 1 secrets are set, every green commit on `main` goes there. The mobile app isn't hosted; point a local `pnpm dev:app` at the demo API with `EXPO_PUBLIC_API_URL` (and add its origin to `WEB_ORIGIN` for the web preview).
- Alerts are scanned by the worker (`ALERT_SCAN_MINUTES`, default 15) and when the alerts list is opened. Staff get one email a day (`STAFF_DIGEST_AT`, default 08:00) with open alerts in their stores; there's no push for staff.
- The outbox relay handles `batch.expiry_corrected` (customer messages); other topics are marked published until something consumes them.
- Purchase GST is computed tax-exclusive from the supplier's state; supplier invoices are not reconciled
  against receipts, and there are no supplier returns or payments yet. The POS sells against FEFO.
- A stock count lists the batches on hand at that location when it starts; a batch found that wasn't
  expected can be added through the API (`PATCH /counts/:id/lines`) but not yet from the count screen.
- Product images (`image_key`) and a bulk catalogue import are not built yet; the integration engine imports bills, not catalogues.
- GST rates in the sample data are illustrative and must be validated by a chartered accountant before commercial use.
