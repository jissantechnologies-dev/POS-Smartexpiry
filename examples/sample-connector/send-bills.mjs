#!/usr/bin/env node
/**
 * Sample POS connector for SmartExpiry: signs and sends bills, then follows them until they're processed.
 * Zero dependencies (Node 20+).
 *
 *   SE_API=http://localhost:3000/api/v1/integrations SE_KEY=sk_live_… SE_SECRET=whsec_… node send-bills.mjs [bills.json] [--repeat]
 *
 * Keep the key and secret in environment variables or a secrets store, never in source control or logs.
 */
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";

const API = (process.env.SE_API ?? "http://localhost:3000/api/v1/integrations").replace(/\/$/, "");
const KEY = process.env.SE_KEY;
const SECRET = process.env.SE_SECRET;
if (!KEY || !SECRET) {
  console.error("Set SE_KEY and SE_SECRET (shown once when the connection was created or its key rotated).");
  process.exit(1);
}
const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--")) ?? new URL("./bills.json", import.meta.url);
const repeat = args.includes("--repeat"); // resend the first bill to see idempotency at work

/** sha256=<hex HMAC of "<unix seconds>.<exact body>"> */
function sign(body) {
  const ts = String(Math.floor(Date.now() / 1000));
  return { ts, sig: "sha256=" + createHmac("sha256", SECRET).update(`${ts}.${body}`).digest("hex") };
}

async function call(method, path, payload, extra = {}) {
  const body = payload === undefined ? "" : JSON.stringify(payload); // serialise once; sign and send the same string
  const { ts, sig } = sign(body);
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { "content-type": "application/json", "x-se-key": KEY, "x-se-timestamp": ts, "x-se-signature": sig, ...extra },
    body: method === "GET" ? undefined : body,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json };
}

/** Retry on network errors, 429 and 5xx with the same Idempotency-Key, so a bill is never imported twice. */
async function sendBill(bill) {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await call("POST", "/transactions", bill, { "idempotency-key": bill.externalTxnId.replace(/[^\x21-\x7e]/g, "-") });
      if (r.status < 500 && r.status !== 429) return r;
      if (attempt >= 5) return r;
    } catch (e) {
      if (attempt >= 5) throw e;
    }
    await new Promise((ok) => setTimeout(ok, 500 * 2 ** attempt));
  }
}

const health = await call("GET", "/health");
if (health.status !== 200) {
  console.error("Health check failed:", health.status, health.body);
  process.exit(1);
}
const skew = Math.round((Date.now() - Date.parse(health.body.serverTime)) / 1000);
console.log(`Connected (connection ${health.body.connectionId}; clock skew ${skew}s)`);

// Bill ids must be unique per connection, so stamp the sample ones with the run time.
const run = new Date().toISOString().replace(/\D/g, "").slice(2, 12);
const template = JSON.parse(await readFile(file, "utf8"));
const bills = template.map((b, i) => {
  const lines = b.lines;
  const gross = lines.reduce((s, l) => s + l.qty * l.unitPrice, 0);
  return {
    ...b,
    externalTxnId: `${b.externalTxnId}-${run}`,
    billedAt: new Date(Date.now() - (template.length - i) * 60_000).toISOString(),
    totals: b.totals ?? { gross: Math.round(gross * 100) / 100 },
    payments: b.payments ?? [{ method: "UPI", amount: Math.round(gross * 100) / 100 }],
  };
});
if (repeat) bills.push(bills[0]);

const sent = [];
for (const bill of bills) {
  const r = await sendBill(bill);
  const tag = r.status === 202 ? "accepted" : r.status === 200 ? "duplicate (first result returned)" : `refused ${r.status}`;
  console.log(`${bill.externalTxnId.padEnd(28)} ${tag}${r.status >= 400 ? ` · ${r.body.code}: ${r.body.detail ?? r.body.title}` : ""}`);
  if (r.status === 202) sent.push(bill.externalTxnId);
}

// Follow each bill until it's no longer queued.
const pending = new Set(sent);
for (let i = 0; i < 30 && pending.size; i++) {
  await new Promise((ok) => setTimeout(ok, 2000));
  for (const id of [...pending]) {
    const r = await call("GET", `/transactions?externalTxnId=${encodeURIComponent(id)}`);
    const s = r.body.status;
    if (["RECEIVED", "PROCESSING", "RETRYING"].includes(s)) continue;
    pending.delete(id);
    const detail = s === "COMPLETED"
      ? `invoice ${r.body.result.invoiceNo}, ₹${(r.body.result.totalPaise / 100).toFixed(2)}${r.body.result.issues.length ? ` · ${r.body.result.issues.map((x) => x.code).join(", ")}` : ""}`
      : r.body.error ?? "";
    console.log(`${id.padEnd(28)} ${s} ${detail}`);
  }
}
for (const id of pending) console.log(`${id.padEnd(28)} still queued; check the monitor`);
