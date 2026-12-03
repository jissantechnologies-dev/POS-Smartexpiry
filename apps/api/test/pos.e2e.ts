/**
 * Phase 6: terminals and PIN sign-in, invoice-number blocks, shifts, live and offline billing,
 * GST invoices, returns with credit notes, e-bills, and tenant isolation for the POS tables.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient, withContext, type PrismaClient } from "@smartexpiry/db";
import { gstin } from "@smartexpiry/db/seed";
import { computeSale } from "@smartexpiry/shared";
import { TEST_ENV } from "./env.js";
import { LOGINS, refreshCookie, startHarness, type Harness, type Session } from "./harness.js";
import { todayIst } from "../src/catalogue/common.js";

let h: Harness;
let admin: Session, krm: Session, ravi: Session, ind: Session, anna: Session;
let stores: Record<string, string>;
let t1: string, t2: string, shiftId: string;
let snap: any;
let app: PrismaClient;
let annaTenantId: string;
let liveSaleId: string;
const TN_GSTIN = gstin("33", "AABCC3109H");

const item = (name: string) => snap.items.find((i: any) => i.name.includes(name));
const krmStock = async (listingId: string) => {
  const d = (await admin.get(`/catalogue/${listingId}`)).body;
  return d.batches.flatMap((b: any) => b.stock).filter((x: any) => x.store.code === "KRM").reduce((a: number, x: any) => a + x.qty, 0);
};
/** A bill as the till would send it, priced from the snapshot and totalled with the shared code. */
function bill(lines: { name: string; qty: number; batchId?: string }[], extra: Record<string, unknown> = {}, n = 9) {
  const ls = lines.map((l) => { const i = item(l.name); return { tenantProductId: i.listingId, qty: l.qty, unitPaise: i.sellPaise, gstPct: i.gstPct, ...(l.batchId ? { batchId: l.batchId } : {}) }; });
  const supply = typeof extra.buyerGstin === "string" ? (extra.buyerGstin as string).slice(0, 2) : "29";
  const total = computeSale(ls, { sellerState: "29", supplyState: supply, billDiscountPaise: (extra.billDiscountPaise as number) ?? 0 }).totals.payable;
  return {
    id: randomUUID(), terminalId: t1, shiftId, invoiceNo: `KRM-T1-${String(n).padStart(6, "0")}`, billedAt: new Date().toISOString(),
    lines: ls, payments: [{ method: "CASH", amountPaise: total, tenderedPaise: Math.ceil(total / 10_000) * 10_000 }], clientTotalPaise: total, ...extra,
  };
}
const put = (s: Session, path: string, body: object) => h.http().put(`/api/v1${path}`).set("authorization", `Bearer ${s.token}`).send(body);

beforeAll(async () => {
  h = await startHarness();
  [admin, krm, ravi, ind, anna] = await Promise.all([
    h.login(LOGINS.freshAdmin), h.login(LOGINS.krmManager), h.login(LOGINS.krmCashier), h.login(LOGINS.indManager), h.login(LOGINS.annaAdmin),
  ]);
  annaTenantId = anna.me.activeTenant.id;
  stores = Object.fromEntries((await admin.get("/stores")).body.map((s: any) => [s.code, s.id]));
  const terms = (await admin.get("/pos/terminals")).body;
  t1 = terms.find((t: any) => t.store.code === "KRM" && t.code === "T1").id;
  t2 = terms.find((t: any) => t.store.code === "KRM" && t.code === "T2").id;
  app = createPrismaClient(TEST_ENV.APP_DATABASE_URL);
});
afterAll(async () => { await app.$disconnect(); await h.close(); });

