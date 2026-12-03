/**
 * Phase 4: product master, catalogue, GST, batches, FEFO and the stock ledger.
 * Seed data is relative to today (see packages/db/src/seed-catalogue.ts).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient, withContext, type PrismaClient } from "@smartexpiry/db";
import { gtinCheckDigit, makeScaleBarcode } from "@smartexpiry/shared";
import { TEST_ENV } from "./env.js";
import { LOGINS, startHarness, type Harness, type Session } from "./harness.js";
import { DbService } from "../src/db/db.service.js";
import { StockLedger, addDays, todayIst } from "../src/catalogue/common.js";

let h: Harness;
let fresh: Session, krm: Session, cashier: Session, anna: Session, sa: Session;
let freshTenantId: string, annaTenantId: string;
let catalogue: any[];
const item = (name: string) => catalogue.find((c) => c.product.name.startsWith(name))!;
let owner: PrismaClient;
let app: PrismaClient;

beforeAll(async () => {
  h = await startHarness();
  [fresh, krm, cashier, anna, sa] = await Promise.all([
    h.login(LOGINS.freshAdmin), h.login(LOGINS.krmManager), h.login(LOGINS.krmCashier), h.login(LOGINS.annaAdmin), h.login(LOGINS.superAdmin),
  ]);
  freshTenantId = fresh.me.activeTenant.id;
  annaTenantId = anna.me.activeTenant.id;
  catalogue = (await fresh.get("/catalogue")).body;
  owner = createPrismaClient(TEST_ENV.DATABASE_URL);
  app = createPrismaClient(TEST_ENV.APP_DATABASE_URL);
});
afterAll(async () => {
  await Promise.all([owner.$disconnect(), app.$disconnect()]);
  await h.close();
});

const locationsOf = async (s: Session, code: string) => (await s.get("/stock/locations")).body.filter((l: any) => l.store.code === code);
const shopFloor = async (s: Session, code: string) => (await locationsOf(s, code)).find((l: any) => l.kind === "SHOP_FLOOR").id as string;

describe("scanning and the product master", () => {
  it("identifies a GTIN, a GS1 string and a scale label", async () => {
    const g = (await fresh.get("/products/lookup?code=8901262150040")).body;
    expect(g.product.name).toBe("Amul Taaza Toned Milk 500 ml");
    expect(g.listingId).toBe(item("Amul Taaza").id);

    const gs1 = (await fresh.get(`/products/lookup?code=${encodeURIComponent("(01)08901262150040(17)271231(10)TZX1")}`)).body;
    expect(gs1.code).toMatchObject({ kind: "gs1", gtin: "8901262150040", expiry: "2027-12-31", batch: "TZX1" });
    expect(gs1.product.id).toBe(g.product.id);

    const scale = (await fresh.get(`/products/lookup?code=${makeScaleBarcode("weight", "176", 1.25)}`)).body;
    expect(scale.code.label).toEqual({ kind: "weight", plu: "00176", weightKg: 1.25 });
    expect(scale.product.name).toBe("Tomato");
    // Annapoorna hasn't set up that PLU.
    expect((await anna.get(`/products/lookup?code=${makeScaleBarcode("weight", "176", 1.25)}`)).body.product).toBeNull();
  });

  it("searches by brand and name with typos", async () => {
    const names = (await fresh.get("/products/search?q=amul")).body.map((p: any) => p.name);
    expect(names).toEqual(expect.arrayContaining(["Amul Taaza Toned Milk 500 ml", "Amul Butter Pasteurised 100 g"]));
    const typo = (await fresh.get("/products/search?q=britania good day")).body;
    expect(typo[0].name).toContain("Good Day");
  });

  it("catches duplicates before creating a product (FR-PRD-03)", async () => {
    const dup = await fresh.post("/products", { name: "Taaza Toned Milk", brand: "AMUL", netQuantity: "500ml" });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe("POSSIBLE_DUPLICATE");
    expect(dup.body.candidates[0].gtin).toBe("8901262150040");

    const sameGtin = await fresh.post("/products", { gtin: "8901262150040", name: "Milk" });
    expect(sameGtin.body.code).toBe("GTIN_EXISTS");

    const badCheck = await fresh.post("/products", { gtin: "8901262150041", name: "Milk" });
    expect(badCheck.status).toBe(400);
    expect(badCheck.body.errors[0].field).toBe("gtin");
  });

  it("lets a retailer propose a product that only it sees until verified", async () => {
    const body = "890999000001";
    const gtin = body + gtinCheckDigit(body);
    const res = await fresh.post("/products", { gtin, name: "Iyengar Bakery Rusk", brand: "Iyengar", netQuantity: "300 g", hsnCode: "19054000", typicalShelfLifeDays: 60 });
    expect(res.status).toBe(201);
    expect(res.body.isVerified).toBe(false);
    expect((await fresh.get(`/products/lookup?code=${gtin}`)).body.product.id).toBe(res.body.id);
    expect((await anna.get(`/products/lookup?code=${gtin}`)).body.product).toBeNull();
    expect((await anna.post("/catalogue", { productId: res.body.id, sellPaise: 4000 })).status).toBe(400);

    expect((await fresh.patch(`/admin/products/${res.body.id}`, { isVerified: true })).status).toBe(403);
    const queue = (await sa.get("/admin/products?status=unverified")).body;
    expect(queue.map((p: any) => p.id)).toContain(res.body.id);
    expect(queue.find((p: any) => p.id === res.body.id).proposedBy).toMatch(/FreshMart/);
    expect((await sa.patch(`/admin/products/${res.body.id}`, { isVerified: true })).status).toBe(200);
    expect((await anna.get(`/products/lookup?code=${gtin}`)).body.product.id).toBe(res.body.id);
  });
});

describe("GST rates", () => {
  it("resolves rates by longest HSN prefix and date", async () => {
    expect(item("Britannia 100% Whole Wheat Bread").gst).toMatchObject({ ratePct: 0, hsnCode: "19059010" });
    expect(item("Britannia Good Day").gst).toMatchObject({ ratePct: 5, hsnCode: "1905" });
    expect(item("Coca-Cola").gst.ratePct).toBe(40);
    expect((await fresh.get("/tax-rates/resolve?hsn=19053100&on=2025-01-01")).body.ratePct).toBe(18);
    expect((await fresh.get("/tax-rates/resolve?hsn=9999")).body.code).toBe("NO_TAX_RATE");
  });

  it("only the platform changes rates, and a new rate closes the old one", async () => {
    const from = addDays(todayIst(), 30);
    expect((await fresh.post("/admin/tax-rates", { hsnCode: "3402", description: "Detergents", ratePct: 12, effectiveFrom: from })).status).toBe(403);
    const res = await sa.post("/admin/tax-rates", { hsnCode: "3402", description: "Detergents", ratePct: 12, effectiveFrom: from });
    expect(res.status).toBe(201);
    expect(res.body.closedPrevious).toBeTruthy();
    const rows = (await fresh.get("/tax-rates")).body.filter((r: any) => r.hsnCode === "3402");
    expect(rows.find((r: any) => r.ratePct === 18).effectiveTo).toBe(addDays(from, -1));
    expect((await fresh.get("/tax-rates/resolve?hsn=3402")).body.ratePct).toBe(18);
    expect((await fresh.get(`/tax-rates/resolve?hsn=3402&on=${from}`)).body.ratePct).toBe(12);
    const backdated = await sa.post("/admin/tax-rates", { hsnCode: "3402", description: "x", ratePct: 5, effectiveFrom: from });
    expect(backdated.status).toBe(400);
  });
});

describe("catalogue", () => {
  it("shows sellable stock without expired batches, scoped to the caller's stores", async () => {
    expect(catalogue).toHaveLength(17);
    const dahi = item("Mother Dairy");
    expect(dahi.stock).toBe(30);
    expect(dahi.expiredQty).toBe(3);
    expect(item("Amul Taaza").stock).toBe(70);
    const krmMilk = (await krm.get("/catalogue")).body.find((c: any) => c.id === item("Amul Taaza").id);
    expect(krmMilk.stock).toBe(40);
    expect((await anna.get("/catalogue")).body).toHaveLength(5); // milk, maggi, salt + oil and tomato for the Phase 7 GoFrugal demo
  });

  it("checks prices and audits price changes", async () => {
    const atta = item("Aashirvaad");
    expect((await fresh.patch(`/catalogue/${atta.id}`, { sellPaise: 31000 })).body.errors[0].field).toBe("sellPaise");
    expect((await fresh.patch(`/catalogue/${atta.id}`, { sellPaise: 27900 })).status).toBe(200);
    const audit = (await fresh.get("/audit")).body.items[0];
    expect(audit).toMatchObject({ action: "catalogue.price.update", entityId: atta.id });
    expect((await cashier.patch(`/catalogue/${atta.id}`, { sellPaise: 100 })).status).toBe(403);
  });

  it("won't list the same product twice", async () => {
    const res = await fresh.post("/catalogue", { productId: item("Tata Salt").product.id, sellPaise: 2800 });
    expect(res.body.code).toBe("ALREADY_LISTED");
  });
});

describe("batches", () => {
  it("asks for confirmation when dates look wrong, and blocks impossible ones", async () => {
    const milk = item("Amul Taaza");
    const loc = await shopFloor(fresh, "KRM");
    const typo = await fresh.post(`/catalogue/${milk.id}/batches`, { batchNo: "tz-new", expiryDate: addDays(todayIst(), 120), locationId: loc, qty: 10 });
    expect(typo.status).toBe(422);
    expect(typo.body.warnings[0].code).toBe("SHELF_LIFE_LONG");
    const expired = await fresh.post(`/catalogue/${milk.id}/batches`, { batchNo: "OLD", expiryDate: addDays(todayIst(), -2), locationId: loc, qty: 10 });
    expect(expired.status).toBe(400);
    const half = await fresh.post(`/catalogue/${milk.id}/batches`, { batchNo: "X", expiryDate: addDays(todayIst(), 2), locationId: loc, qty: 1.5 });
    expect(half.body.errors[0].field).toBe("qty");
    const ok = await fresh.post(`/catalogue/${milk.id}/batches`, { batchNo: "tz-new", expiryDate: addDays(todayIst(), 120), locationId: loc, qty: 10, acknowledgeWarnings: true });
    expect(ok.status).toBe(201);
    expect(ok.body.merged).toBe(false);
  });

  it("adds to the same batch number and expiry instead of making a twin", async () => {
    const tomato = item("Tomato");
    const detail = (await fresh.get(`/catalogue/${tomato.id}`)).body;
    const lot = detail.batches[0];
    const res = await fresh.post(`/catalogue/${tomato.id}/batches`, { batchNo: lot.batchNo, expiryDate: lot.expiryDate, locationId: await shopFloor(fresh, "KRM"), qty: 2.25 });
    expect(res.body).toMatchObject({ id: lot.id, merged: true });
    const after = (await fresh.get(`/catalogue/${tomato.id}`)).body.batches[0];
    expect(after.qty).toBe(lot.qty + 2.25);
    const ledger = (await fresh.get(`/stock/movements?batchId=${lot.id}`)).body;
    expect(ledger[0]).toMatchObject({ type: "RECEIPT", qty: 2.25, refType: "OPENING" });
  });

  it("keeps store staff to their own store", async () => {
    const milk = item("Amul Taaza");
    expect((await cashier.post(`/catalogue/${milk.id}/batches`, { batchNo: "C1", expiryDate: addDays(todayIst(), 2), locationId: await shopFloor(fresh, "KRM"), qty: 1 })).status).toBe(403);
    const ind = await shopFloor(fresh, "IND");
    expect((await krm.post(`/catalogue/${milk.id}/batches`, { batchNo: "K1", expiryDate: addDays(todayIst(), 2), locationId: ind, qty: 1 })).status).toBe(403);
    expect((await krm.get("/stock/locations")).body.every((l: any) => l.store.code === "KRM")).toBe(true);
  });

  it("corrects an expiry with a reason, audit entry and outbox event (FR-BAT-05)", async () => {
    const butter = (await fresh.get(`/catalogue/${item("Amul Butter").id}`)).body.batches[0];
    const to = addDays(butter.expiryDate, 30);
    expect((await fresh.patch(`/batches/${butter.id}/expiry`, { expiryDate: to })).status).toBe(400);
    const res = await fresh.patch(`/batches/${butter.id}/expiry`, { expiryDate: to, reason: "Label misread at receiving" });
    expect(res.body).toMatchObject({ expiryDate: to, previous: butter.expiryDate });
    const audit = (await fresh.get("/audit")).body.items[0];
    expect(audit).toMatchObject({ action: "batch.expiry.correct", entityId: butter.id });
    expect(audit.after.reason).toBe("Label misread at receiving");
    const events = await withContext(owner, { platform: true }, (tx) => tx.outbox.findMany({ where: { topic: "batch.expiry_corrected" } }));
    expect(events).toHaveLength(1);
    expect(events[0]!.tenantId).toBe(freshTenantId);
    expect(events[0]!.payload).toMatchObject({ batchId: butter.id, from: butter.expiryDate, to });
    // Tenants can write events but not read the outbox.
    expect(await withContext(app, { tenantId: freshTenantId }, (tx) => tx.outbox.count())).toBe(0);
  });
});

describe("FEFO and expiry watch", () => {
  it("sells the earliest expiry first and never an expired batch", async () => {
    const krmId = (await fresh.get("/stores")).body.find((s: any) => s.code === "KRM").id;
    const milk = await cashier.get(`/fefo?tenantProductId=${item("Amul Taaza").id}&storeId=${krmId}&qty=6`);
    expect(milk.body.policy).toBe("WARN");
    expect(milk.body.allocations.map((a: any) => [a.batchNo, a.qty])).toEqual([["TZ2611A", 4], ["TZ2611B", 2]]);
    const dahi = (await cashier.get(`/fefo?tenantProductId=${item("Mother Dairy").id}&storeId=${krmId}&qty=20`)).body;
    expect(dahi.expired.map((b: any) => b.batchNo)).toEqual(["MD1129"]);
    expect(dahi.allocations).toEqual([expect.objectContaining({ batchNo: "MD1201", qty: 18 })]);
    expect(dahi.shortBy).toBe(2);
    const indId = (await fresh.get("/stores")).body.find((s: any) => s.code === "IND").id;
    expect((await cashier.get(`/fefo?tenantProductId=${item("Amul Taaza").id}&storeId=${indId}&qty=1`)).status).toBe(403);
  });

  it("buckets stocked batches by days to expiry", async () => {
    const all = (await fresh.get("/batches/expiring?withinDays=30")).body;
    expect(all.summary.expired).toBe(1);
    expect(all.items[0]).toMatchObject({ batchNo: "MD1129", bucket: "expired", qty: 3 });
    expect(all.items.every((i: any) => i.daysLeft <= 30)).toBe(true);
    const mine = (await krm.get("/batches/expiring?withinDays=30")).body;
    expect(mine.items.length).toBeLessThan(all.items.length);
    expect(mine.items.every((i: any) => i.store.code === "KRM")).toBe(true);
  });
});

describe("stock ledger", () => {
  const ledger = () => h.app.get(StockLedger);
  const db = () => h.app.get(DbService);

  it("never lets stock go negative, even with two tills racing for the last units", async () => {
    const lot = (await fresh.get(`/catalogue/${item("Britannia 100% Whole Wheat Bread").id}`)).body.batches[0];
    const krmStock = lot.stock.find((s: any) => s.store.code === "KRM");
    expect(krmStock.qty).toBe(12);
    const take = (qty: number) => db().as({ tenantId: freshTenantId }, (tx) => ledger().move(tx, {
      tenantId: freshTenantId, batchId: lot.id, locationId: krmStock.locationId, type: "SALE", qty: -qty, refType: "TEST", refId: "race",
    }));
    const results = await Promise.allSettled([take(8), take(8)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason.code).toBe("STOCK_INSUFFICIENT");
    const after = (await fresh.get(`/catalogue/${item("Britannia 100% Whole Wheat Bread").id}`)).body.batches[0].stock.find((s: any) => s.store.code === "KRM");
    expect(after.qty).toBe(4);
    const sales = (await fresh.get(`/stock/movements?batchId=${lot.id}`)).body.filter((m: any) => m.type === "SALE");
    expect(sales).toHaveLength(1);
  });

  it("is append-only and non-negative at the database", async () => {
    const asFresh = <T,>(fn: (tx: any) => Promise<T>): Promise<T> => withContext(app, { tenantId: freshTenantId }, fn);
    await expect(asFresh((tx) => tx.$executeRaw`DELETE FROM stock_movements`)).rejects.toThrow(/permission denied/);
    await expect(asFresh((tx) => tx.$executeRaw`UPDATE stock_movements SET qty = 1`)).rejects.toThrow(/permission denied/);
    await expect(asFresh((tx) => tx.$executeRaw`UPDATE stock_levels SET qty = qty - 100000`)).rejects.toThrow(/stock_levels_qty_chk/);
  });
});

describe("tenant isolation for catalogue and stock", () => {
  it("hides another tenant's catalogue, batches and locations from the API", async () => {
    const annaItem = (await anna.get("/catalogue")).body[0];
    expect((await fresh.get(`/catalogue/${annaItem.id}`)).status).toBe(404);
    expect((await fresh.patch(`/catalogue/${annaItem.id}`, { sellPaise: 1 })).status).toBe(404);
    const annaBatch = (await anna.get(`/catalogue/${annaItem.id}`)).body.batches[0];
    expect((await fresh.patch(`/batches/${annaBatch.id}/expiry`, { expiryDate: "2030-01-01", reason: "hijack attempt" })).status).toBe(404);
    expect((await fresh.get(`/stock/movements?batchId=${annaBatch.id}`)).body).toEqual([]);
    const annaLoc = (await anna.get("/stock/locations")).body[0].id;
    const res = await fresh.post(`/catalogue/${item("Tata Salt").id}/batches`, { batchNo: "S1", expiryDate: addDays(todayIst(), 300), locationId: annaLoc, qty: 1 });
    expect(res.status).toBe(400);
    expect((await fresh.get("/batches/expiring?withinDays=365")).body.items.every((i: any) => i.store.code !== "RSP")).toBe(true);
  });

  it("holds at the database when application code forgets the tenant filter", async () => {
    const asFresh = <T,>(fn: (tx: any) => Promise<T>): Promise<T> => withContext(app, { tenantId: freshTenantId }, fn);
    const tenants: { t: string }[] = await asFresh((tx) => tx.$queryRaw`
      SELECT DISTINCT tenant_id::text AS t FROM tenant_products UNION SELECT DISTINCT tenant_id::text FROM batches
      UNION SELECT DISTINCT tenant_id::text FROM stock_levels UNION SELECT DISTINCT tenant_id::text FROM stock_movements`);
    expect(tenants.map((r) => r.t)).toEqual([freshTenantId]);

    const annaBatch = await withContext(owner, { platform: true }, (tx) => tx.batch.findFirstOrThrow({ where: { tenantId: annaTenantId }, include: { stock: true } }));
    await expect(asFresh((tx) => tx.stockMovement.create({
      data: { tenantId: annaTenantId, batchId: annaBatch.id, locationId: annaBatch.stock[0]!.locationId, type: "ADJUSTMENT", qty: -1, refType: "X", refId: "x" },
    }))).rejects.toThrow(/row-level security/);
    expect(await asFresh((tx) => tx.stockLevel.updateMany({ where: { batchId: annaBatch.id }, data: { qty: 0 } }))).toEqual({ count: 0 });

    // Tenants may only propose unverified products, as themselves, and can't edit the master.
    await expect(asFresh((tx) => tx.product.create({ data: { name: "Fake verified", matchKey: "fake", isVerified: true, createdByTenantId: freshTenantId } })))
      .rejects.toThrow(/row-level security/);
    await expect(asFresh((tx) => tx.product.create({ data: { name: "Posing", matchKey: "posing", createdByTenantId: annaTenantId } })))
      .rejects.toThrow(/row-level security/);
    expect(await asFresh((tx) => tx.product.updateMany({ data: { name: "Defaced" } }))).toEqual({ count: 0 });
    expect(await asFresh((tx) => tx.taxRate.updateMany({ data: { ratePct: 0 } }))).toEqual({ count: 0 });
  });
});
