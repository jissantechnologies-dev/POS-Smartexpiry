import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, LOGINS, type Harness, type Session } from "./harness.js";
import { webhookUrlProblem } from "../src/integrations/webhooks.js";

/**
 * Phase 7: an external POS (here, the test) sends signed bills to Annapoorna, whose plan is
 * integration-only. Webhooks go to a small HTTP server in this file.
 */
let h: Harness;
let anna: Session, fresh: Session, krmCashier: Session;
let rsp: { id: string; code: string };
let key: string, secret: string, connectionId: string;

interface Hook { headers: IncomingMessage["headers"]; body: string; json: any }
const hooks: Hook[] = [];
let failNext = 0;
let hookServer: Server;
let hookUrl: string;

const sign = (s: string, ts: string, body: string) => `sha256=${createHmac("sha256", s).update(`${ts}.${body}`).digest("hex")}`;
const now = () => String(Math.floor(Date.now() / 1000));

/** A request as a POS would make it: key, timestamp and signature over the exact body. */
function pos(method: "get" | "post", path: string, body?: object, o: { key?: string; secret?: string; ts?: string; idem?: string; sig?: string } = {}) {
  const raw = body ? JSON.stringify(body) : "";
  const ts = o.ts ?? now();
  let r = h.http()[method](`/api/v1/integrations${path}`)
    .set("x-se-key", o.key ?? key).set("x-se-timestamp", ts).set("x-se-signature", o.sig ?? sign(o.secret ?? secret, ts, raw));
  if (o.idem) r = r.set("idempotency-key", o.idem);
  return body ? r.set("content-type", "application/json").send(raw) : r;
}

async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (ok(v) || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
}
const statusOf = (externalTxnId: string) => pos("get", `/transactions?externalTxnId=${encodeURIComponent(externalTxnId)}`);
const settled = (externalTxnId: string, want: string) => until(() => statusOf(externalTxnId), (r) => r.body.status === want);

const bill = (id: string, extra: object = {}) => ({
  externalTxnId: id, storeCode: "RSP", billedAt: new Date().toISOString(), customer: { mobile: "98450 12345" },
  lines: [
    { gtin: "8901262150040", name: "Amul Taaza Toned Milk 500 ml", qty: 2, unitPrice: 28, gstPct: 0, batch: "TZ2611C" },
    { itemCode: "SALT", name: "Tata Salt 1 kg", qty: 1, unitPrice: 27 },
  ],
  payments: [{ method: "UPI", amount: 83, reference: "433900112233" }],
  totals: { gross: 83 },
  ...extra,
});

beforeAll(async () => {
  hookServer = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      hooks.push({ headers: req.headers, body, json: body ? JSON.parse(body) : null });
      if (failNext > 0) { failNext--; res.writeHead(500).end("busy"); return; }
      res.writeHead(200).end("ok");
    });
  });
  await new Promise<void>((r) => hookServer.listen(0, "127.0.0.1", r));
  hookUrl = `http://127.0.0.1:${(hookServer.address() as AddressInfo).port}/smartexpiry`;

  h = await startHarness();
  [anna, fresh, krmCashier] = await Promise.all([h.login(LOGINS.annaAdmin), h.login(LOGINS.freshAdmin), h.login(LOGINS.krmCashier)]);
  rsp = (await anna.get("/stores")).body.find((s: any) => s.code === "RSP");
});
afterAll(async () => {
  await h.close();
  await new Promise((r) => hookServer.close(r));
});