describe("terminals and PIN sign-in", () => {
  let token: string;

  it("managers add tills at their own store; cashiers can't", async () => {
    expect((await ravi.post("/pos/terminals", { storeId: stores.KRM, name: "Counter 3" })).status).toBe(403);
    expect((await krm.post("/pos/terminals", { storeId: stores.IND, name: "Counter 3" })).status).toBe(403);
    const res = await krm.post("/pos/terminals", { storeId: stores.KRM, name: "Counter 3" });
    expect(res.status).toBe(201);
    expect(res.body.terminal.code).toBe("T3");
    token = res.body.deviceToken;
    expect(token).toMatch(/^se_term_/);
  });

  it("the lock screen lists staff with a PIN who can bill at that store", async () => {
    const res = await h.http().get("/api/v1/pos/terminal/staff").set("x-terminal-token", token);
    expect(res.body.terminal).toMatchObject({ code: "T3", store: { code: "KRM" } });
    expect(res.body.staff.map((s: any) => s.name).sort()).toEqual(["Lakshmi Narayan", "Ravi Kumar", "Vikram Shetty"].sort());
    expect((await h.http().get("/api/v1/pos/terminal/staff")).body.code).toBe("TERMINAL_NOT_PAIRED");
  });

  it("signs a cashier in with a PIN, locks out guessing, and re-pairing retires the old token", async () => {
    const staff = (await h.http().get("/api/v1/pos/terminal/staff").set("x-terminal-token", token)).body.staff;
    const raviId = staff.find((s: any) => s.name === "Ravi Kumar").id;
    const ok = await h.http().post("/api/v1/auth/pin").set("x-terminal-token", token).send({ userId: raviId, pin: "2580" });
    expect(ok.status).toBe(200);
    expect(ok.body.me.user.name).toBe("Ravi Kumar");
    expect(refreshCookie(ok)).toMatch(/^se_rt=/);
    const wrong = await h.http().post("/api/v1/auth/pin").set("x-terminal-token", token).send({ userId: raviId, pin: "9999" });
    expect(wrong.body.code).toBe("INVALID_PIN");

    const re = await krm.post(`/pos/terminals/${(await krm.get("/pos/terminals")).body.find((t: any) => t.code === "T3").id}/pair`);
    expect(re.body.deviceToken).not.toBe(token);
    expect((await h.http().get("/api/v1/pos/terminal/staff").set("x-terminal-token", token)).status).toBe(401);
  });

  it("a cashier sets their own PIN, but not a guessable one", async () => {
    expect((await put(ravi, "/pos/pin", { pin: "1234", password: "SmartExpiry@2026" })).body.errors[0].field).toBe("pin");
    expect((await put(ravi, "/pos/pin", { pin: "4826", password: "wrong-password" })).body.errors[0].field).toBe("password");
    expect((await put(ravi, "/pos/pin", { pin: "4826", password: "SmartExpiry@2026" })).status).toBe(204);
  });
});

describe("till session, numbers and shift", () => {
  it("hands the till its blocks and tops them up only when needed", async () => {
    const s = (await ravi.get(`/pos/terminals/${t1}/session`)).body;
    expect(s).toMatchObject({ terminal: { code: "T1" }, store: { code: "KRM", stateCode: "29" }, lastSyncedNo: 8, shift: null });
    expect(s.blocks).toEqual([{ startNo: 1, endNo: 500 }]);
    expect(s.me.canRefund).toBe(false);
    const r1 = (await ravi.post(`/pos/terminals/${t1}/blocks`)).body;
    expect(r1.blocks).toEqual([{ startNo: 1, endNo: 500 }, { startNo: 501, endNo: 1000 }]);
    expect((await ravi.post(`/pos/terminals/${t1}/blocks`)).body.blocks).toHaveLength(2);
  });

  it("opens one shift per terminal", async () => {
    const res = await ravi.post("/pos/shifts", { terminalId: t1, openingFloatPaise: 200_000 });
    expect(res.status).toBe(201);
    shiftId = res.body.id;
    expect((await krm.post("/pos/shifts", { terminalId: t1, openingFloatPaise: 0 })).body.code).toBe("SHIFT_OPEN");
  });

  it("caches the store's catalogue with GST rates and batches, expired ones included", async () => {
    snap = (await ravi.get(`/pos/snapshot?storeId=${stores.KRM}`)).body;
    expect(item("Maggi")).toMatchObject({ gstPct: 5, uom: "PCS" });
    expect(item("Maggi").batches.length).toBeGreaterThan(0);
    expect(item("Mother Dairy").batches.some((b: any) => b.expiryDate < todayIst())).toBe(true);
    expect((await ravi.get(`/pos/snapshot?storeId=${stores.IND}`)).status).toBe(403);
  });
});

