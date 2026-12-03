/**
 * Development seed. Recreates the Phase 2 sample tenants as real records so every
 * demo screen runs against the database. Safe to re-run: it clears Phase 3 tables first.
 *
 * Every seeded staff login uses DEMO_PASSWORD. Never run this against production.
 */
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { hash } from "@node-rs/argon2";
import { createPrismaClient, withContext, type Tx } from "./index.js";
import { seedCatalogue } from "./seed-catalogue.js";
import { seedInventory } from "./seed-inventory.js";
import { DEMO_PINS, seedPos } from "./seed-pos.js";
import { seedIntegrations } from "./seed-integrations.js";
import { seedHouseholds } from "./seed-households.js";
import { seedHistory } from "./seed-history.js";
import { DEFAULT_REMINDER_RULES, PLANS, type PlanCode } from "@smartexpiry/shared";
import type { HostingTier, Offering, RoleCode, TenantStatus } from "./generated/client.js";

export const DEMO_PASSWORD = "SmartExpiry@2026";
const DAY = 86_400_000;

/** GSTIN with a valid check character, from state code + PAN + entity number. */
export function gstin(state: string, pan: string, entity = "1"): string {
  const chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const body = `${state}${pan}${entity}Z`;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = chars.indexOf(body[i]!) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(v / 36) + (v % 36);
  }
  return body + chars[(36 - (sum % 36)) % 36];
}

interface SeedStore { code: string; name: string; city: string; state: string; pincode: string; address: string }
interface SeedUser { name: string; email: string; mobile: string; role: RoleCode; store?: string }
interface SeedTenant {
  legalName: string; pan: string; state: string; city: string;
  offering: Offering; tier: HostingTier; status: TenantStatus; plan: string;
  storeLimit: number; userLimit: number; pricePaise: number; ageDays: number;
  contact: { name: string; email: string; phone: string };
  stores: SeedStore[]; users: SeedUser[];
}

