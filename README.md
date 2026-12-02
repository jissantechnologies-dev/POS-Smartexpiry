# SmartExpiry

Smart retail POS and grocery expiry management for Indian supermarkets, grocery shops and households.

**Current phase:** 4 · Product & batch (product master, GST table, catalogue, batches, stock ledger, FEFO).
Design reference: [docs/phase-1/smartexpiry-phase1.html](docs/phase-1/smartexpiry-phase1.html).

## Repository layout

```
apps/
  api/            NestJS 12 API (ESM). Auth, RBAC guard, tenancy, stores, staff, platform admin,
                  product master, GST rates, catalogue, batches, stock ledger, FEFO, expiry watch.
  web/            React + Vite + Tailwind v4. Tenancy, products and expiry screens use the API;
                  dashboards and POS still use sample data.
packages/
  db/             Prisma 7 schema, migrations (incl. row-level security), RLS context helper, dev seed
  shared/         Domain rules shared by web, API and mobile: money, GST, expiry/FEFO, reminders,
                  roles & permissions, plan catalogue, Indian mobile / PAN / GSTIN validation,
                  barcodes (GTIN check digits, GS1 batch/expiry strings, weighing-scale labels)
infra/            Docker Compose: Postgres 17 + Redis 7
docs/phase-1/     SRS and system design
```

Coming in later phases: `apps/worker` (BullMQ), `apps/mobile` (Expo).

## Run it

Requires Node 22+, pnpm and Docker.

```bash
cp .env.example .env
pnpm install
pnpm bootstrap      # starts Postgres + Redis, migrates, seeds
pnpm dev            # API on :3000 (docs at /docs), web on http://localhost:5173
pnpm test           # shared unit tests + API end-to-end suite (uses database smartexpiry_test)
pnpm typecheck
```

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

Phase 4 tables follow the same rules. The product master and GST table are readable by everyone; tenants may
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
every one uses the password `SmartExpiry@2026`.

| Account | Try this |
|---|---|
| Super Admin (ananya@smartexpiry.in) | **Retailers** → Pending → review *Kochi Fresh Mart* → Approve. **Subscriptions** → change a plan or limit. |
| Pending retailer (thomas@kochifreshmart.in) | Lands on "Awaiting approval". Approve it as Super Admin, then reload. |
| Retailer Admin (vikram@freshmartstores.in) | **Stores & staff**: add a store, add a cashier, remove a role. **Settings**, **Subscription**. |
| Store Manager (lakshmi@freshmartstores.in) | Sees only Koramangala's staff; can add cashiers and inventory staff there only. |
| Cashier (ravi.k@freshmartstores.in) | Lands on the POS (still sample data). **Products** and **Expiry watch** are read-only for Koramangala. |
| Retailer Admin, Phase 4 | **Products**: scan `8901262150040` (milk) or `(01)08906002480128(17)271231(10)MD2` (GS1: fills batch and expiry); scan `2100176012505` (1.25 kg tomato scale label). Add stock to milk with an expiry months away to see the date warning. **Expiry watch**: one expired Dahi batch, 7/15/30-day buckets, correct a date with a reason. |
| Super Admin, Phase 4 | **Product master**: review products retailers propose. **GST rates**: add a rate from a future date; the current one closes the day before. |
| Shopper | "Shoppers" tab → mobile `98450 12345` → the code is shown on screen in development. |
| New retailer | **Register your business** → "Fill with sample details" → verify the mobile with the on-screen code. |

API docs (OpenAPI) are at http://localhost:3000/docs.

## API surface

| Area | Endpoints |
|---|---|
| Auth | `POST /auth/login` `/auth/refresh` `/auth/logout` `/auth/switch-tenant` `/auth/otp` `/auth/password/reset` `/auth/customer/verify` · `GET /auth/me` |
| Registration | `POST /registrations` (UC-01, needs a REGISTER SMS code) |
| Tenant | `GET /tenant` · `PATCH /tenant/settings` · `GET/POST /stores` · `PATCH /stores/:id` · `GET/POST /users` · `POST /users/:id/roles` · `DELETE /users/:id/roles/:roleId` · `GET /audit` |
| Platform | `GET /admin/overview` `/admin/tenants` `/admin/tenants/:id` `/admin/audit` · `POST /admin/tenants/:id/status` · `PATCH /admin/tenants/:id/subscription` |
| Customer | `GET/PATCH /me` |
| Products & GST | `GET /products/lookup?code=` (GTIN, GS1, scale label, SKU) · `GET /products/search?q=` · `POST /products` (409 `POSSIBLE_DUPLICATE` unless `confirmNew`) · `GET /tax-rates` · `GET /tax-rates/resolve?hsn=&on=` · admin: `GET /admin/products` · `PATCH /admin/products/:id` · `POST /admin/tax-rates` |
| Catalogue & stock | `GET/POST /catalogue` · `GET/PATCH /catalogue/:id` · `POST /catalogue/:id/batches` (422 `DATE_WARNINGS` until acknowledged) · `PATCH /batches/:id/expiry` (reason, audit, outbox `batch.expiry_corrected`) · `GET /batches/expiring?withinDays=` · `GET /fefo?tenantProductId=&storeId=&qty=` · `GET /stock/movements` · `GET /stock/locations` |

All under `/api/v1`. Errors are RFC 9457 problem details with a stable `code` (e.g. `PLAN_LIMIT`, `TENANT_PENDING`).

## Known limits of this phase

- Email verification and staff invite emails need the SMTP adapter (Phase 9). New staff get a temporary password from their admin.
- SMS uses a console adapter; a DLT-registered Indian SMS provider is wired in Phase 9.
- Customer-side tables (household, consent) get their own row-level policies in Phase 8.
- Managed Postgres (Neon/Supabase) needs the runtime role created with a password, and the owner role must be
  able to bypass RLS for the two `SECURITY DEFINER` functions. Covered in the Phase 11 deployment runbook.
- The Vercel demo (smartexpiry-demo.vercel.app) is still the static Phase 2 preview: Phase 3 needs the API hosted.
- Batches arrive as opening stock only. Purchase orders, goods receipts, adjustments, transfers, wastage and
  expiry alerts are Phase 5; the POS sells against FEFO in Phase 6. The outbox is written but not yet relayed (worker, Phase 9).
- Product images (`image_key`) and a bulk catalogue import come with the integration engine (Phase 7).
- GST rates in the sample data are illustrative and must be validated by a chartered accountant before commercial use.