describe("billing", () => {
  it("saves a bill FEFO, takes stock, gives change, and a retry is harmless", async () => {
    const maggiBefore = await krmStock(item("Maggi").listingId);
    const b = bill([{ name: "Maggi", qty: 2 }, { name: "Tomato", qty: 0.5 }], { billDiscountPaise: 100, customerMobile: "98450 12345" });
    const res = await ravi.post("/pos/sales", b);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: "created", invoiceNo: "KRM-T1-000009", totalPaise: b.clientTotalPaise, issues: [] });
    expect(res.body.changePaise).toBe(b.payments[0]!.tenderedPaise - b.clientTotalPaise);
    liveSaleId = res.body.id;
    expect(await krmStock(item("Maggi").listingId)).toBe(maggiBefore - 2);
    const again = await ravi.post("/pos/sales", b);
    expect(again.body.status).toBe("replayed");
    expect(await krmStock(item("Maggi").listingId)).toBe(maggiBefore - 2);
  });

  it("refuses numbers outside this till's series", async () => {
    expect((await ravi.post("/pos/sales", bill([{ name: "Maggi", qty: 1 }], {}, 9))).body.code).toBe("INVOICE_NO_TAKEN");
    expect((await ravi.post("/pos/sales", { ...bill([{ name: "Maggi", qty: 1 }], {}, 10), invoiceNo: "KRM-T2-000010" })).body.code).toBe("INVOICE_NO_INVALID");
    expect((await ravi.post("/pos/sales", bill([{ name: "Maggi", qty: 1 }], {}, 2000))).body.code).toBe("INVOICE_NO_INVALID");
  });

  it("refuses what the cashier can still fix: totals, tenders, expired batches", async () => {
    expect((await ravi.post("/pos/sales", { ...bill([{ name: "Maggi", qty: 1 }], {}, 10), clientTotalPaise: 1 })).body.code).toBe("TOTAL_MISMATCH");
    const upi = bill([{ name: "Maggi", qty: 1 }], {}, 10);
    upi.payments = [{ method: "UPI", amountPaise: upi.clientTotalPaise } as never];
    const p = await ravi.post("/pos/sales", upi);
    expect(p.body.code).toBe("PAYMENT_INVALID");
    expect(p.body.errors[0].field).toBe("payments.0.reference");
    const expired = item("Mother Dairy").batches.find((b: any) => b.expiryDate < todayIst());
    expect((await ravi.post("/pos/sales", bill([{ name: "Mother Dairy", qty: 1, batchId: expired.batchId }], {}, 10))).body.code).toBe("EXPIRED_BATCH");
  });

  it("issues a B2B invoice with IGST to an out-of-state buyer", async () => {
    expect((await ravi.post("/pos/sales", bill([{ name: "Surf", qty: 1 }], { buyerGstin: "33AAAAA0000A1Z0", buyerName: "X" }, 10))).body.errors[0].field).toBe("buyerGstin");
    const b = bill([{ name: "Surf", qty: 1 }], { buyerGstin: TN_GSTIN, buyerName: "Chennai FMCG Traders" }, 10);
    const res = await ravi.post("/pos/sales", b);
    expect(res.status).toBe(201);
    const doc = (await ravi.get(`/sales/${res.body.id}`)).body;
    expect(doc).toMatchObject({ kind: "B2B", supplyState: "33", buyer: { gstin: TN_GSTIN } });
    expect(doc.totals.cgstPaise + doc.totals.sgstPaise).toBe(0);
    expect(doc.totals.igstPaise).toBeGreaterThan(0);
  });
});

describe("offline sync", () => {
  it("keeps every paid bill, records conflicts for a manager, and rejects only broken ones", async () => {
    const expired = item("Mother Dairy").batches.find((b: any) => b.expiryDate < todayIst());
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    const ok = { ...bill([{ name: "Good Day", qty: 1 }], {}, 11), billedAt: hourAgo };
    const conflicted = { ...bill([{ name: "Tata Salt", qty: 500 }, { name: "Mother Dairy", qty: 1, batchId: expired.batchId }], {}, 12), billedAt: hourAgo };
    const broken = { ...bill([{ name: "Good Day", qty: 1 }], {}, 13), invoiceNo: "KRM-T9-000013" };
    const res = await ravi.post("/pos/sync", { sales: [ok, conflicted, broken] });
    expect(res.body.results.map((r: any) => r.status)).toEqual(["created", "created", "rejected"]);
    expect(res.body.results[1].issues.map((i: any) => i.code).sort()).toEqual(["EXPIRED_SOLD", "STOCK_SHORT"]);
    expect(res.body.results[2].code).toBe("INVOICE_NO_INVALID");
    const doc = (await krm.get(`/sales/${conflicted.id}`)).body;
    expect(doc.offline).toBe(true);
    expect(new Date(doc.billedAt).toISOString()).toBe(hourAgo);
  });

  it("shows conflicts to managers, who resolve them", async () => {
    expect((await ravi.get("/pos/sync-issues")).status).toBe(403);
    const list = (await krm.get("/pos/sync-issues")).body;
    expect(list.map((i: any) => i.code)).toEqual(expect.arrayContaining(["STOCK_SHORT", "EXPIRED_SOLD", "PRICE_CHANGED"]));
    expect((await ind.get("/pos/sync-issues")).body).toEqual([]);
    const short = list.find((i: any) => i.code === "STOCK_SHORT");
    expect((await krm.post(`/pos/sync-issues/${short.id}/resolve`, { resolution: "Counted salt, posted a count" })).body.resolved).toBe(true);
    expect((await krm.get("/pos/sync-issues")).body.find((i: any) => i.id === short.id)).toBeUndefined();
  });
});