describe("connections", () => {
  it("are only for plans with the integration module, and only for admins", async () => {
    const r = await fresh.post("/integrations/connections", { name: "Tally POS" });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("OFFERING_NOT_INCLUDED");
    expect((await krmCashier.get("/integrations/connections")).status).toBe(403);
  });

  it("show the API key and secret once, then only the key's prefix", async () => {
    const bad = await anna.post("/integrations/connections", { name: "Bad", ipAllowlist: ["example.com"], fieldMapping: { "a b": "x" } });
    expect(bad.status).toBe(400);
    const r = await anna.post("/integrations/connections", { name: "Test POS", defaultStoreId: rsp.id, webhookUrl: hookUrl });
    expect(r.status).toBe(201);
    expect(r.body.apiKey).toMatch(/^sk_live_[0-9A-Za-z]{32}$/);
    expect(r.body.secret).toMatch(/^whsec_/);
    ({ apiKey: key, secret } = r.body);
    connectionId = r.body.connection.id;

    const list = (await anna.get("/integrations/connections")).body;
    const mine = list.find((c: any) => c.id === connectionId);
    expect(mine).toMatchObject({ keyPrefix: key.slice(0, 12), health: "ok", needsKey: false, webhookUrl: hookUrl });
    expect(JSON.stringify(list)).not.toContain(key);
    expect(JSON.stringify(list)).not.toContain(secret);
    // The seeded GoFrugal connection has no secret until someone rotates its key.
    expect(list.find((c: any) => c.name.startsWith("GoFrugal"))).toMatchObject({ needsKey: true });
  });

  it("refuse webhook URLs that point inside our network (in production)", async () => {
    expect(await webhookUrlProblem("http://pos.example.in/hook", false)).toMatch(/https/);
    expect(await webhookUrlProblem("https://127.0.0.1/hook", false)).toMatch(/public/);
    expect(await webhookUrlProblem("https://10.2.3.4/hook", false)).toMatch(/public/);
    expect(await webhookUrlProblem("https://[::1]/hook", false)).toMatch(/public/);
    expect(await webhookUrlProblem("https://user:pw@8.8.8.8/hook", false)).toMatch(/credentials/);
  });
});

describe("signed requests", () => {
  it("need the right key, a fresh timestamp and a signature over the exact body", async () => {
    expect((await pos("get", "/health")).body).toMatchObject({ ok: true, connectionId });
    expect((await h.http().get("/api/v1/integrations/health")).status).toBe(401);
    expect((await pos("get", "/health", undefined, { key: "sk_live_nope" })).status).toBe(401);
    expect((await pos("get", "/health", undefined, { secret: "whsec_wrong" })).body.code).toBe("INTEGRATION_AUTH_FAILED");
    const old = String(Math.floor(Date.now() / 1000) - 600);
    expect((await pos("get", "/health", undefined, { ts: old })).body.code).toBe("SIGNATURE_EXPIRED");
    // A signature for one body doesn't cover another.
    const ts = now();
    const tampered = await h.http().post("/api/v1/integrations/transactions").set("x-se-key", key).set("x-se-timestamp", ts)
      .set("x-se-signature", sign(secret, ts, JSON.stringify(bill("X-1")))).set("idempotency-key", "X-1")
      .set("content-type", "application/json").send(JSON.stringify(bill("X-1", { totals: { gross: 1 } })));
    expect(tampered.status).toBe(401);
  });

  it("enforce the connection's IP allowlist", async () => {
    await anna.patch(`/integrations/connections/${connectionId}`, { ipAllowlist: ["203.0.113.0/24"] }).expect(200);
    expect((await pos("get", "/health")).body.code).toBe("IP_NOT_ALLOWED");
    await anna.patch(`/integrations/connections/${connectionId}`, { ipAllowlist: ["127.0.0.1", "::1"] }).expect(200);
    expect((await pos("get", "/health")).status).toBe(200);
    await anna.patch(`/integrations/connections/${connectionId}`, { ipAllowlist: [] }).expect(200);
  });

  it("need an Idempotency-Key on every bill", async () => {
    const r = await pos("post", "/transactions", bill("NO-KEY-1"));
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
  });
});

