// k6 load test (Phase 11): the design's Tier 2 target, 50 billing terminals at once.
//   reads  p95 < 300 ms      writes p95 < 600 ms      errors < 1%
//
// Each virtual user is one till in a FreshMart store, billing a customer every PACE seconds (default 2: far busier than
// a real counter, so this is a stress test of the target). Per bill: the till syncs the sale
// (write) and refreshes its recent bills (read); every tenth customer it also re-downloads the
// store catalogue (the heaviest read); a manager's dashboard poll rides along.
//
// Runs against a stack seeded with the demo data (.github/workflows/load-test.yml does it all; docs/load-test.md):
//   k6 run -e BASE_URL=https://localhost:8443 -e TILLS=50 -e DURATION=4m infra/loadtest/tills.js
import http from "k6/http";
import { check, fail, sleep } from "k6";
import { Trend } from "k6/metrics";

const BASE = (__ENV.BASE_URL || "https://localhost:8443") + "/api/v1";
const TILLS = Number(__ENV.TILLS || 50);
// Mean seconds between customers at one till. 2 (default) is a stress test; a busy real counter is ~60.
const PACE = Number(__ENV.PACE || 2);
const PASSWORD = "SmartExpiry@2026";
const RUN = Date.now().toString(36).slice(-4);

const billMs = new Trend("bill_sync_ms", true);

export const options = {
  insecureSkipTLSVerify: true,
  // Inside the compose network: send "localhost" to Caddy, so TLS and routing match production.
  ...(__ENV.TARGET_IP ? { hosts: { localhost: __ENV.TARGET_IP } } : {}),
  setupTimeout: "5m",
  scenarios: {
    tills: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        { duration: __ENV.RAMP || "45s", target: TILLS },
        { duration: __ENV.DURATION || "4m", target: TILLS },
        { duration: "15s", target: 0 },
      ],
      gracefulRampDown: "10s",
    },
  },
  thresholds: {
    "http_req_duration{kind:read}": ["p(95)<300"],
    "http_req_duration{kind:write}": ["p(95)<600"],
    "http_req_failed{kind:read}": ["rate<0.01"],
    "http_req_failed{kind:write}": ["rate<0.01"],
    checks: ["rate>0.99"],
  },
  summaryTrendStats: ["count", "avg", "med", "p(90)", "p(95)", "p(99)", "max"],
};

const json = (token) => ({ headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) } });
const tagged = (token, kind, name) => ({ ...json(token), tags: { kind, name } });

function login(user) {
  const r = http.post(`${BASE}/auth/login`, JSON.stringify({ login: user, password: PASSWORD }), { ...json(), tags: { kind: "setup" } });
  if (r.status !== 200) fail(`login ${user}: ${r.status} ${r.body}`);
  return r.json("accessToken");
}
function must(r, what) {
  if (r.status >= 300) fail(`${what}: ${r.status} ${r.body}`);
  return r.json();
}

