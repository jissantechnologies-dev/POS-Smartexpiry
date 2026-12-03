# Sample POS connector

There are two small scripts, with no dependencies, for Node 20 or later. Use them to try the integration API or as a starting point. The full rules are in the [integration guide](../../docs/integration-guide.md).

| File | What it does |
|---|---|
| `send-bills.mjs` | Checks the key and clock (`GET /health`), signs and sends the bills in `bills.json`, retries safely with the same Idempotency-Key, then follows each bill until it's processed. |
| `webhook-receiver.mjs` | Receives `import.completed`, `import.failed`, `batch.expiry_corrected` and `ping`, verifies the signature, and ignores repeats. |
| `bills.json` | Three bills for the demo retailer Annapoorna's RS Puram store. The first two match by barcode, GS1 and item code. The third has an item (`GF-9001`, Aavin milk) that isn't in the catalogue, so it waits in **Item mapping**. |

## Try it locally

1. Sign in as the retailer admin. Open **POS integration**, then either **Issue key** on the seeded connection or **Connect a POS**. Copy the key and the secret.
2. In one terminal, start the webhook receiver:

   ```sh
   SE_SECRET=whsec_… node webhook-receiver.mjs
   ```

   Then set the connection's webhook URL to `http://localhost:4801/smartexpiry` and press **Test webhook**.

3. In another terminal, send the bills:

   ```sh
   SE_API=http://localhost:3000/api/v1/integrations SE_KEY=sk_live_… SE_SECRET=whsec_… node send-bills.mjs --repeat
   ```

   `--repeat` sends the first bill twice. The second send is answered `200` with the first result, not imported again.

4. In **Item mapping**, map "Aavin Toned Milk 500 ml" to a product, or ignore it. The waiting bill goes through, and the receiver prints `import.completed`.

On PowerShell, set the variables with `$env:SE_KEY = "sk_live_…"` and the same for the others.

Keep the key and secret out of source control and logs. If they leak, rotate the key in the portal.