describe("importing bills", () => {
  let saleId: string;

  it("accepts a bill with 202, then records the sale, takes stock and sends a signed webhook", async () => {
    const before = (await anna.get("/catalogue")).body.find((c: any) => c.sku === "MILK").stock;
    const r = await pos("post", "/transactions", bill("RSP/T/0001"), { idem: "RSP-T-0001" });
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({ externalTxnId: "RSP/T/0001", status: "RECEIVED" });

    const done = await settled("RSP/T/0001", "COMPLETED");
    expect(done.body.status).toBe("COMPLETED");
    saleId = done.body.saleId;
    expect(done.body.result).toMatchObject({ invoiceNo: "RSP/T/0001", totalPaise: 8300, issues: [] });

    const sale = (await anna.get(`/sales/${saleId}`)).body;
    expect(sale).toMatchObject({ source: "IMPORT", invoiceNo: "RSP/T/0001", terminal: null, cashier: null });
    expect(sale.lines.map((l: any) => [l.name.split(" ")[0], l.qty])).toEqual([["Amul", 2], ["Tata", 1]]);
    expect(sale.lines[0].batches[0].batchNo).toBe("TZ2611C");
    expect(sale.payments[0]).toMatchObject({ method: "UPI", amountPaise: 8300 });
    expect((await anna.get("/catalogue")).body.find((c: any) => c.sku === "MILK").stock).toBe(before - 2);

    const hook = await until(async () => hooks.find((x) => x.json?.event === "import.completed" && x.json.data.externalTxnId === "RSP/T/0001"), Boolean);
    expect(hook).toBeTruthy();
    expect(hook!.headers["x-se-signature"]).toBe(sign(secret, String(hook!.headers["x-se-timestamp"]), hook!.body));
    expect(hook!.json.data).toMatchObject({ saleId, invoiceNo: "RSP/T/0001" });
  });

  it("answers a repeat with the original result, and never makes a second sale", async () => {
    const body = bill("RSP/T/0001");
    const raw = JSON.stringify(body);
    const ts = now();
    const send = (idem: string, payload = raw) => h.http().post("/api/v1/integrations/transactions").set("x-se-key", key).set("x-se-timestamp", ts)
      .set("x-se-signature", sign(secret, ts, payload)).set("idempotency-key", idem).set("content-type", "application/json").send(payload);
    // billedAt differs between calls of bill(), so pin one body and send it twice.
    const first = await send("PIN-1", JSON.stringify({ ...body, externalTxnId: "RSP/T/0002" }));
    expect(first.status).toBe(202);
    const repeat = await send("PIN-1", JSON.stringify({ ...body, externalTxnId: "RSP/T/0002" }));
    expect(repeat.status).toBe(200);
    expect(repeat.body).toMatchObject({ importId: first.body.importId, duplicate: true });
    // Same bill id under another key is still the same bill.
    const otherKey = await send("PIN-2", JSON.stringify({ ...body, externalTxnId: "RSP/T/0002" }));
    expect(otherKey.status).toBe(200);
    expect(otherKey.body.importId).toBe(first.body.importId);
    // A different bill under a used key is refused.
    const conflict = await send("PIN-1", JSON.stringify({ ...body, externalTxnId: "RSP/T/0003" }));
    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe("IDEMPOTENCY_CONFLICT");

    await settled("RSP/T/0002", "COMPLETED");
    const sales = (await anna.get("/sales?q=RSP/T/0002")).body;
    expect(sales).toHaveLength(1);
  });

  it("holds bills with unknown items until they're mapped, then imports them", async () => {
    const r = await pos("post", "/transactions", bill("RSP/T/0010", {
      lines: [{ itemCode: "AAVIN-500", name: "Aavin Toned Milk 500 ml", qty: 3, unitPrice: 24, gstPct: 0 }],
      payments: undefined, totals: { gross: 72 },
    }), { idem: "T-0010" });
    expect(r.status).toBe(202);
    const held = await settled("RSP/T/0010", "NEEDS_MAPPING");
    expect(held.body.error).toMatch(/Aavin Toned Milk/);

    const pending = (await anna.get("/integrations/mappings?status=PENDING")).body;
    const m = pending.find((x: any) => x.externalKey === "code:AAVIN-500");
    expect(m).toMatchObject({ sampleName: "Aavin Toned Milk 500 ml", billsWaiting: 1, connection: { id: connectionId } });
    expect((await anna.get("/integrations/connections")).body.find((c: any) => c.id === connectionId).health).toBe("attention");

    const milk = (await anna.get("/catalogue")).body.find((c: any) => c.sku === "MILK");
    const res = await anna.post(`/integrations/mappings/${m.id}`, { tenantProductId: milk.id });
    expect(res.body).toMatchObject({ retried: 1 });
    const done = await settled("RSP/T/0010", "COMPLETED");
    expect(done.body.result.totalPaise).toBe(7200);

    // The next bill with that item goes straight through.
    await pos("post", "/transactions", bill("RSP/T/0011", { lines: [{ itemCode: "AAVIN-500", qty: 1, unitPrice: 24 }], payments: undefined, totals: { gross: 24 } }), { idem: "T-0011" });
    expect((await settled("RSP/T/0011", "COMPLETED")).body.status).toBe("COMPLETED");
  });

  it("lets a POS keep its own field names through the connection's mapping", async () => {
    await anna.patch(`/integrations/connections/${connectionId}`, { fieldMapping: { externalTxnId: "billNo", lines: "items", "lines.qty": "quantity", "lines.unitPrice": "rate" } }).expect(200);
    const r = await pos("post", "/transactions", {
      billNo: "RSP/T/0020", storeCode: "RSP", billedAt: new Date().toISOString(),
      items: [{ itemCode: "GF-NONE", gtin: "8901058000290", quantity: 2, rate: 56 }], totals: { gross: 112 },
    }, { idem: "T-0020" });
    expect(r.status).toBe(202);
    expect((await settled("RSP/T/0020", "COMPLETED")).body.result.totalPaise).toBe(11200);
    await anna.patch(`/integrations/connections/${connectionId}`, { fieldMapping: {} }).expect(200);
  });

  it("records problems as issues instead of losing the bill", async () => {
    // The POS charged ₹5 more than its items add up to, and sold more salt than is on record.
    await pos("post", "/transactions", bill("RSP/T/0030", {
      lines: [{ itemCode: "SALT", qty: 500, unitPrice: 27 }], payments: undefined, totals: { gross: 13505 },
    }), { idem: "T-0030" });
    const done = await settled("RSP/T/0030", "COMPLETED");
    expect(done.body.result.issues.map((i: any) => i.code).sort()).toEqual(["STOCK_SHORT", "TOTAL_MISMATCH"]);
    const issues = (await anna.get("/pos/sync-issues")).body.filter((i: any) => i.sale.invoiceNo === "RSP/T/0030");
    expect(issues).toHaveLength(2);
  });

  it("refuses bills for another business's store", async () => {
    const r = await pos("post", "/transactions", bill("KRM/T/0001", { storeCode: "KRM" }), { idem: "KRM-T-0001" });
    expect(r.status).toBe(400);
    expect(r.body.errors[0].field).toBe("storeCode");
  });

  it("can't return an imported bill at our till", async () => {
    const r = await anna.post("/pos/returns", { saleId, reason: "Damaged pack", refundMethod: "UPI", refundReference: "REF-1", lines: [{ saleLineId: (await anna.get(`/sales/${saleId}`)).body.lines[0].id, qty: 1, restock: true }] });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("IMPORTED_SALE");
  });
});

