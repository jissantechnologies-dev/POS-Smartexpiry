# SmartExpiry integration guide

This guide is for developers who connect an existing billing system (GoFrugal, Marg, Busy, a custom till) to SmartExpiry. Your POS sends each completed bill. SmartExpiry matches the items to the retailer's catalogue, takes the stock from the right batches, and keeps the batch and expiry. The retailer then gets expiry alerts and customer reminders without changing their tills.

The live, machine-readable reference is the OpenAPI page at `/docs` on the API host (on the demo and in development; a production server shows it only with `API_DOCS=on`), under the tag **integration (for POS vendors)**. A working sample connector and a webhook receiver are in [`examples/sample-connector`](../examples/sample-connector).

## 1. Get credentials

The retailer's admin creates a connection in **POS integration → Connect a POS**. They see two values once, and pass them to you:

| Value | Looks like | Used for |
|---|---|---|
| API key | `sk_live_` + 32 characters | Sent as `X-SE-Key` on every request |
| Signing secret | `whsec_` + 40 characters | Signs your requests, and verifies our webhooks |

We store only a hash of the key. If either value is lost, the admin rotates the key, and the old pair stops working at once.

The admin can also set:

- **A default store,** for bills that don't carry a `storeCode`.
- **An IP allowlist,** of single addresses or IPv4 CIDR blocks.
- **A webhook URL.**
- **A field mapping,** so you can send your own field names (see section 5).

Base URL: `https://<api-host>/api/v1/integrations`

## 2. Sign every request

Every request carries three headers:

```
X-SE-Key: sk_live_…
X-SE-Timestamp: 1796112000            (Unix time in seconds, now)
X-SE-Signature: sha256=<hex>          (HMAC-SHA256 of "<timestamp>.<raw body>" with the signing secret)
```

- Sign the exact bytes you send. Serialise the JSON once, sign that string, and send that same string.
- For a `GET` the body is empty, so you sign `"<timestamp>."`.
- The timestamp must be within **5 minutes** of our clock. Keep the POS clock synced with NTP. `GET /health` returns our server time.

Node.js:

```js
import { createHmac } from "node:crypto";
const body = JSON.stringify(bill);
const ts = String(Math.floor(Date.now() / 1000));
const sig = "sha256=" + createHmac("sha256", SECRET).update(`${ts}.${body}`).digest("hex");
```

C# / .NET POS clients:

```csharp
var ts = DateTimeOffset.UtcNow.ToUnixTimeSeconds().ToString();
using var h = new HMACSHA256(Encoding.UTF8.GetBytes(secret));
var sig = "sha256=" + Convert.ToHexString(h.ComputeHash(Encoding.UTF8.GetBytes($"{ts}.{body}"))).ToLowerInvariant();
```

Python:

```python
ts = str(int(time.time()))
sig = "sha256=" + hmac.new(secret.encode(), f"{ts}.{body}".encode(), hashlib.sha256).hexdigest()
```

## 3. Send a bill

```
POST /api/v1/integrations/transactions
Content-Type: application/json
Idempotency-Key: RSP-26-27-000482
```

```json
{
  "externalTxnId": "RSP/26-27/000482",
  "storeCode": "RSP",
  "invoiceNo": "RSP/26-27/000482",
  "billedAt": "2026-12-01T18:42:10+05:30",
  "customer": { "mobile": "+919845012345" },
  "lines": [
    { "gtin": "8901262150040", "name": "Amul Taaza 500 ml", "qty": 2, "unitPrice": 28, "batch": "TZ2611B", "expiry": "2026-12-04" },
    { "itemCode": "GF-VEG-01", "name": "Tomato (loose)", "qty": 1.25, "unitPrice": 35 }
  ],
  "payments": [{ "method": "UPI", "amount": 99.75, "reference": "412233445566" }],
  "totals": { "gross": 99.75 }
}
```

### Bill fields