export function setup() {
  // Super Admin lifts FreshMart's terminal limit for the test tills.
  const sa = login("ananya@smartexpiry.in");
  const tenants = must(http.get(`${BASE}/admin/tenants?q=FreshMart&limit=5`, { ...json(sa), tags: { kind: "setup" } }), "tenants");
  const fresh = tenants.items.find((t) => t.legalName.startsWith("FreshMart"));
  must(http.patch(`${BASE}/admin/tenants/${fresh.id}/subscription`, JSON.stringify({ terminalLimit: 500 }), { ...json(sa), tags: { kind: "setup" } }), "subscription");

  // The owner sets up one till per virtual user, spread over the stores, each with an open shift.
  const owner = login("vikram@freshmartstores.in");
  const stores = must(http.get(`${BASE}/stores`, { ...json(owner), tags: { kind: "setup" } }), "stores").filter((s) => s.isActive);
  const catalogue = {};
  for (const s of stores) {
    const snap = must(http.get(`${BASE}/pos/snapshot?storeId=${s.id}`, { ...json(owner), tags: { kind: "setup" } }), "snapshot");
    // Items with stock first. Selling past zero still works (the bill is kept and a "stock short" issue
    // is raised for a manager), so a store that sold out in an earlier run can still be used.
    const inStock = (p) => (p.batches || []).some((b) => Number(b.qty) > 0);
    const items = (snap.products || snap.items || snap).filter((p) => p.uom === "PCS" && p.sellPaise > 0)
      .sort((a, b) => Number(inStock(b)) - Number(inStock(a)));
    catalogue[s.id] = items.slice(0, 40).map((p) => ({ id: p.listingId, price: p.sellPaise, gst: p.gstPct }));
  }
  const billable = stores.filter((s) => catalogue[s.id].length);
  if (!billable.length) fail("no store has stock to bill");
  // A store has 35 terminal codes, so reuse the "Load" tills of earlier runs before adding new ones.
  const spare = {};
  for (const t of must(http.get(`${BASE}/pos/terminals`, { ...json(owner), tags: { kind: "setup" } }), "terminals")) {
    if (t.isActive && t.name.startsWith("Load ")) (spare[t.store.id] = spare[t.store.id] || []).push(t);
  }
  const full = new Set();
  const tillAt = (i) => {
    // Round-robin over the stores; a store whose terminal codes are used up passes to the next one.
    for (let k = 0; k < billable.length; k++) {
      const store = billable[(i + k) % billable.length];
      const reuse = (spare[store.id] || []).shift();
      if (reuse) return { store, t: reuse };
      if (full.has(store.id)) continue;
      const r = http.post(`${BASE}/pos/terminals`, JSON.stringify({ storeId: store.id, name: `Load ${RUN} ${i + 1}` }), { ...json(owner), tags: { kind: "setup" } });
      if (r.status === 409 && r.json("code") === "TERMINAL_CODES_USED") { full.add(store.id); continue; }
      return { store, t: must(r, "terminal").terminal };
    }
    fail(`every store's terminal codes are used; ${i} tills set up`);
  };
  const tills = [];
  for (let i = 0; i < TILLS; i++) {
    const { store, t } = tillAt(i);
    const session = must(http.get(`${BASE}/pos/terminals/${t.id}/session`, { ...json(owner), tags: { kind: "setup" } }), "session");
    const shiftId = session.shift ? session.shift.id
      : must(http.post(`${BASE}/pos/shifts`, JSON.stringify({ terminalId: t.id, openingFloatPaise: 0 }), { ...json(owner), tags: { kind: "setup" } }), "shift").id;
    // Reserve invoice numbers as the POS does on start-up (a new till holds none). A till's blocks are
    // consecutive, so it bills on from its last synced number to the end of its last block.
    const { blocks, lastSyncedNo } = must(http.post(`${BASE}/pos/terminals/${t.id}/blocks`, null, { ...json(owner), tags: { kind: "setup" } }), "blocks");
    tills.push({ terminalId: t.id, shiftId, storeId: store.id, prefix: `${store.code}-${t.code}-`, next: Math.max(lastSyncedNo + 1, blocks[0].startNo), end: blocks[blocks.length - 1].endNo });
  }
  if (tills.length < TILLS) fail(`only ${tills.length} tills could be set up`);
  return { token: owner, tills, catalogue };
}