describe("failures, the dead-letter list and replay", () => {
  it("sends a bill that can't be right to the dead-letter list and tells the POS", async () => {
    await pos("post", "/transactions", bill("RSP/T/0040", { lines: [{ itemCode: "MAGGI", qty: 1.5, unitPrice: 56 }], payments: undefined, totals: undefined }), { idem: "T-0040" });
    const dead = await settled("RSP/T/0040", "DEAD");
    expect(dead.body.error).toMatch(/whole pieces/);
    const hook = await until(async () => hooks.find((x) => x.json?.event === "import.failed" && x.json.data.externalTxnId === "RSP/T/0040"), Boolean);
    expect(hook!.json.data).toMatchObject({ code: "VALIDATION_FAILED", attempts: 1 });

    const list = (await anna.get(`/integrations/imports?status=DEAD&connectionId=${connectionId}`)).body;
    expect(list.map((x: any) => x.externalTxnId)).toContain("RSP/T/0040");
    const detail = (await anna.get(`/integrations/imports/${dead.body.importId}`)).body;
    expect(detail.deliveries.map((d: any) => d.event)).toContain("import.failed");
    expect((await anna.get("/integrations/connections")).body.find((c: any) => c.id === connectionId).health).toBe("failing");

    // Replay runs it again (here it fails again: the bill itself is wrong, so the POS hears twice).
    const failedHooks = () => hooks.filter((x) => x.json?.event === "import.failed" && x.json.data.externalTxnId === "RSP/T/0040").length;
    const replay = await anna.post("/integrations/imports/replay", { ids: [dead.body.importId] });
    expect(replay.body).toEqual({ queued: 1 });
    expect(await until(async () => failedHooks(), (n) => n === 2)).toBe(2);
    expect((await statusOf("RSP/T/0040")).body.status).toBe("DEAD");
  });

  it("retries a webhook the POS couldn't take, then delivers it", async () => {
    failNext = 2;
    const ping = await anna.post(`/integrations/connections/${connectionId}/ping`);
    expect(ping.status).toBe(200);
    const d = await until(
      async () => (await anna.get(`/integrations/deliveries?connectionId=${connectionId}`)).body.find((x: any) => x.id === ping.body.deliveryId),
      (x: any) => x?.status === "DELIVERED",
    );
    expect(d).toMatchObject({ status: "DELIVERED", attempts: 3, lastStatusCode: 200, event: "ping" });
  });

  it("finds and processes bills the queue never saw (the seeded GoFrugal bills)", async () => {
    const gofrugal = () => anna.get("/integrations/imports").then((r) => r.body.filter((x: any) => x.connection.name.startsWith("GoFrugal")));
    expect((await gofrugal()).every((x: any) => x.status === "RECEIVED")).toBe(true);
    const { IntegrationQueue } = await import("../src/integrations/queue.js");
    expect(await h.app.get(IntegrationQueue).sweep(0)).toBeGreaterThanOrEqual(6);
    const rows = await until(gofrugal, (r: any[]) => r.every((x) => !["RECEIVED", "RETRYING"].includes(x.status)));
    const by = (s: string) => rows.filter((x: any) => x.status === s).length;
    expect([by("COMPLETED"), by("NEEDS_MAPPING"), by("DEAD")]).toEqual([4, 1, 1]);
    // The B2B bill kept its buyer, so it prints as a B2B tax invoice.
    const b2b = rows.find((x: any) => x.externalTxnId.endsWith("002208"));
    expect((await anna.get(`/sales/${b2b.saleId}`)).body.kind).toBe("B2B");
  });
});

