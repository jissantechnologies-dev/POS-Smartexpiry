/**
 * Phase 10: reports and admin. Retailer reports over six weeks of seeded history (totals agree across
 * every view and with the database), GST sections, CSV export, store scope and role limits, the
 * dashboards, retailer usage, audit search with tenant isolation, and customer message templates.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MESSAGE_TEMPLATES } from "@smartexpiry/shared";
import { LOGINS, startHarness, type Harness, type Session } from "./harness.js";
import { addDays, todayIst } from "../src/catalogue/common.js";
import { DbService } from "../src/db/db.service.js";

let h: Harness;
let vikram: Session, lakshmi: Session, ravi: Session, farhan: Session, karthik: Session, ananya: Session;
let db: DbService;
let freshId: string, annaId: string, krm: string, ind: string;
const today = todayIst();
const from = addDays(today, -29);
const period = `from=${from}&to=${today}`;

const asPlatform = <T>(fn: (tx: any) => Promise<T>) => db.as({ platform: true }, fn as any) as Promise<T>;
const totals = (r: any, i = 0) => r.sections[i].totals;

beforeAll(async () => {
  h = await startHarness({ history: true });
  [vikram, lakshmi, ravi, farhan, karthik, ananya] = await Promise.all([
    h.login(LOGINS.freshAdmin), h.login(LOGINS.krmManager), h.login(LOGINS.krmCashier), h.login("farhan@freshmartstores.in"),
    h.login(LOGINS.annaAdmin), h.login(LOGINS.superAdmin),
  ]);
  db = h.app.get(DbService);
  const tenants = await asPlatform((tx) => tx.tenant.findMany({ select: { id: true, legalName: true } })) as any[];
  freshId = tenants.find((t) => t.legalName.startsWith("FreshMart"))!.id;
  annaId = tenants.find((t) => t.legalName.startsWith("Annapoorna"))!.id;
  const stores = await asPlatform((tx) => tx.store.findMany({ where: { tenantId: freshId }, select: { id: true, code: true } })) as any[];
  krm = stores.find((s) => s.code === "KRM")!.id;
  ind = stores.find((s) => s.code === "IND")!.id;
}, 180_000);

afterAll(async () => { await h?.close(); });

describe("sales report", () => {
  it("agrees with the database and across every view", async () => {
    const start = new Date(`${from}T00:00:00+05:30`), end = new Date(`${addDays(today, 1)}T00:00:00+05:30`);
    const agg = await asPlatform((tx) => tx.sale.aggregate({ where: { tenantId: freshId, billedAt: { gte: start, lt: end } }, _count: { _all: true }, _sum: { totalPaise: true } })) as any;
    expect(agg._count._all).toBeGreaterThan(2000);

    const day = (await vikram.get(`/reports/sales?${period}&by=day`)).body;
    expect(day.report).toBe("sales-by-day");
    expect(day.sections[0].rows).toHaveLength(30);
    expect(totals(day)).toMatchObject({ bills: agg._count._all, sales: agg._sum.totalPaise });
    const net = totals(day).net;
    expect(day.kpis.find((k: any) => k.label === "Net sales")).toMatchObject({ value: net, kind: "money" });
    expect(day.kpis.find((k: any) => k.label === "Net sales").prev).toBeGreaterThan(0); // previous 30 days overlap the history

    for (const by of ["store", "cashier", "hour"]) {
      const r = (await vikram.get(`/reports/sales?${period}&by=${by}`)).body;
      expect(totals(r), by).toMatchObject({ bills: totals(day).bills, sales: totals(day).sales, net });
    }
    const cashier = (await vikram.get(`/reports/sales?${period}&by=cashier`)).body;
    expect(cashier.sections.map((s: any) => s.key)).toContain("shifts");

    const cat = (await vikram.get(`/reports/sales?${period}&by=category`)).body;
    expect(cat.sections[0].key).toBe("by_category");
    expect(totals(cat).net).toBe(net);
    const pay = (await vikram.get(`/reports/sales?${period}&by=payment`)).body;
    expect(pay.sections[0].key).toBe("by_payment");
    expect(pay.sections[0].rows.map((r: any) => r.key ?? r.mode).join(" ")).toMatch(/UPI|Cash|Card/i);
  });

  it("rejects a bad range", async () => {
    expect((await vikram.get(`/reports/sales?from=${today}&to=${addDays(today, -1)}`)).status).toBe(400);
    expect((await vikram.get(`/reports/sales?from=${addDays(today, -500)}&to=${today}`)).status).toBe(400);
    expect((await vikram.get(`/reports/sales?by=weekday`)).status).toBe(400);
  });

  it("downloads CSV with a BOM, rupees and a total row", async () => {
    const res = await vikram.get(`/reports/sales?${period}&by=store&format=csv`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/csv/);
    expect(res.headers["content-disposition"]).toMatch(/sales-by-store-.*\.csv/);
    const lines = res.text.replace(/^﻿/, "").trim().split("\r\n");
    expect(res.text.charCodeAt(0)).toBe(0xfeff);
    expect(lines[0]).toContain("Net sales (₹)");
    expect(lines.at(-1)).toMatch(/^Total,/);
    expect(lines.at(-1)).toMatch(/\d+\.\d{2}/);
    const shifts = await vikram.get(`/reports/sales?${period}&by=cashier&format=csv&section=shifts`);
    expect(shifts.text).toContain("Shifts closed");
  });
});

describe("GST report", () => {
  it("splits B2B, B2C and HSN, and inter-state B2B is IGST", async () => {
    const res = await vikram.get(`/reports/gst?${period}`);
    expect(res.status).toBe(200);
    const g = res.body;
    expect(g.sections.map((s: any) => s.key)).toEqual(["summary", "b2b", "b2cl", "b2cs", "cdnr", "hsn", "docs"]);
    expect(g.notes.join(" ")).toMatch(/accountant/);
    const sec = (k: string) => g.sections.find((s: any) => s.key === k);
    expect(sec("b2b").rows.length).toBeGreaterThan(0);
    for (const r of sec("b2b").rows) {
      if (r.pos.startsWith("29")) expect(r.igst).toBe(0);
      else expect(r.cgst + r.sgst).toBe(0);
    }
    expect(sec("b2b").rows.some((r: any) => !r.pos.startsWith("29") && r.igst > 0)).toBe(true);
    // The rate summary is the sum of B2B, B2CL and B2CS (net of credit notes to registered buyers).
    const sum = (k: string, f: string) => n(sec(k).totals?.[f]);
    expect(sum("summary", "taxable")).toBe(sum("b2b", "taxable") + sum("b2cl", "taxable") + sum("b2cs", "taxable") - sum("cdnr", "taxable"));
    expect(sum("hsn", "taxable")).toBe(sum("summary", "taxable"));
    expect(sec("docs").rows.some((r: any) => r.nature.startsWith("Invoices") && r.issued > 0)).toBe(true);
  });

  it("takes a month", async () => {
    const month = addDays(today, -32).slice(0, 7);
    const g = (await vikram.get(`/reports/gst?month=${month}`)).body;
    expect(g.from).toBe(`${month}-01`);
    expect((await vikram.get(`/reports/gst?month=2026-13`)).status).toBe(400);
  });
});

const n = (v: unknown) => Number(v ?? 0);

describe("stock reports", () => {
  it("values stock, expiry, wastage, best sellers and stores", async () => {
    const stock = (await vikram.get("/reports/stock-value")).body;
    expect(stock.sections.map((s: any) => s.key)).toEqual(["by_store", "by_category"]);
    expect(totals(stock).cost).toBeGreaterThan(0);
    expect(totals(stock).cost).toBe(totals(stock, 1).cost);

    const exp = (await vikram.get("/reports/expiry?withinDays=30")).body;
    expect(exp.sections.map((s: any) => s.key)).toEqual(["summary", "batches"]);
    expect(exp.sections[1].rows.every((r: any) => r.days <= 30)).toBe(true);

    const waste = (await vikram.get(`/reports/wastage?from=${addDays(today, -45)}&to=${today}`)).body;
    expect(waste.kpis[0].value).toBeGreaterThan(0);
    expect(waste.sections.map((s: any) => s.key)).toEqual(["by_reason", "by_category", "by_store", "by_product", "by_month"]);
    expect(totals(waste).value).toBe(waste.kpis[0].value);

    const top = (await vikram.get(`/reports/best-sellers?${period}&limit=10&sort=qty`)).body;
    expect(top.sections[0].rows).toHaveLength(10);
    const qty = top.sections[0].rows.map((r: any) => r.qty);
    expect([...qty].sort((a, b) => b - a)).toEqual(qty);

    const st = (await vikram.get(`/reports/stores?${period}`)).body;
    expect(st.sections[0].rows.length).toBeGreaterThanOrEqual(5);
    const sales = (await vikram.get(`/reports/sales?${period}&by=day`)).body;
    expect(totals(st).net).toBe(totals(sales).net);

    const purchases = await vikram.get(`/reports/purchases?${period}`);
    expect(purchases.status).toBe(200);
    expect(purchases.body.sections.map((s: any) => s.key)).toEqual(["suppliers", "receipts"]);
  });
});

describe("who sees what", () => {
  it("keeps a store manager to their store", async () => {
    const own = (await lakshmi.get(`/reports/sales?${period}&by=store`)).body;
    expect(own.stores.map((s: any) => s.code)).toEqual(["KRM"]);
    expect(own.sections[0].rows).toHaveLength(1);
    const narrowed = (await vikram.get(`/reports/sales?${period}&by=store&storeId=${krm}`)).body;
    expect(totals(own).net).toBe(totals(narrowed).net);
    expect((await lakshmi.get(`/reports/sales?${period}&storeId=${ind}`)).status).toBe(403);
    expect((await lakshmi.get(`/reports/gst?${period}&storeId=${ind}`)).status).toBe(403);
  });

  it("gives an inventory manager stock reports but not sales", async () => {
    expect((await farhan.get(`/reports/sales?${period}`)).status).toBe(403);
    expect((await farhan.get(`/reports/gst?${period}`)).status).toBe(403);
    const stock = await farhan.get("/reports/stock-value");
    expect(stock.status).toBe(200);
    expect(stock.body.stores.map((s: any) => s.code)).toEqual(["KRM"]);
    const dash = (await farhan.get("/reports/dashboard")).body;
    expect(dash.sales).toBeUndefined();
    expect(dash.stock).toBeDefined();
  });

  it("gives a cashier a dashboard without sales, and no reports", async () => {
    expect((await ravi.get(`/reports/sales?${period}`)).status).toBe(403);
    const dash = await ravi.get("/reports/dashboard");
    expect(dash.status).toBe(200);
    expect(dash.body.sales).toBeUndefined();
    expect(dash.body.stock).toBeDefined();
  });

  it("shows another business nothing of FreshMart's", async () => {
    const anna = (await karthik.get(`/reports/sales?${period}&by=store`)).body;
    expect(anna.stores.every((s: any) => s.code !== "KRM")).toBe(true);
    expect((await karthik.get(`/reports/sales?${period}&storeId=${krm}`)).status).toBe(404);
    expect((await ananya.get(`/reports/sales?${period}`)).status).toBe(403);
  });

  it("builds the retailer dashboard", async () => {
    const d = (await vikram.get("/reports/dashboard")).body;
    expect(d.today).toBe(today);
    expect(d.sales.series).toHaveLength(14);
    expect(d.sales.series.reduce((s: number, x: any) => s + x.bills, 0)).toBeGreaterThan(0);
    expect(d.sales.stores.length).toBeGreaterThanOrEqual(5);
    expect(d.stock.wastageMonth + d.stock.wastageLastMonth).toBeGreaterThan(0);
    expect(Array.isArray(d.stock.expiring)).toBe(true);
  });
});

describe("platform", () => {
  it("builds the Super Admin dashboard and usage", async () => {
    const d = (await ananya.get("/admin/dashboard")).body;
    expect(d.kpis.activeRetailers).toBeGreaterThan(0);
    expect(d.kpis.bills30d).toBeGreaterThan(2000);
    expect(d.series).toHaveLength(30);
    expect(Array.isArray(d.integrations)).toBe(true);
    expect(d.audit.length).toBeGreaterThan(0);
    expect((await vikram.get("/admin/dashboard")).status).toBe(403);

    const u = (await ananya.get(`/admin/reports/usage?${period}`)).body;
    const fresh = u.sections[0].rows.find((r: any) => r.name.startsWith("FreshMart"));
    const sales = (await vikram.get(`/reports/sales?${period}`)).body;
    expect(fresh.bills).toBe(totals(sales).bills);
    expect(u.sections[0].rows[0].name).toBe(fresh.name); // most billed first
    expect((await ananya.get(`/admin/reports/usage?${period}&format=csv`)).text).toContain("Retailer,City");
  });
});

describe("audit search", () => {
  it("filters, pages and keeps businesses apart", async () => {
    for (const name of ["FreshMart Koramangala", "FreshMart KRM", "FreshMart Koramangala 5th Block"]) {
      expect((await vikram.patch(`/stores/${krm}`, { name })).status).toBe(200);
    }
    const mine = (await vikram.get("/audit?action=store.")).body;
    expect(mine.items.length).toBeGreaterThan(0);
    expect(mine.items.every((a: any) => a.action.startsWith("store.") && a.tenantId === freshId)).toBe(true);
    expect(mine.items[0].actor).toMatchObject({ kind: "staff", name: "Vikram Shetty" });
    expect(mine.actions.length).toBeGreaterThan(0);

    const page1 = (await vikram.get("/audit?limit=2")).body;
    expect(page1.items).toHaveLength(2);
    const page2 = (await vikram.get(`/audit?limit=2&cursor=${page1.nextCursor}`)).body;
    expect(page1.nextCursor).toBe(page1.items[1].id);
    expect(page2.items[0].id).toBeLessThan(page1.items[1].id);

    // A retailer can't widen its search to another business.
    const sneaky = (await vikram.get(`/audit?tenantId=${annaId}`)).body;
    expect(sneaky.items.every((a: any) => a.tenantId === freshId)).toBe(true);
    const anna = (await karthik.get("/audit?limit=200")).body;
    expect(anna.items.every((a: any) => a.tenantId === annaId)).toBe(true);

    const all = (await ananya.get(`/admin/audit?tenantId=${freshId}&action=store.update`)).body;
    expect(all.items[0]).toMatchObject({ action: "store.update", tenantId: freshId });
    const csv = await vikram.get("/audit?format=csv");
    expect(csv.headers["content-type"]).toMatch(/text\/csv/);
    expect(csv.text).toContain("store.update");
    expect((await ravi.get("/audit")).status).toBe(403);
  });
});

describe("message templates", () => {
  it("validates, overrides what customers get, and resets", async () => {
    const list = (await ananya.get("/admin/templates")).body;
    expect(list.templates.map((t: any) => t.key)).toContain("reminder.upcoming");
    expect(list.templates.find((t: any) => t.key === "test").locales[0]).toMatchObject({ locale: "en-IN", override: null });

    const bad = await ananya.put("/admin/templates/reminder.upcoming/en-IN", { title: "{{product}} soon", body: "Use it." });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toMatch(/\{\{product\}\}/);
    expect((await ananya.put("/admin/templates/reminder.upcoming/en-IN", { title: "Expiring soon", body: "Use it." })).status).toBe(400); // missing {{item}}
    expect((await ananya.put("/admin/templates/nope/en-IN", { title: "x", body: "y" })).status).toBe(400);
    expect((await vikram.put("/admin/templates/test/en-IN", { title: "Hi", body: "There" })).status).toBe(403);

    const ok = await ananya.put("/admin/templates/test/en-IN", { title: "  SmartExpiry test  ", body: "Reminders will look like this." });
    expect(ok.status).toBe(200);
    expect(ok.body.title).toBe("SmartExpiry test");
    const priya = await h.shopper("+919845012345");
    expect((await priya.post("/me/notifications/test")).status).toBe(200);
    const inbox = (await priya.get("/me/notifications")).body;
    expect(inbox.items.find((x: any) => x.kind === "TEST")).toMatchObject({ title: "SmartExpiry test", body: "Reminders will look like this." });

    const after = (await ananya.get("/admin/templates")).body.templates.find((t: any) => t.key === "test").locales[0];
    expect(after.override).toMatchObject({ title: "SmartExpiry test", updatedBy: "Ananya Rao" });
    const audit = (await ananya.get("/admin/audit?action=message_template.")).body;
    expect(audit.items[0]).toMatchObject({ action: "message_template.update", entityId: "test/en-IN", tenantId: null });

    expect((await ananya.del("/admin/templates/test/en-IN")).status).toBe(204);
    expect((await ananya.del("/admin/templates/test/en-IN")).status).toBe(204); // already built-in
    expect((await ananya.get("/admin/templates")).body.templates.find((t: any) => t.key === "test").locales[0].override).toBeNull();
    expect(MESSAGE_TEMPLATES.test.defaults["en-IN"].title).toBe("Notifications are working");
  });
});