| Field | Required | Notes |
|---|---|---|
| `externalTxnId` | yes | Your bill id. Up to 64 characters, unique per connection. |
| `billedAt` | yes | ISO 8601 with an offset. |
| `lines` | yes | 1 to 300 lines. |
| `storeCode` | if no default store | The retailer's store code (up to 6 characters). |
| `invoiceNo` | no | As printed on the bill. Up to 40 characters; defaults to `externalTxnId`. |
| `customer.mobile` | no | Used for reminders once customer consent is in place. |
| `buyer` `{ gstin, name }` | no | B2B bills. GST is split by the buyer's state. |
| `billDiscount` | no | Rupees off the whole bill. |
| `payments[]` | no | `{ method, amount, reference? }`. `method` is one of `CASH`, `UPI`, `CARD`. |
| `totals` `{ gross, net?, tax? }` | no, but recommended | The amount you charged, used to check our maths. |

### Line fields

| Field | Required | Notes |
|---|---|---|
| `gtin`, `itemCode`, `gs1` | at least one | See section 6, matching. |
| `name` | no | Shown in the mapping queue. |
| `qty` | yes | Up to 3 decimals (loose items). |
| `unitPrice` | yes | Rupees per unit, **including GST**. |
| `gstPct` | no | Defaults to the GST rate for the item's HSN. |
| `discount` | no | Rupees off this line. |
| `batch`, `expiry` | no | `expiry` is `YYYY-MM-DD`. Send them if the POS knows them: stock is then taken from that batch first. |

All amounts are rupees with at most 2 decimals. We store paise.

### Responses

| Status | Meaning |
|---|---|
| **202 Accepted** | Bill stored and queued. It is usually processed within seconds. |
| **200 OK** with `"duplicate": true` | Same bill again (same Idempotency-Key or externalTxnId, same body). You get the first result. |
| 400 | The body is invalid. `errors[]` lists the bad fields. |
| 401 `INTEGRATION_AUTH_FAILED` / `SIGNATURE_EXPIRED` | Wrong key or signature, or the clock is off. |
| 403 `IP_NOT_ALLOWED` / `TENANT_INACTIVE` / `OFFERING_NOT_INCLUDED` | Not allowed from here, or the account can't use integrations. |
| 409 `IDEMPOTENCY_CONFLICT` | A *different* body was already sent with this key or bill id. |
| 429 | More than 600 requests a minute on this connection. Back off and retry. |

The 202 body:

```json
{ "importId": "6f1c…", "externalTxnId": "RSP/26-27/000482", "status": "RECEIVED", "saleId": null, "result": null, "error": null, "receivedAt": "…", "processedAt": null }
```

Errors follow RFC 9457 (`application/problem+json`), with a stable `code`.

## 4. Idempotency and retries on your side

- Always send an `Idempotency-Key`: 1 to 128 visible ASCII characters, such as your bill id.
- On a timeout or a 5xx, **resend the same body with the same key**. A bill is never imported twice.
- A new bill needs a new key and a new `externalTxnId`.
- Don't edit a bill and resend it under the same id. You get a 409. Corrections and returns stay in your POS for now.

Check where a bill is:

```
GET /api/v1/integrations/transactions?externalTxnId=RSP/26-27/000482
GET /api/v1/integrations/transactions?importId=6f1c…
```

## 5. Field mapping

If your POS can't rename its fields, the admin maps **our field name to yours** on the connection:

```json
{ "externalTxnId": "billNo", "lines": "items", "lines.itemCode": "code", "lines.qty": "quantity" }
```

- Top-level keys map bill fields; `lines.<field>` keys map line fields.
- Fields that aren't mapped keep our names.
- Validation runs after mapping, so error messages use our names.
- **Sign the body you actually send,** with your own field names.

## 6. How items are matched

For each line, in order:

1. **GTIN:** `gtin`, or the GTIN inside `gs1`, against the product barcode.
2. **Your item code:** `itemCode` against the retailer's SKU, PLU, or the item codes saved on the product (aliases).
3. **Manual mapping:** a mapping the retailer made earlier in **Item mapping**.