describe("invoices and e-bills", () => {
  it("cashiers see their own bills; managers their store's; other stores get nothing", async () => {
    const mine = (await ravi.get("/sales")).body;
    expect(mine.length).toBeGreaterThanOrEqual(11);
    expect(mine.every((s: any) => s.cashier === "Ravi Kumar")).toBe(true);
    expect((await krm.get("/sales?q=000009")).body[0]).toMatchObject({ invoiceNo: "KRM-T1-000009", customerMobile: "+919845012345" });
    expect((await ind.get(`/sales/${liveSaleId}`)).status).toBe(404);
  });

  it("has every field a GST invoice needs, and an SMS link that works without signing in", async () => {
    const doc = (await ravi.get(`/sales/${liveSaleId}`)).body;
    expect(doc.seller).toMatchObject({ legalName: expect.stringContaining("FreshMart"), storeCode: "KRM", stateCode: "29", gstin: expect.stringMatching(/^29/) });
    expect(doc.lines[0]).toMatchObject({ name: expect.stringContaining("Maggi"), hsnCode: "1902", gstPct: 5, batches: [expect.objectContaining({ batchNo: expect.any(String) })] });
    expect(doc.lines.reduce((a: number, l: any) => a + l.totalPaise, 0) + doc.totals.roundOffPaise).toBe(doc.totals.totalPaise);
    const sent = await ravi.post(`/sales/${liveSaleId}/ebill`, {});
    expect(sent.body).toMatchObject({ sent: true, to: "******2345" });
    const token = sent.body.link.split("/bill/")[1];
    const pub = await h.http().get(`/api/v1/public/bills/${token}`);
    expect(pub.status).toBe(200);
    expect(pub.body).toMatchObject({ invoiceNo: "KRM-T1-000009", buyer: { mobile: "******2345" }, issues: [], cashier: null });
    const forged = token.slice(0, -2) + (token.endsWith("AA") ? "BB" : "AA");
    expect((await h.http().get(`/api/v1/public/bills/${forged}`)).status).toBe(404);
  });

  it("looks up a customer by mobile and lists repeat customers", async () => {
    expect((await ravi.get("/pos/customers/lookup?mobile=9845012345")).body).toMatchObject({ registered: true, name: "Priya Menon", visits: 3 });
    expect((await ravi.get("/pos/customers/lookup?mobile=12345")).body.errors[0].field).toBe("mobile");
    const list = (await krm.get("/sales/customers")).body;
    expect(list.find((c: any) => c.mobile === "+919845012345")).toMatchObject({ visits: 3, registered: true });
    expect((await ravi.get("/sales/customers")).status).toBe(403);
  });
});