const TENANTS: SeedTenant[] = [
  {
    legalName: "FreshMart Stores Pvt Ltd", pan: "AABCF1234K", state: "29", city: "Bengaluru",
    offering: "POS", tier: "SHARED", status: "ACTIVE", plan: "RETAIL", storeLimit: 10, userLimit: 60, pricePaise: 149_900, ageDays: 210,
    contact: { name: "Vikram Shetty", email: "vikram@freshmartstores.in", phone: "+919845000101" },
    stores: [
      { code: "KRM", name: "Koramangala", city: "Bengaluru", state: "29", pincode: "560034", address: "80 Feet Road, 4th Block, Koramangala" },
      { code: "IND", name: "Indiranagar", city: "Bengaluru", state: "29", pincode: "560038", address: "100 Feet Road, HAL 2nd Stage" },
      { code: "WFD", name: "Whitefield", city: "Bengaluru", state: "29", pincode: "560066", address: "ITPL Main Road, Whitefield" },
      { code: "JPN", name: "JP Nagar", city: "Bengaluru", state: "29", pincode: "560078", address: "24th Main, JP Nagar 6th Phase" },
      { code: "HSR", name: "HSR Layout", city: "Bengaluru", state: "29", pincode: "560102", address: "27th Main, Sector 1, HSR Layout" },
    ],
    users: [
      { name: "Vikram Shetty", email: "vikram@freshmartstores.in", mobile: "+919845000101", role: "RETAILER_ADMIN" },
      { name: "Lakshmi Narayan", email: "lakshmi@freshmartstores.in", mobile: "+919845000102", role: "STORE_MANAGER", store: "KRM" },
      { name: "Ravi Kumar", email: "ravi.k@freshmartstores.in", mobile: "+919845000103", role: "CASHIER", store: "KRM" },
      { name: "Farhan Ali", email: "farhan@freshmartstores.in", mobile: "+919845000104", role: "INVENTORY_MANAGER", store: "KRM" },
      { name: "Deepa Hegde", email: "deepa@freshmartstores.in", mobile: "+919845000105", role: "STORE_MANAGER", store: "IND" },
      { name: "Suresh Babu", email: "suresh@freshmartstores.in", mobile: "+919845000106", role: "CASHIER", store: "IND" },
    ],
  },
  {
    legalName: "Annapoorna Supermarket", pan: "AAGFA5678L", state: "33", city: "Coimbatore",
    offering: "INTEGRATION", tier: "SHARED", status: "ACTIVE", plan: "CONNECT", storeLimit: 5, userLimit: 25, pricePaise: 99_900, ageDays: 160,
    contact: { name: "Karthik Subramanian", email: "karthik@annapoorna.in", phone: "+919443000201" },
    stores: [
      { code: "RSP", name: "RS Puram", city: "Coimbatore", state: "33", pincode: "641002", address: "DB Road, RS Puram" },
      { code: "GDP", name: "Gandhipuram", city: "Coimbatore", state: "33", pincode: "641012", address: "Cross Cut Road, Gandhipuram" },
      { code: "PLM", name: "Peelamedu", city: "Coimbatore", state: "33", pincode: "641004", address: "Avinashi Road, Peelamedu" },
    ],
    users: [
      { name: "Karthik Subramanian", email: "karthik@annapoorna.in", mobile: "+919443000201", role: "RETAILER_ADMIN" },
      { name: "Meena Raman", email: "meena@annapoorna.in", mobile: "+919443000202", role: "STORE_MANAGER", store: "RSP" },
    ],
  },
  {
    legalName: "Daily Needs Hypermart Pvt Ltd", pan: "AACCD9012M", state: "27", city: "Pune",
    offering: "BOTH", tier: "ENTERPRISE", status: "ACTIVE", plan: "ENTERPRISE", storeLimit: 40, userLimit: 400, pricePaise: 0, ageDays: 95,
    contact: { name: "Aditi Kulkarni", email: "aditi@dailyneeds.co.in", phone: "+919822000301" },
    stores: [
      { code: "KTH", name: "Kothrud", city: "Pune", state: "27", pincode: "411038", address: "Paud Road, Kothrud" },
      { code: "BNR", name: "Baner", city: "Pune", state: "27", pincode: "411045", address: "Baner Road, Baner" },
    ],
    users: [{ name: "Aditi Kulkarni", email: "aditi@dailyneeds.co.in", mobile: "+919822000301", role: "RETAILER_ADMIN" }],
  },
  {
    legalName: "Green Basket Organics LLP", pan: "AAJFG3456N", state: "36", city: "Hyderabad",
    offering: "INTEGRATION", tier: "SHARED", status: "PAST_DUE", plan: "CONNECT", storeLimit: 3, userLimit: 15, pricePaise: 99_900, ageDays: 130,
    contact: { name: "Sanjana Reddy", email: "sanjana@greenbasket.in", phone: "+919849000401" },
    stores: [{ code: "JBH", name: "Jubilee Hills", city: "Hyderabad", state: "36", pincode: "500033", address: "Road No. 36, Jubilee Hills" }],
    users: [{ name: "Sanjana Reddy", email: "sanjana@greenbasket.in", mobile: "+919849000401", role: "RETAILER_ADMIN" }],
  },
  {
    legalName: "Metro Value Bazaar", pan: "AAEFM7890P", state: "24", city: "Ahmedabad",
    offering: "INTEGRATION", tier: "SHARED", status: "ACTIVE", plan: "CONNECT", storeLimit: 8, userLimit: 40, pricePaise: 99_900, ageDays: 70,
    contact: { name: "Hardik Patel", email: "hardik@metrovalue.in", phone: "+919825000501" },
    stores: [{ code: "NVR", name: "Navrangpura", city: "Ahmedabad", state: "24", pincode: "380009", address: "CG Road, Navrangpura" }],
    users: [{ name: "Hardik Patel", email: "hardik@metrovalue.in", mobile: "+919825000501", role: "RETAILER_ADMIN" }],
  },
  {
    legalName: "Kochi Fresh Mart", pan: "AAKFK2468Q", state: "32", city: "Kochi",
    offering: "POS", tier: "PILOT", status: "PENDING", plan: "PILOT", storeLimit: 1, userLimit: 5, pricePaise: 0, ageDays: 1,
    contact: { name: "Thomas Mathew", email: "thomas@kochifreshmart.in", phone: "+919847000601" },
    stores: [{ code: "EDP", name: "Edappally", city: "Kochi", state: "32", pincode: "682024", address: "NH 66, Edappally" }],
    users: [{ name: "Thomas Mathew", email: "thomas@kochifreshmart.in", mobile: "+919847000601", role: "RETAILER_ADMIN" }],
  },
];

async function seedTenant(tx: Tx, t: SeedTenant, passwordHash: string, approver: string) {
  const created = new Date(Date.now() - t.ageDays * DAY);
  const live = t.status !== "PENDING";
  const tenant = await tx.tenant.create({
    data: {
      legalName: t.legalName, gstin: gstin(t.state, t.pan), pan: t.pan, offering: t.offering, hostingTier: t.tier,
      status: t.status, city: t.city, contactName: t.contact.name, contactEmail: t.contact.email, contactPhone: t.contact.phone,
      createdAt: created, approvedAt: live ? new Date(created.getTime() + DAY) : null, approvedBy: live ? approver : null,
      settings: { invoiceFormat: "{STORE}-{TERMINAL}-{SEQ:6}", rounding: "NEAREST_RUPEE", fefo: "WARN", offlineHours: 72 },
      subscription: {
        create: {
          plan: t.plan, storeLimit: t.storeLimit, userLimit: t.userLimit, pricePaise: t.pricePaise, terminalLimit: PLANS[t.plan as PlanCode].terminalLimit,
          trialEndsAt: t.tier === "PILOT" ? new Date(Date.now() + 90 * DAY) : null,
          currentPeriodEnd: t.tier === "PILOT" ? null : new Date(Date.now() + 18 * DAY),
        },
      },
    },
  });
  const storeIds = new Map<string, string>();
  for (const s of t.stores) {
    const store = await tx.store.create({
      data: {
        tenantId: tenant.id, code: s.code, name: s.name, city: s.city, stateCode: s.state, pincode: s.pincode, address: s.address,
        locations: { create: [{ name: "Shop floor" }, { name: "Back store", kind: "BACK_STORE" }] },
      },
    });
    storeIds.set(s.code, store.id);
  }
  for (const u of t.users) {
    const user = await tx.user.create({
      data: { name: u.name, email: u.email, mobile: u.mobile, passwordHash, mobileVerifiedAt: created, emailVerifiedAt: created },
    });
    await tx.userRole.create({
      data: { userId: user.id, tenantId: tenant.id, storeId: u.store ? storeIds.get(u.store)! : null, role: u.role },
    });
  }
  await tx.auditLog.create({
    data: { tenantId: tenant.id, actorId: approver, action: live ? "tenant.approve" : "tenant.register", entity: "tenant", entityId: tenant.id, after: { status: t.status }, at: created },
  });
  return tenant;
}