If any line is still unknown, the bill waits as **NEEDS_MAPPING** and the unknown item appears in the retailer's mapping queue, keyed by your item code (or GTIN, or name). Once the retailer maps it, or marks it ignored for things like carry bags and services, every waiting bill is processed again automatically, and later bills match straight away. `GET /products?code=…` tells you whether an item is already known.

## 7. What happens to a bill

| Status | Meaning |
|---|---|
| `RECEIVED` | Stored, queued. |
| `PROCESSING` | Being imported now. |
| `NEEDS_MAPPING` | Waiting for the retailer to map an item. |
| `RETRYING` | A temporary failure. Retried after 30 s, 1, 2, 4 and 8 minutes. |
| `COMPLETED` | Imported as a sale. `saleId` and `result` are set. |
| `DEAD` | Failed for good: invalid data, 6 failed attempts, or a closed store. The retailer can fix the cause and retry it from the monitor. |

Importing never refuses a bill for business reasons. Your till has already billed the customer, so anything unusual is recorded as an issue on the sale for the retailer to review, and the import still completes:

- **Stock short:** sold more than we have on record.
- **Total mismatch:** your `totals.gross` is more than ₹1 away from our calculation. Differences up to ₹1 go to round-off.
- **Payment mismatch:** the payments don't add up to the total.
- **GST rate changed:** the line's `gstPct` differs from the table rate.
- **Expired item sold.**

`result` has `{ saleId, invoiceNo, totalPaise, issues[], warnings[] }`.

## 8. Webhooks (SmartExpiry to your POS)

If the connection has a webhook URL, we `POST` these events:

| Event | When | `data` |
|---|---|---|
| `import.completed` | A bill was imported | `importId, externalTxnId, saleId, invoiceNo, totalPaise, issues, warnings` |
| `import.failed` | A bill failed (`RETRYING` or `DEAD`) | `importId, externalTxnId, code, error, attempts` |
| `batch.expiry_corrected` | Someone corrected a batch's expiry | `batchId, batchNo, tenantProductId, from, to, reason` |
| `ping` | The admin pressed **Test webhook** | `{}` |

The body:

```json
{ "id": "<delivery id>", "event": "import.completed", "createdAt": "2026-12-01T13:12:11.402Z", "data": { … } }
```

The headers are `X-SE-Event`, `X-SE-Delivery`, `X-SE-Timestamp` and `X-SE-Signature`. They are signed exactly like your requests, with the same secret.

**Verify every webhook:**

- Recompute the HMAC over `<timestamp>.<raw body>` and compare in constant time.
- Reject timestamps more than 5 minutes old.
- Use `X-SE-Delivery` to ignore repeats.

See `webhook-receiver.mjs` in the sample connector for an example.

Answer with any **2xx within 10 seconds**. Anything else is retried 8 times over about 22 hours (after 1, 5, 15 minutes, then 1, 3, 6 and 12 hours) and then marked failed. The retailer can resend it from the monitor.

Webhook URLs must be `https` on a public address. Redirects are not followed.

## 9. Limits

| Limit | Value |
|---|---|
| Requests per connection | 600 a minute |
| Request body | 1 MB |
| Lines per bill | 300 |
| Signature window | 5 minutes |
| Import attempts | 6 |
| Webhook attempts | 8 |

## 10. Checklist before going live

- [ ] `GET /health` returns `ok: true` with your key, so signing and the clock are right.
- [ ] Every bill sends an Idempotency-Key, and retries reuse it.
- [ ] `storeCode` matches the retailer's store codes, or a default store is set.
- [ ] Item codes match the retailer's SKUs or aliases, or the retailer has worked through the first mapping queue.
- [ ] The webhook receiver verifies signatures and answers within 10 seconds.
- [ ] The key and secret are kept out of logs and source control.
