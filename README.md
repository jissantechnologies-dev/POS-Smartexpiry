# SmartExpiry

Smart retail POS and grocery expiry management for Indian supermarkets, grocery shops and households.

**Current phase:** 2 · UI/UX and application foundation (sample data, no backend yet).
Design reference: [docs/phase-1/smartexpiry-phase1.html](docs/phase-1/smartexpiry-phase1.html).

## Repository layout

```
apps/
  web/            React + TypeScript + Vite + Tailwind v4 + React Router + TanStack Query
packages/
  shared/         Pure domain logic shared by web, API and mobile:
                  money (paise, INR format), GST (CGST/SGST/IGST, GSTIN check),
                  expiry status + FEFO ordering, reminder rules + scheduling
docs/phase-1/     SRS and system design
```

Coming in later phases: `apps/api` (NestJS), `apps/worker` (BullMQ), `apps/mobile` (Expo), `packages/db` (Prisma).

## Run it

Requires Node 22+ and pnpm.

```bash
pnpm install
pnpm dev                     # http://localhost:5173
pnpm --filter @smartexpiry/shared test
pnpm typecheck
```

## Preview guide

Open http://localhost:5173 and pick a demo user on the sign-in page.

| Demo user | Lands on | Try this |
|---|---|---|
| Super Admin | `/admin` | Approve "Kochi Fresh Mart" in the retailers table; hover the MRR chart |
| Retailer Admin | `/retail` | Batches needing action, store performance, then **Open POS** |
| Cashier | `/pos` | Type `milk` + Enter, scan `8901725181222`, enter mobile `98450 12345`, pay with F8 |
| Customer | `/customer` | Tap **Used** on an item; tap an item to see its reminder schedule |

POS details worth checking:

- The earliest-expiring sellable batch is chosen automatically (FEFO). Expired batches are never offered.
- Picking a later batch shows a warning that the override will be logged.
- The **Online** pill simulates a network drop; bills completed offline are counted as queued.
- Tax is MRP-inclusive and split into CGST + SGST for an intra-state (Karnataka) sale.

`/register` walks through retailer sign-up with live GSTIN checksum validation.

## Notes

- Sign-in is demo-only and stored in `localStorage`. Real auth, RBAC and tenant isolation are Phase 3.
- GST rates in the sample data are illustrative and must be validated by a chartered accountant before commercial use.
- Sample brands and products are used only as realistic demo data.