/** `history` (default on) adds six weeks of FreshMart bills and wastage for reports; the API tests seed without it. */
export async function seed(url: string, opts: { quiet?: boolean; history?: boolean } = {}) {
  const prisma = createPrismaClient(url);
  const passwordHash = await hash(DEMO_PASSWORD, { algorithm: 2 /* Argon2id */ });

  await withContext(prisma, { platform: true }, async (tx) => {
    // Children first. audit_logs is append-only for the API role; the owner may clear it in dev.
    await tx.$executeRawUnsafe("TRUNCATE message_templates, staff_digests, reminder_rules, consent_events, expiry_changes, item_events, household_items, household_invites, household_members, retailer_consents, households, webhook_deliveries, item_mappings, imported_transactions, integration_connections, sync_issues, payments, sale_return_lines, sale_returns, sale_allocations, sale_lines, sales, shifts, invoice_blocks, terminals, alerts, stock_count_lines, stock_counts, stock_transfer_lines, stock_transfers, stock_adjustment_lines, stock_adjustments, goods_receipt_lines, goods_receipts, purchase_order_lines, purchase_orders, suppliers, doc_sequences, outbox, stock_movements, stock_levels, batches, tenant_products, products, tax_rates, audit_logs, refresh_tokens, user_roles, locations, stores, subscriptions, tenants, users, customers RESTART IDENTITY CASCADE");

    const superAdmin = await tx.user.create({
      data: { id: randomUUID(), name: "Ananya Rao", email: "ananya@smartexpiry.in", mobile: "+919800000001", passwordHash, mobileVerifiedAt: new Date(), emailVerifiedAt: new Date() },
    });
    await tx.userRole.create({ data: { userId: superAdmin.id, role: "SUPER_ADMIN" } });

    for (const t of TENANTS) await seedTenant(tx, t, passwordHash, superAdmin.id);
    await seedCatalogue(tx, superAdmin.id);
    await seedInventory(tx, gstin);
    await seedPos(tx, (pin) => hash(pin, { algorithm: 2 }));
    await seedIntegrations(tx, gstin);

    // Reminder rules, version 1 (the migration inserts the same rows; tests may have published more).
    await tx.reminderRule.createMany({
      data: DEFAULT_REMINDER_RULES.map((r) => ({ id: randomUUID(), version: r.version, label: r.label, minShelfHrs: r.minShelfHrs, maxShelfHrs: r.maxShelfHrs, offsetsHrs: r.offsetsHrs })),
    });
    await seedHouseholds(tx);
    // After households, so none of the history links to a shopper's kitchen.
    if (opts.history !== false) await seedHistory(tx);
  }, { timeout: 180_000 });

  const counts = await withContext(prisma, { platform: true }, async (tx) => ({
    tenants: await tx.tenant.count(), stores: await tx.store.count(), users: await tx.user.count(),
    products: await tx.product.count(), batches: await tx.batch.count(),
  }));
  if (!opts.quiet) console.log(`Seeded ${counts.tenants} tenants, ${counts.stores} stores, ${counts.users} staff users, ${counts.products} products, ${counts.batches} batches.`);
  if (!opts.quiet) console.log(`Demo password for every staff login: ${DEMO_PASSWORD}`);
  if (!opts.quiet) console.log(`Till PINs: ${Object.entries(DEMO_PINS).map(([e, p]) => `${e.split("@")[0]} ${p}`).join(", ")}`);
  await prisma.$disconnect();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set. Copy .env.example to .env at the repo root.");
  // The seed wipes every table. Off this machine it needs an explicit yes.
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1"].includes(host) && process.env.SEED_ALLOW_REMOTE !== "yes") {
    throw new Error(`Refusing to wipe and seed ${host}. Set SEED_ALLOW_REMOTE=yes if this is the demo database.`);
  }
  seed(url).catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
