/**
 * Phase 5: suppliers, purchase orders with approval, goods receipt, adjustments and wastage,
 * transfers, cycle counts, alerts, and tenant isolation for the new tables.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient, withContext, type PrismaClient } from "@smartexpiry/db";
import { TEST_ENV } from "./env.js";
import { LOGINS, startHarness, type Harness, type Session } from "./harness.js";
import { addDays, todayIst } from "../src/catalogue/common.js";

let h: Harness;
let admin: Session, krm: Session, farhan: Session, cashier: Session, ind: Session, anna: Session;
let freshTenantId: string, annaTenantId: string;
let stores: Record<string, string>;
let catalogue: any[];
let app: PrismaClient;
const item = (name: string) => catalogue.find((c) => c.product.name.startsWith(name))!;
const loc = async (s: Session, code: string, kind = "SHOP_FLOOR") =>
  (await s.get("/stock/locations")).body.find((l: any) => l.store.code === code && l.kind === kind).id as string;
const stockOf = async (s: Session, listingId: string, code: string, kind = "SHOP_FLOOR") => {
  const d = (await s.get(`/catalogue/${listingId}`)).body;
  return d.batches.flatMap((b: any) => b.stock).filter((x: any) => x.store.code === code && x.kind === kind).reduce((a: number, x: any) => a + x.qty, 0);
};

beforeAll(async () => {
  h = await startHarness();
  [admin, krm, farhan, cashier, ind, anna] = await Promise.all([
    h.login(LOGINS.freshAdmin), h.login(LOGINS.krmManager), h.login("farhan@freshmartstores.in"),
    h.login(LOGINS.krmCashier), h.login(LOGINS.indManager), h.login(LOGINS.annaAdmin),
  ]);
  freshTenantId = admin.me.activeTenant.id;
  annaTenantId = anna.me.activeTenant.id;
  stores = Object.fromEntries((await admin.get("/stores")).body.map((s: any) => [s.code, s.id]));
  catalogue = (await admin.get("/catalogue")).body;
  app = createPrismaClient(TEST_ENV.APP_DATABASE_URL);
});
afterAll(async () => { await app.$disconnect(); await h.close(); });

describe("suppliers", () => {
  it("validates GSTIN and keeps cashiers out", async () => {
    const bad = await farhan.post("/suppliers", { name: "Typo Traders", gstin: "29AAAAA0000A1Z0" });
    expect(bad.body.errors[0].field).toBe("gstin");
    const ok = await farhan.post("/suppliers", { name: "Mysuru Oils", stateCode: "29", paymentTermsDays: 21 });
    expect(ok.status).toBe(201);
    expect((await cashier.get("/suppliers")).status).toBe(403);
    expect((await admin.get("/suppliers")).body.map((s: any) => s.name)).toContain("Mysuru Oils");
  });
});

describe("purchase orders", () => {
  let poId: string;
  let supplierId: string;

  it("raises an order with GST from the HSN table and a store-wise number", async () => {
    supplierId = (await admin.get("/suppliers")).body.find((s: any) => s.name === "Chennai FMCG Traders").id;
    const res = await farhan.post("/purchase-orders", {
      storeId: stores.KRM, supplierId, lines: [{ tenantProductId: item("Colgate").id, qty: 10 }, { tenantProductId: item("Coca-Cola").id, qty: 24, unitCostPaise: 3000 }],
    });
    expect(res.status).toBe(201);
    expect(res.body.number).toMatch(/^PO\/KRM\/\d\d-\d\d\/00003$/); // two seeded orders before it
    poId = res.body.id;
    const po = (await farhan.get(`/purchase-orders/${poId}`)).body;
    expect(po.status).toBe("DRAFT");
    // Colgate 10 × ₹104 at 5%; Coke 24 × ₹30 at 40%; Tamil Nadu supplier to a Karnataka store: IGST.
    expect(po.taxablePaise).toBe(104000 + 72000);
    expect(po.taxPaise).toBe(5200 + 28800);
  });

  it("only managers approve, and only in their store; inventory staff can't", async () => {
    expect((await krm.post(`/purchase-orders/${poId}/actions`, { action: "approve" })).body.code).toBe("PO_INVALID_STATE"); // still a draft
    expect((await farhan.post(`/purchase-orders/${poId}/actions`, { action: "submit" })).body.status).toBe("PENDING_APPROVAL");
    expect((await farhan.post(`/purchase-orders/${poId}/actions`, { action: "approve" })).status).toBe(403);
    expect((await ind.post(`/purchase-orders/${poId}/actions`, { action: "approve" })).status).toBe(403);
    expect((await krm.post(`/purchase-orders/${poId}/actions`, { action: "reject" })).body.errors[0].field).toBe("reason");
    expect((await krm.post(`/purchase-orders/${poId}/actions`, { action: "reject", reason: "Order 12 Colgate" })).body.status).toBe("DRAFT");
    expect((await farhan.patch(`/purchase-orders/${poId}`, { lines: [{ tenantProductId: item("Colgate").id, qty: 12 }, { tenantProductId: item("Coca-Cola").id, qty: 24, unitCostPaise: 3000 }] })).status).toBe(200);
    await farhan.post(`/purchase-orders/${poId}/actions`, { action: "submit" });
    const ok = await krm.post(`/purchase-orders/${poId}/actions`, { action: "approve" });
    expect(ok.body.status).toBe("APPROVED");
    expect((await farhan.patch(`/purchase-orders/${poId}`, { notes: "late edit" })).body.code).toBe("PO_NOT_EDITABLE");
  });

  it("receives part of it into batches, blocks over-receipt, then completes", async () => {
    const back = await loc(farhan, "KRM", "BACK_STORE");
    const colgate = item("Colgate").id, coke = item("Coca-Cola").id;
    const over = await farhan.post("/goods-receipts", {
      supplierId, locationId: back, poId, lines: [{ tenantProductId: colgate, batchNo: "CS2601", expiryDate: addDays(todayIst(), 700), qty: 13 }],
    });
    expect(over.body.code).toBe("OVER_RECEIPT");

    const part = await farhan.post("/goods-receipts", {
      supplierId, locationId: back, poId, supplierInvoiceNo: "CFT/2291",
      lines: [
        { tenantProductId: colgate, batchNo: "cs2601", expiryDate: addDays(todayIst(), 700), qty: 8 },
        { tenantProductId: colgate, batchNo: "CS2602", expiryDate: addDays(todayIst(), 720), qty: 4 },
      ],
    });
    expect(part.status).toBe(201);
    expect(part.body.poStatus).toBe("PARTIALLY_RECEIVED");
    expect(part.body.number).toMatch(/^GRN\/KRM\//);
    expect(await stockOf(farhan, colgate, "KRM", "BACK_STORE")).toBe(12);
    const grn = (await farhan.get(`/goods-receipts/${part.body.id}`)).body;
    expect(grn.lines.map((l: any) => l.batchNo).sort()).toEqual(["CS2601", "CS2602"]);
    expect(grn.igstPaise).toBeGreaterThan(0);
    expect(grn.cgstPaise).toBe(0);

    const ledger = (await farhan.get(`/stock/movements?tenantProductId=${colgate}`)).body;
    expect(ledger.filter((m: any) => m.refType === "GRN")).toHaveLength(2);

    const rest = await farhan.post("/goods-receipts", { supplierId, locationId: back, poId, lines: [{ tenantProductId: coke, batchNo: "CC26A01", expiryDate: addDays(todayIst(), 150), qty: 24 }] });
    expect(rest.body.poStatus).toBe("RECEIVED");
    expect((await farhan.post("/goods-receipts", { supplierId, locationId: back, poId, lines: [{ tenantProductId: coke, batchNo: "X", expiryDate: addDays(todayIst(), 150), qty: 1 }] })).body.code).toBe("PO_NOT_RECEIVABLE");
  });

  it("takes a direct receipt with date checks and records the supplier on the batch", async () => {
    const dairy = (await admin.get("/suppliers")).body.find((s: any) => s.name === "Nandi Dairy Distributors").id;
    const back = await loc(farhan, "KRM", "BACK_STORE");
    const body = { supplierId: dairy, locationId: back, lines: [{ tenantProductId: item("Amul Taaza").id, batchNo: "TZ2612X", expiryDate: addDays(todayIst(), 90), qty: 30 }] };
    const warn = await farhan.post("/goods-receipts", body);
    expect(warn.status).toBe(422);
    expect(warn.body.warnings[0]).toMatchObject({ line: 0, code: "SHELF_LIFE_LONG" });
    const ok = await farhan.post("/goods-receipts", { ...body, acknowledgeWarnings: true });
    expect(ok.status).toBe(201);
    const ids = await withContext(app, { tenantId: freshTenantId }, (tx) => tx.batch.findFirstOrThrow({ where: { batchNo: "TZ2612X" } }));
    expect(ids.supplierId).toBe(dairy);
  });

  it("keeps a store manager to their store's orders", async () => {
    const list = (await ind.get("/purchase-orders")).body;
    expect(list.every((p: any) => p.store.code === "IND")).toBe(true);
    expect((await ind.get(`/purchase-orders/${poId}`)).status).toBe(404);
    expect((await ind.post("/purchase-orders", { storeId: stores.KRM, supplierId, lines: [{ tenantProductId: item("Colgate").id, qty: 1 }] })).status).toBe(403);
  });
});

describe("adjustments and wastage", () => {
  it("writes off expired stock as wastage valued at batch cost", async () => {
    const dahi = (await admin.get(`/catalogue/${item("Mother Dairy").id}`)).body;
    const expired = dahi.batches.find((b: any) => b.bucket === "expired");
    const at = expired.stock[0];
    const res = await krm.post("/stock-adjustments", { reason: "EXPIRED", lines: [{ batchId: expired.id, locationId: at.locationId, qty: -at.qty }] });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ kind: "WASTAGE", valuePaise: -3 * 4200 });
    const after = (await admin.get(`/catalogue/${item("Mother Dairy").id}`)).body.batches.find((b: any) => b.id === expired.id);
    expect(after.qty).toBe(0);
    const hist = (await krm.get("/stock-adjustments?kind=WASTAGE")).body[0];
    expect(hist).toMatchObject({ reason: "EXPIRED", by: "Lakshmi Narayan" });
  });

  it("refuses the wrong direction, negative stock, and cashiers", async () => {
    const tomato = (await admin.get(`/catalogue/${item("Tomato").id}`)).body.batches[0];
    const at = tomato.stock.find((s: any) => s.store.code === "KRM");
    expect((await krm.post("/stock-adjustments", { reason: "DAMAGED", lines: [{ batchId: tomato.id, locationId: at.locationId, qty: 2 }] })).status).toBe(400);
    expect((await krm.post("/stock-adjustments", { reason: "PILFERAGE", lines: [{ batchId: tomato.id, locationId: at.locationId, qty: -9999 }] })).body.code).toBe("STOCK_INSUFFICIENT");
    expect((await krm.post("/stock-adjustments", { reason: "DAMAGED", lines: [{ batchId: tomato.id, locationId: at.locationId, qty: -0.75 }] })).status).toBe(201);
    expect((await cashier.post("/stock-adjustments", { reason: "DAMAGED", lines: [{ batchId: tomato.id, locationId: at.locationId, qty: -1 }] })).status).toBe(403);
    const indLoc = await loc(admin, "IND");
    expect((await krm.post("/stock-adjustments", { reason: "FOUND", lines: [{ batchId: tomato.id, locationId: indLoc, qty: 1 }] })).status).toBe(403);
  });
});

describe("transfers", () => {
  it("dispatches from one store and receives at the other, preserving the batch", async () => {
    const butter = item("Amul Butter").id;
    const lot = (await admin.get(`/catalogue/${butter}`)).body.batches.find((b: any) => b.stock.some((s: any) => s.store.code === "KRM" && s.qty >= 10));
    const krmBefore = await stockOf(admin, butter, "KRM"), indBefore = await stockOf(admin, butter, "IND");
    const t = await krm.post("/transfers", { fromLocationId: await loc(admin, "KRM"), toLocationId: await loc(admin, "IND"), lines: [{ batchId: lot.id, qty: 10 }] });
    expect(t.status).toBe(201);
    expect(t.body).toMatchObject({ status: "DISPATCHED" });
    expect(await stockOf(admin, butter, "KRM")).toBe(krmBefore - 10);
    expect(await stockOf(admin, butter, "IND")).toBe(indBefore);
    expect((await krm.post(`/transfers/${t.body.id}/receive`, {})).status).toBe(403); // KRM can't receive for IND
    const r = await ind.post(`/transfers/${t.body.id}/receive`, { lines: [{ batchId: lot.id, receivedQty: 9 }] });
    expect(r.body.shortages).toEqual([{ batchId: lot.id, sent: 10, received: 9 }]);
    expect(await stockOf(admin, butter, "IND")).toBe(indBefore + 9);
    expect((await ind.post(`/transfers/${t.body.id}/receive`, {})).body.code).toBe("TRANSFER_RECEIVED");
  });

  it("moves stock between locations of one store in one step", async () => {
    const colgate = item("Colgate").id;
    const lot = (await admin.get(`/catalogue/${colgate}`)).body.batches.find((b: any) => b.batchNo === "CS2601");
    const t = await farhan.post("/transfers", { fromLocationId: await loc(admin, "KRM", "BACK_STORE"), toLocationId: await loc(admin, "KRM"), lines: [{ batchId: lot.id, qty: 5 }] });
    expect(t.body.status).toBe("RECEIVED");
    expect(await stockOf(admin, colgate, "KRM")).toBeGreaterThanOrEqual(5);
  });

  it("can't send more than is there", async () => {
    const lot = (await admin.get(`/catalogue/${item("Banana").id}`)).body.batches[0];
    const res = await krm.post("/transfers", { fromLocationId: await loc(admin, "KRM"), toLocationId: await loc(admin, "IND"), lines: [{ batchId: lot.id, qty: 9999 }] });
    expect(res.body.code).toBe("STOCK_INSUFFICIENT");
    expect((await krm.get("/transfers")).body.filter((t: any) => t.lines.some((l: any) => l.batchId === lot.id))).toHaveLength(0);
  });
});

describe("cycle counts", () => {
  it("snapshots a location, records counts and posts only the variance", async () => {
    const krmFloor = await loc(admin, "KRM");
    const c = await farhan.post("/counts", { locationId: krmFloor });
    expect(c.status).toBe(201);
    expect((await farhan.post("/counts", { locationId: krmFloor })).body.code).toBe("COUNT_OPEN");
    const count = (await farhan.get(`/counts/${c.body.id}`)).body;
    const salt = count.lines.find((l: any) => l.product.startsWith("Tata Salt"));
    const parle = count.lines.find((l: any) => l.product.startsWith("Parle"));
    await farhan.patch(`/counts/${c.body.id}/lines`, { lines: [
      { batchId: salt.batchId, countedQty: salt.expectedQty - 2 },
      { batchId: parle.batchId, countedQty: parle.expectedQty },
    ] });
    const posted = await farhan.post(`/counts/${c.body.id}/post`);
    expect(posted.body).toMatchObject({ status: "POSTED", variances: 1 });
    expect(posted.body.valuePaise).toBe(-2 * 2300);
    expect(await stockOf(admin, item("Tata Salt").id, "KRM")).toBe(salt.expectedQty - 2);
    expect((await farhan.post(`/counts/${c.body.id}/post`)).body.code).toBe("COUNT_CLOSED");
    const adj = (await farhan.get("/stock-adjustments?kind=COUNT")).body[0];
    expect(adj).toMatchObject({ reason: "COUNT_VARIANCE", note: count.number });
  });
});

describe("alerts", () => {
  let paneer: any;

  it("raises low stock, near-expiry and expired alerts, once each", async () => {
    // A label misread at receipt: paneer actually expired yesterday.
    paneer = (await admin.get(`/catalogue/${item("Nandini").id}`)).body.batches[0];
    await krm.patch(`/batches/${paneer.id}/expiry`, { expiryDate: addDays(todayIst(), -1), reason: "Label misread at receipt" });
    const res = (await admin.get("/alerts")).body;
    expect(new Set(res.items.map((a: any) => a.type))).toEqual(new Set(["LOW_STOCK", "NEAR_EXPIRY", "EXPIRED_ON_HAND"]));
    const milkLow = res.items.find((a: any) => a.type === "LOW_STOCK" && a.title.startsWith("Amul Taaza") && a.title.endsWith("IND"));
    expect(milkLow.detail).toMatchObject({ reorderLevel: 40 });
    expect((await admin.post("/alerts/scan")).body.raised).toBe(0);
  });

  it("resolves an alert once the condition clears, and scopes by store", async () => {
    const at = paneer.stock[0];
    await krm.post("/stock-adjustments", { reason: "EXPIRED", lines: [{ batchId: paneer.id, locationId: at.locationId, qty: -at.qty }] });
    expect((await admin.post("/alerts/scan")).body.resolved).toBeGreaterThan(0);
    const { items } = (await admin.get("/alerts")).body;
    expect(items.some((a: any) => a.type === "EXPIRED_ON_HAND")).toBe(false);
    const banana = items.find((a: any) => a.type === "NEAR_EXPIRY" && a.title.startsWith("Banana"));
    expect(banana.detail.window).toBe(7);
    const mine = (await ind.get("/alerts")).body.items;
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((a: any) => a.storeId === stores.IND)).toBe(true);
    expect((await cashier.get("/alerts")).status).toBe(403);
    expect((await ind.post(`/alerts/${banana.id}/acknowledge`)).status).toBe(404); // a KRM alert
    expect((await krm.post(`/alerts/${banana.id}/acknowledge`)).body.status).toBe("ACKNOWLEDGED");
    expect((await admin.get("/alerts")).body.items.find((a: any) => a.id === banana.id).status).toBe("ACKNOWLEDGED");
  });

  it("follows the business's own windows", async () => {
    await admin.patch("/tenant/settings", { alertWindows: [3] });
    expect((await admin.post("/alerts/scan")).body.resolved).toBeGreaterThan(0);
    const near = (await admin.get("/alerts")).body.items.filter((a: any) => a.type === "NEAR_EXPIRY");
    expect(near.length).toBeGreaterThan(0);
    expect(near.every((a: any) => a.detail.window === 3 && a.detail.daysLeft <= 3)).toBe(true);
    await admin.patch("/tenant/settings", { alertWindows: [30, 15, 7] });
  });
});

describe("tenant isolation for inventory", () => {
  it("hides another tenant's suppliers, orders, transfers and counts", async () => {
    const annaSupplier = (await anna.post("/suppliers", { name: "Madurai Wholesale", stateCode: "33" })).body.id;
    expect((await admin.get("/suppliers")).body.some((s: any) => s.id === annaSupplier)).toBe(false);
    expect((await admin.patch(`/suppliers/${annaSupplier}`, { name: "Hijack" })).status).toBe(404);
    const annaPo = await anna.post("/purchase-orders", {
      storeId: (await anna.get("/stores")).body[0].id, supplierId: annaSupplier,
      lines: [{ tenantProductId: (await anna.get("/catalogue")).body[0].id, qty: 5 }],
    });
    expect(annaPo.status).toBe(201);
    expect((await admin.get(`/purchase-orders/${annaPo.body.id}`)).status).toBe(404);
    expect((await admin.post(`/purchase-orders/${annaPo.body.id}/actions`, { action: "cancel", reason: "nope" })).status).toBe(404);
    // A FreshMart PO can't use Annapoorna's supplier, and receipts can't land in Annapoorna's stores.
    expect((await admin.post("/purchase-orders", { storeId: stores.KRM, supplierId: annaSupplier, lines: [{ tenantProductId: item("Colgate").id, qty: 1 }] })).body.errors[0].field).toBe("supplierId");
    const annaLoc = (await anna.get("/stock/locations")).body[0].id;
    const dairy = (await admin.get("/suppliers")).body[0].id;
    expect((await admin.post("/goods-receipts", { supplierId: dairy, locationId: annaLoc, lines: [{ tenantProductId: item("Colgate").id, batchNo: "X", expiryDate: addDays(todayIst(), 300), qty: 1 }] })).status).toBe(400);
    expect((await admin.post("/transfers", { fromLocationId: await loc(admin, "KRM"), toLocationId: annaLoc, lines: [{ batchId: (await admin.get(`/catalogue/${item("Colgate").id}`)).body.batches[0].id, qty: 1 }] })).status).toBe(400);
  });

  it("holds at the database for every new table", async () => {
    const tables = ["doc_sequences", "suppliers", "purchase_orders", "purchase_order_lines", "goods_receipts", "goods_receipt_lines",
      "stock_adjustments", "stock_adjustment_lines", "stock_transfers", "stock_transfer_lines", "stock_counts", "stock_count_lines", "alerts"];
    for (const t of tables) {
      const rows = await withContext(app, { tenantId: freshTenantId }, (tx) => tx.$queryRawUnsafe<{ t: string }[]>(`SELECT DISTINCT tenant_id::text AS t FROM ${t}`));
      expect(rows.every((r) => r.t === freshTenantId), t).toBe(true);
    }
    await expect(withContext(app, { tenantId: freshTenantId }, (tx) => tx.supplier.create({ data: { tenantId: annaTenantId, name: "Planted" } }))).rejects.toThrow(/row-level security/);
    await expect(withContext(app, { tenantId: freshTenantId }, (tx) => tx.$executeRaw`DELETE FROM goods_receipts`)).rejects.toThrow(/permission denied/);
    await expect(withContext(app, { tenantId: freshTenantId }, (tx) => tx.$executeRaw`UPDATE stock_adjustments SET value_paise = 0`)).rejects.toThrow(/permission denied/);
  });
});