describe("returns and credit notes", () => {
  it("a cashier's refund needs a manager's PIN", async () => {
    const doc = (await ravi.get(`/sales/${liveSaleId}`)).body;
    const maggi = doc.lines.find((l: any) => l.name.startsWith("Maggi"));
    const body = { saleId: liveSaleId, reason: "Changed mind", lines: [{ saleLineId: maggi.id, qty: 1, restock: true }], refundMethod: "CASH", shiftId };
    expect((await ravi.post("/pos/returns", body)).body.code).toBe("APPROVAL_REQUIRED");
    const staff = (await admin.get("/users")).body;
    const lakshmiId = staff.find((u: any) => u.name === "Lakshmi Narayan").id;
    expect((await ravi.post("/pos/returns", { ...body, approver: { userId: lakshmiId, pin: "0000" } })).body.code).toBe("INVALID_PIN");
    const before = await krmStock(item("Maggi").listingId);
    const ok = await ravi.post("/pos/returns", { ...body, approver: { userId: lakshmiId, pin: "1357" } });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ number: "KRM-CN-000002", approvedBy: lakshmiId, wastage: null });
    expect(await krmStock(item("Maggi").listingId)).toBe(before + 1);
    expect((await ravi.post("/pos/returns", { ...body, lines: [{ saleLineId: maggi.id, qty: 2, restock: true }], approver: { userId: lakshmiId, pin: "1357" } })).body.errors[0].field).toBe("lines.0.qty");
  });

  it("the last return refunds exactly what's left; damaged goods become wastage", async () => {
    const doc = (await krm.get(`/sales/${liveSaleId}`)).body;
    const lines = doc.lines.map((l: any) => ({ saleLineId: l.id, qty: l.qty - l.returnedQty, restock: false }));
    expect((await krm.post("/pos/returns", { saleId: liveSaleId, reason: "Spoilt", lines, refundMethod: "CASH" })).body.code).toBe("NO_OPEN_SHIFT");
    const res = await krm.post("/pos/returns", { saleId: liveSaleId, reason: "Spoilt", lines, refundMethod: "UPI", refundReference: "RFND88231" });
    expect(res.status).toBe(201);
    const after = (await krm.get(`/sales/${liveSaleId}`)).body;
    expect(after.returns.reduce((a: number, r: any) => a + r.totalPaise, 0)).toBe(after.totals.totalPaise);
    expect(res.body.wastage.number).toMatch(/^ADJ\/KRM\//);
    const adj = (await krm.get("/stock-adjustments")).body.find((a: any) => a.number === res.body.wastage.number);
    expect(adj).toMatchObject({ kind: "WASTAGE", reason: "DAMAGED", note: `Returned on ${res.body.number}` });
  });
});

describe("closing the shift", () => {
  it("reports tenders and refunds, and records the variance", async () => {
    const r = (await ravi.get(`/pos/shifts/${shiftId}`)).body;
    const cash = r.tenders.find((t: any) => t.method === "CASH");
    expect(r.bills).toBe(4);
    expect(cash.refundedPaise).toBeGreaterThan(0);
    expect(r.expectedCashPaise).toBe(200_000 + cash.takenPaise - cash.refundedPaise);
    const closed = (await ravi.post(`/pos/shifts/${shiftId}/close`, { countedCashPaise: r.expectedCashPaise - 1000 })).body;
    expect(closed).toMatchObject({ status: "CLOSED", variancePaise: -1000, closedBy: "Ravi Kumar" });
    expect((await ravi.post("/pos/sales", bill([{ name: "Maggi", qty: 1 }], {}, 14))).body.code).toBe("SHIFT_CLOSED");
    expect((await ind.get(`/pos/shifts/${shiftId}`)).status).toBe(404);
    expect((await krm.get("/pos/shifts")).body.map((s: any) => s.status)).toEqual(["CLOSED", "CLOSED"]);
  });
});

describe("isolation", () => {
  it("another business sees none of it, through the API or the database", async () => {
    expect((await anna.get(`/sales/${liveSaleId}`)).status).toBe(404);
    expect((await anna.get("/pos/terminals")).body).toEqual([]);
    expect((await anna.get(`/pos/terminals/${t2}/session`)).status).toBe(404);
    const counts = await withContext(app, { tenantId: annaTenantId }, async (tx) => [
      await tx.terminal.count(), await tx.invoiceBlock.count(), await tx.shift.count(), await tx.sale.count(), await tx.saleLine.count(),
      await tx.saleAllocation.count(), await tx.payment.count(), await tx.saleReturn.count(), await tx.saleReturnLine.count(), await tx.syncIssue.count(),
    ]);
    expect(counts).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it("posted invoices and payments can't be edited or deleted, even by the owning tenant", async () => {
    const tenantId = admin.me.activeTenant.id;
    await expect(withContext(app, { tenantId }, (tx) => tx.$executeRaw`UPDATE sales SET total_paise = 1`)).rejects.toThrow(/permission denied/);
    await expect(withContext(app, { tenantId }, (tx) => tx.$executeRaw`DELETE FROM payments`)).rejects.toThrow(/permission denied/);
    await expect(withContext(app, { tenantId }, (tx) => tx.$executeRaw`UPDATE sale_lines SET unit_paise = 1`)).rejects.toThrow(/permission denied/);
  });
});
