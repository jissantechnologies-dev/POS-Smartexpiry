/**
 * Tenant-isolation suite (Phase 1 NFR: "automated cross-tenant tests in CI").
 * Part 1 attacks through the API as a signed-in retailer. Part 2 goes straight to
 * PostgreSQL as the runtime role, proving RLS holds even when application code
 * forgets a tenant filter.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient, withContext, type PrismaClient } from "@smartexpiry/db";
import { TEST_ENV } from "./env.js";
import { LOGINS, startHarness, type Harness, type Session } from "./harness.js";

let h: Harness;
let fresh: Session;
let anna: Session;
let sa: Session;
let annaStoreId: string;
let annaTenantId: string;
let freshTenantId: string;
let annaUserId: string;

beforeAll(async () => {
  h = await startHarness();
  [fresh, anna, sa] = await Promise.all([h.login(LOGINS.freshAdmin), h.login(LOGINS.annaAdmin), h.login(LOGINS.superAdmin)]);
  annaTenantId = anna.me.activeTenant.id;
  freshTenantId = fresh.me.activeTenant.id;
  annaStoreId = (await anna.get("/stores")).body[0].id;
  annaUserId = anna.me.user.id;
});
afterAll(async () => { await h.close(); });

describe("through the API", () => {
  it("lists only the caller's own stores, staff and audit entries", async () => {
    const stores = (await fresh.get("/stores")).body.map((s: any) => s.code);
    expect(stores.sort()).toEqual(["HSR", "IND", "JPN", "KRM", "WFD"]);
    const staff = (await fresh.get("/users")).body.map((u: any) => u.email);
    expect(staff).not.toContain(LOGINS.annaAdmin);
    const audit = (await fresh.get("/audit")).body.items;
    expect(audit.length).toBeGreaterThan(0);
    expect(audit.every((a: any) => a.tenantId === freshTenantId)).toBe(true);
  });

  it("can't edit another tenant's store even with its id", async () => {
    const res = await fresh.patch(`/stores/${annaStoreId}`, { name: "Hijacked" });
    expect(res.status).toBe(404);
    const check = (await anna.get("/stores")).body.find((s: any) => s.id === annaStoreId);
    expect(check.name).not.toBe("Hijacked");
  });

  it("can't place staff in another tenant's store", async () => {
    const res = await fresh.post("/users", { name: "Spy", mobile: "9000000099", password: "long-enough-password", role: "CASHIER", storeId: annaStoreId });
    expect(res.status).toBe(400);
    expect(res.body.errors[0].field).toBe("storeId");
  });

  it("can't grant roles to, or remove roles from, another tenant's staff", async () => {
    const grant = await fresh.post(`/users/${annaUserId}/roles`, { role: "SUPPLIER" });
    expect(grant.status).toBe(404);
    const annaStaff = (await anna.get("/users")).body;
    const roleId = annaStaff.find((u: any) => u.id === annaUserId).roles[0].id;
    const revoke = await fresh.del(`/users/${annaUserId}/roles/${roleId}`);
    expect(revoke.status).toBe(404);
  });

  it("keeps retailers out of platform routes", async () => {
    expect((await fresh.get("/admin/tenants")).status).toBe(403);
    expect((await fresh.post(`/admin/tenants/${annaTenantId}/status`, { action: "suspend", reason: "nope" })).status).toBe(403);
    expect((await fresh.get("/admin/audit")).status).toBe(403);
  });

  it("lets the Super Admin see every tenant, but not act as a tenant user", async () => {
    const list = await sa.get("/admin/tenants?limit=100");
    expect(list.body.items).toHaveLength(6);
    // Platform sessions have no tenant, so tenant routes are refused.
    expect((await sa.get("/stores")).status).toBe(403);
  });
});

describe("in the database, as the runtime role", () => {
  let db: PrismaClient;
  beforeAll(() => { db = createPrismaClient(TEST_ENV.APP_DATABASE_URL); });
  afterAll(async () => { await db.$disconnect(); });

  it("returns nothing at all without a context", async () => {
    const n = await withContext(db, {}, async (tx) => ({
      tenants: await tx.tenant.count(), stores: await tx.store.count(), roles: await tx.userRole.count(),
      users: await tx.user.count(), subs: await tx.subscription.count(), audit: await tx.auditLog.count(),
    }));
    expect(n).toEqual({ tenants: 0, stores: 0, roles: 0, users: 0, subs: 0, audit: 0 });
  });

  it("filters unfiltered queries down to the active tenant", async () => {
    const r = await withContext(db, { tenantId: annaTenantId }, async (tx) => ({
      tenantIds: [...new Set((await tx.store.findMany()).map((s) => s.tenantId))],
      tenants: (await tx.tenant.findMany()).map((t) => t.legalName),
      subs: await tx.subscription.count(),
    }));
    expect(r).toEqual({ tenantIds: [annaTenantId], tenants: ["Annapoorna Supermarket"], subs: 1 });
  });

  it("rejects writes that point at another tenant", async () => {
    const insert = withContext(db, { tenantId: freshTenantId }, (tx) =>
      tx.store.create({ data: { tenantId: annaTenantId, code: "EVIL", name: "Evil", city: "X", stateCode: "33" } }));
    await expect(insert).rejects.toThrow(/row-level security/);

    const update = await withContext(db, { tenantId: freshTenantId }, (tx) =>
      tx.store.updateMany({ where: { id: annaStoreId }, data: { name: "Evil" } }));
    expect(update.count).toBe(0);

    const del = await withContext(db, { tenantId: freshTenantId }, (tx) => tx.store.deleteMany({ where: { tenantId: annaTenantId } }));
    expect(del.count).toBe(0);
  });

  it("never lets a tenant create a platform role or change its own plan", async () => {
    const userId = fresh.me.user.id;
    await expect(withContext(db, { tenantId: freshTenantId, userId }, (tx) =>
      tx.userRole.create({ data: { userId, role: "SUPER_ADMIN" } }))).rejects.toThrow(/row-level security/);

    const plan = await withContext(db, { tenantId: freshTenantId, userId }, (tx) =>
      tx.subscription.updateMany({ data: { storeLimit: 999 } }));
    expect(plan.count).toBe(0);
  });

  it("keeps the audit log append-only", async () => {
    await expect(withContext(db, { platform: true }, (tx) => tx.auditLog.deleteMany({}))).rejects.toThrow(/permission denied/);
    await expect(withContext(db, { platform: true }, (tx) => tx.auditLog.updateMany({ data: { action: "x" } }))).rejects.toThrow(/permission denied/);
  });

  it("forces row-level security on every table that holds tenant data", async () => {
    // A new table with a tenant_id column but no policy fails here, not in production.
    const open = await db.$queryRaw<{ table: string }[]>`
      SELECT c.relname AS table FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT (c.relrowsecurity AND c.relforcerowsecurity)
        AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)`;
    // refresh_tokens is the one exception by design: its tenant_id is the session's active business,
    // rows hold only token hashes, and they're looked up by hash before any tenant context exists.
    expect(open.map((r) => r.table)).toEqual(["refresh_tokens"]);
  });

  it("keeps integration keys, bills and mappings inside their tenant (Phase 7)", async () => {
    const counts = (ctx: Parameters<typeof withContext>[1]) => withContext(db, ctx, async (tx) => ({
      connections: await tx.integrationConnection.count(), imports: await tx.importedTransaction.count(),
    }));
    expect(await counts({})).toEqual({ connections: 0, imports: 0 });
    expect(await counts({ tenantId: freshTenantId })).toEqual({ connections: 0, imports: 0 });
    expect((await counts({ tenantId: annaTenantId })).imports).toBeGreaterThan(0);
    // A received bill can't be rewritten after the fact, even by its own tenant.
    await expect(withContext(db, { tenantId: annaTenantId }, (tx) => tx.importedTransaction.updateMany({ data: { payload: {} } }))).rejects.toThrow(/permission denied/);
  });

  it("keeps households private to their members, and out of every retailer's sight (Phase 8)", async () => {
    const owner = createPrismaClient(TEST_ENV.DATABASE_URL);
    const ids = await owner.$queryRaw<{ mobile: string; id: string; household: string }[]>`
      SELECT mobile, id, default_household_id AS household FROM customers WHERE mobile IN ('+919845012345', '+919845098765')`;
    await owner.$disconnect();
    const priya = ids.find((r) => r.mobile === "+919845012345")!;
    const rahul = ids.find((r) => r.mobile === "+919845098765")!;

    const seen = (ctx: Parameters<typeof withContext>[1]) => withContext(db, ctx, async (tx) => ({
      households: [...new Set((await tx.householdItem.findMany()).map((i) => i.householdId))],
      customers: (await tx.customer.findMany()).map((c) => c.mobile).sort(),
    }));
    expect(await seen({})).toEqual({ households: [], customers: [] });
    expect((await seen({ customerId: rahul.id })).households).toEqual([rahul.household]);
    expect((await seen({ customerId: priya.id })).households).toEqual([priya.household]);
    // Priya sees herself and Arjun (household); Rahul only himself.
    expect((await seen({ customerId: rahul.id })).customers).toEqual(["+919845098765"]);
    // A retailer sees no household rows, and only the shoppers who consented to it.
    expect(await seen({ tenantId: freshTenantId })).toEqual({ households: [], customers: ["+919845012345"] });
    expect(await seen({ tenantId: annaTenantId })).toEqual({ households: [], customers: ["+919845012345"] });
    const kochi = (await sa.get("/admin/tenants?limit=100")).body.items.find((t: any) => t.legalName.startsWith("Kochi")).id;
    expect((await seen({ tenantId: kochi })).customers).toEqual([]);

    // Writing into someone else's household fails, and so does rewriting your own number.
    await expect(withContext(db, { customerId: rahul.id }, (tx) => tx.householdItem.create({
      data: { householdId: priya.household, name: "Sneaky", qty: 1, purchasedAt: new Date() },
    }))).rejects.toThrow(/row-level security/);
    await expect(withContext(db, { customerId: rahul.id }, (tx) => tx.customer.update({ where: { id: rahul.id }, data: { mobile: "+919845000000" } })))
      .rejects.toThrow(/permission denied/);
    await expect(withContext(db, { customerId: rahul.id }, (tx) => tx.customer.update({ where: { id: rahul.id }, data: { defaultHouseholdId: priya.household } })))
      .rejects.toThrow(/row-level security/);
  });

  it("lets consent be given only by the shopper, or at a till with a code (Phase 8)", async () => {
    const owner = createPrismaClient(TEST_ENV.DATABASE_URL);
    const [r] = await owner.$queryRaw<{ id: string }[]>`SELECT id FROM customers WHERE mobile = '+919845098765'`;
    await owner.$disconnect();
    // A retailer can't record an in-app consent on the shopper's behalf...
    await expect(withContext(db, { tenantId: annaTenantId }, (tx) => tx.retailerConsent.create({ data: { customerId: r!.id, tenantId: annaTenantId, channel: "APP" } })))
      .rejects.toThrow(/row-level security/);
    // ...nor a shopper a consent for a shop as if it were taken at its till.
    await expect(withContext(db, { customerId: r!.id }, (tx) => tx.retailerConsent.create({ data: { customerId: r!.id, tenantId: annaTenantId, channel: "POS_OTP" } })))
      .rejects.toThrow(/row-level security/);
    // The consent log is append-only.
    await expect(withContext(db, { tenantId: annaTenantId }, (tx) => tx.consentEvent.deleteMany({}))).rejects.toThrow(/permission denied/);
    // The internal linking function isn't callable by the runtime role at all.
    await expect(withContext(db, { tenantId: annaTenantId }, (tx) => tx.$queryRaw`SELECT app_link_sale(gen_random_uuid(), ${r!.id}::uuid, false)`))
      .rejects.toThrow(/permission denied/);
  });

  it("forces row-level security on the household tables too", async () => {
    const open = await db.$queryRaw<{ table: string }[]>`
      SELECT relname AS table FROM pg_class WHERE relname IN ('customers', 'households', 'household_members', 'household_invites',
        'household_items', 'item_events', 'expiry_changes', 'retailer_consents', 'consent_events')
        AND NOT (relrowsecurity AND relforcerowsecurity)`;
    expect(open).toEqual([]);
  });

  it("doesn't leak context between pooled transactions", async () => {
    await withContext(db, { tenantId: annaTenantId }, (tx) => tx.store.count());
    const after = await withContext(db, {}, (tx) => tx.store.count());
    expect(after).toBe(0);
    const raw = await db.store.count(); // outside any transaction: no context at all
    expect(raw).toBe(0);
  });
});
