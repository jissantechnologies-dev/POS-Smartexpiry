#!/usr/bin/env node
/**
 * Sample webhook receiver: verifies SmartExpiry's signature, ignores repeats, answers fast.
 * Zero dependencies (Node 20+).
 *
 *   SE_SECRET=whsec_… PORT=4801 node webhook-receiver.mjs
 *
 * Set the connection's webhook URL to http://localhost:4801/smartexpiry (local development only;
 * in production webhook URLs must be https on a public address).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

const SECRET = process.env.SE_SECRET;
if (!SECRET) {
  console.error("Set SE_SECRET to the connection's signing secret.");
  process.exit(1);
}
const PORT = Number(process.env.PORT ?? 4801);
const WINDOW_SEC = 300;
const seen = new Set(); // use your database in production

function verify(ts, body, given) {
  if (!/^\d{9,11}$/.test(ts ?? "") || Math.abs(Date.now() / 1000 - Number(ts)) > WINDOW_SEC) return false;
  const want = Buffer.from("sha256=" + createHmac("sha256", SECRET).update(`${ts}.`).update(body).digest("hex"));
  const got = Buffer.from(String(given ?? ""));
  return got.length === want.length && timingSafeEqual(got, want);
}

createServer((req, res) => {
  if (req.method !== "POST") { res.writeHead(405).end(); return; }
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const raw = Buffer.concat(chunks); // verify the raw bytes, before parsing
    if (!verify(req.headers["x-se-timestamp"], raw, req.headers["x-se-signature"])) {
      console.warn("Rejected a webhook with a bad signature or timestamp");
      res.writeHead(401).end();
      return;
    }
    const delivery = req.headers["x-se-delivery"];
    res.writeHead(204).end(); // answer within 10 seconds; do slow work afterwards
    if (seen.has(delivery)) return;
    seen.add(delivery);

    const { event, data } = JSON.parse(raw.toString("utf8"));
    switch (event) {
      case "import.completed":
        console.log(`✓ ${data.externalTxnId} imported as ${data.invoiceNo}${data.issues.length ? ` (${data.issues.map((i) => i.code).join(", ")})` : ""}`);
        break;
      case "import.failed":
        console.log(`✗ ${data.externalTxnId} failed (attempt ${data.attempts}): ${data.code} ${data.error}`);
        break;
      case "batch.expiry_corrected":
        console.log(`! Batch ${data.batchNo} expiry corrected ${data.from} → ${data.to}: ${data.reason}`);
        break;
      case "ping":
        console.log("Ping received; the webhook works.");
        break;
      default:
        console.log(`(${event})`, data);
    }
  });
}).listen(PORT, () => console.log(`Listening on http://localhost:${PORT}/smartexpiry`));