describe("other connection changes", () => {
  it("tells connected POS systems when an expiry date is corrected", async () => {
    const milk = (await anna.get("/catalogue")).body.find((c: any) => c.sku === "MILK");
    const batch = (await anna.get(`/catalogue/${milk.id}`)).body.batches[0];
    await anna.patch(`/batches/${batch.id}/expiry`, { expiryDate: "2027-01-15", reason: "Printed date misread" }).expect(200);
    const hook = await until(async () => hooks.find((x) => x.json?.event === "batch.expiry_corrected"), Boolean);
    expect(hook!.json.data).toMatchObject({ batchId: batch.id, to: "2027-01-15" });
  });

  it("stops the old key the moment it's rotated", async () => {
    const r = await anna.post(`/integrations/connections/${connectionId}/rotate`);
    expect(r.status).toBe(200);
    expect((await pos("get", "/health")).status).toBe(401);
    expect((await pos("get", "/health", undefined, { key: r.body.apiKey, secret: r.body.secret })).status).toBe(200);
    ({ apiKey: key, secret } = r.body);
  });

  it("switching a connection off stops it at once", async () => {
    await anna.patch(`/integrations/connections/${connectionId}`, { isActive: false }).expect(200);
    expect((await pos("get", "/health")).status).toBe(401);
    await anna.patch(`/integrations/connections/${connectionId}`, { isActive: true }).expect(200);
  });

  it("keeps each business's integrations to itself", async () => {
    expect((await fresh.get("/integrations/connections")).body).toEqual([]);
    expect((await fresh.get("/integrations/imports")).body).toEqual([]);
    expect((await fresh.get("/integrations/mappings")).body).toEqual([]);
    expect((await fresh.get(`/integrations/imports/${(await anna.get("/integrations/imports")).body[0].id}`)).status).toBe(404);
    expect((await fresh.patch(`/integrations/connections/${connectionId}`, { name: "Mine now" })).status).toBe(404);
  });
});