function uuid() {
  const h = "0123456789abcdef";
  let s = "";
  for (let i = 0; i < 32; i++) s += h[(Math.random() * 16) | 0];
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-4${s.slice(13, 16)}-${"89ab"[(Math.random() * 4) | 0]}${s.slice(17, 20)}-${s.slice(20, 32)}`;
}

export default function (data) {
  const till = data.tills[(__VU - 1) % data.tills.length];
  const items = data.catalogue[till.storeId];
  // Each VU owns its till, so invoice numbers just count up from the till's first block.
  const n = till.next + __ITER;
  if (n > till.end) { sleep(1); return; }

  const lines = [];
  const count = 1 + Math.floor(Math.random() * 4);
  for (let i = 0; i < count; i++) {
    const p = items[Math.floor(Math.random() * items.length)];
    lines.push({ tenantProductId: p.id, qty: 1, unitPaise: p.price, gstPct: p.gst });
  }
  const total = lines.reduce((s, l) => s + l.unitPaise * l.qty, 0);
  const sale = {
    id: uuid(), terminalId: till.terminalId, shiftId: till.shiftId,
    invoiceNo: `${till.prefix}${String(n).padStart(6, "0")}`, billedAt: new Date().toISOString(),
    lines, payments: [{ method: "CASH", amountPaise: total, tenderedPaise: Math.ceil(total / 10_000) * 10_000 }], clientTotalPaise: total,
  };
  const w = http.post(`${BASE}/pos/sales`, JSON.stringify(sale), tagged(data.token, "write", "POST /pos/sales"));
  billMs.add(w.timings.duration);
  check(w, { "bill accepted": (r) => r.status === 200 || r.status === 201 });

  const recent = http.get(`${BASE}/sales?shiftId=${till.shiftId}`, tagged(data.token, "read", "GET /sales"));
  check(recent, { "recent bills": (r) => r.status === 200 });

  if (__ITER % 10 === 0) {
    const snap = http.get(`${BASE}/pos/snapshot?storeId=${till.storeId}`, tagged(data.token, "read", "GET /pos/snapshot"));
    check(snap, { "catalogue": (r) => r.status === 200 });
  }
  if (__VU % 10 === 0 && __ITER % 5 === 0) {
    const dash = http.get(`${BASE}/reports/dashboard?storeId=${till.storeId}`, tagged(data.token, "read", "GET /reports/dashboard"));
    check(dash, { "dashboard": (r) => r.status === 200 });
  }
  sleep(PACE * (0.5 + Math.random()));
}

export function handleSummary(data) {
  const m = (name) => data.metrics[name];
  const p = (name, q) => (m(name) ? m(name).values[q] : null);
  const fmt = (v) => (v === null || v === undefined ? "–" : `${v.toFixed(0)} ms`);
  const failed = (k) => (m(`http_req_failed{kind:${k}}`) ? (m(`http_req_failed{kind:${k}}`).values.rate * 100).toFixed(2) + "%" : "–");
  const ok = (name) => Object.values(m(name)?.thresholds || {}).every((t) => t.ok);
  const lines = [
    `# Load test: ${TILLS} tills, a customer every ~${PACE} s per till`,
    "",
    `- Bills synced: ${m("bill_sync_ms") ? m("bill_sync_ms").values.count ?? "" : ""} · requests: ${m("http_reqs").values.count} (${m("http_reqs").values.rate.toFixed(1)}/s)`,
    "",
    "| | p50 | p95 | p99 | max | errors | target | result |",
    "|---|---:|---:|---:|---:|---:|---|---|",
    `| Reads | ${fmt(p("http_req_duration{kind:read}", "med"))} | ${fmt(p("http_req_duration{kind:read}", "p(95)"))} | ${fmt(p("http_req_duration{kind:read}", "p(99)"))} | ${fmt(p("http_req_duration{kind:read}", "max"))} | ${failed("read")} | p95 < 300 ms | ${ok("http_req_duration{kind:read}") ? "pass" : "**fail**"} |`,
    `| Writes | ${fmt(p("http_req_duration{kind:write}", "med"))} | ${fmt(p("http_req_duration{kind:write}", "p(95)"))} | ${fmt(p("http_req_duration{kind:write}", "p(99)"))} | ${fmt(p("http_req_duration{kind:write}", "max"))} | ${failed("write")} | p95 < 600 ms | ${ok("http_req_duration{kind:write}") ? "pass" : "**fail**"} |`,
    "",
  ];
  return { stdout: lines.join("\n") + "\n", [__ENV.SUMMARY || "loadtest-summary.md"]: lines.join("\n") + "\n", "loadtest-summary.json": JSON.stringify(data, null, 1) };
}
