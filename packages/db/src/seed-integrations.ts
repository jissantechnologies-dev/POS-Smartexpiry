/**
 * Phase 7 seed: Annapoorna Supermarket (integration-only plan) runs GoFrugal at its Coimbatore
 * stores. Its connection has received six bills that haven't been processed yet; the API's
 * worker picks them up within a minute of starting, so the monitor shows real outcomes: four
 * imported, one waiting for an item to be mapped, one failed.
 *
 * The connection's signing secret is sealed with the API's server key, which the seed doesn't
 * have, so it's seeded without one: "Rotate key" in the portal issues the key and secret.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Tx } from "./index.js";

type GstinFn = (state: string, pan: string, entity?: string) => string;
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** An instant `daysAgo` days back at hh:mm IST. */
const ist = (daysAgo: number, hh: number, mm: number) => {
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const d = new Date(`${today}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00+05:30`);
  return new Date(d.getTime() - daysAgo * 86_400_000);
};
const fy = () => {
  const d = new Date(Date.now() + 330 * 60_000);
  const y = d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
  return `${String(y).slice(2)}-${String(y + 1).slice(2)}`;
};

export async function seedIntegrations(tx: Tx, gstin: GstinFn) {
  const anna = await tx.tenant.findFirstOrThrow({ where: { legalName: { startsWith: "Annapoorna" } }, include: { stores: true, roles: { where: { role: "RETAILER_ADMIN" } } } });
  const tenantId = anna.id;
  const rsp = anna.stores.find((s) => s.code === "RSP")!;

  // GoFrugal's own item codes, kept as aliases on the listings (matched before manual mapping).
  const aliases: Record<string, string[]> = { MILK: ["GF-1001"], MAGGI: ["GF-2040"], SALT: ["GF-3007"], TOMATO: ["GF-VEG-01"], OIL: ["GF-4410"] };
  for (const [sku, a] of Object.entries(aliases)) {
    await tx.tenantProduct.updateMany({ where: { tenantId, sku }, data: { aliases: a } });
  }

  const conn = await tx.integrationConnection.create({
    data: {
      tenantId, name: "GoFrugal – Coimbatore stores", keyPrefix: "sk_live_seed", apiKeyHash: sha256(`seed-${randomBytes(16).toString("hex")}`),
      secretEnc: "unset", defaultStoreId: rsp.id, createdBy: anna.roles[0]!.userId, createdAt: ist(9, 11, 0),
      // GoFrugal sends "billNo" and "items"; the mapping lets it keep its own names.
      fieldMapping: { externalTxnId: "billNo", lines: "items", "lines.itemCode": "code" },
    },
  });

  const y = fy();
  const bills: { id: string; payload: Record<string, unknown> }[] = [
    {
      id: `RSP/${y}/004811`,
      payload: {
        storeCode: "RSP", billedAt: ist(1, 9, 10).toISOString(), customer: { mobile: "+919845012345" },
        lines: [
          { gtin: "8901262150040", name: "Amul Taaza Toned Milk 500 ml", qty: 2, unitPrice: 28, gstPct: 0, batch: "TZ2611C" },
          { gs1: "(01)08901058000290(17)270331(10)MG25K05", name: "Maggi Masala 280 g", qty: 1, unitPrice: 56 },
        ],
        payments: [{ method: "UPI", amount: 112, reference: "433912876511" }], totals: { gross: 112 },
      },
    },
    {
      id: `RSP/${y}/004812`,
      payload: {
        storeCode: "RSP", billedAt: ist(1, 10, 40).toISOString(),
        lines: [
          { itemCode: "GF-3007", name: "Tata Salt 1 kg", qty: 2, unitPrice: 27 },
          { itemCode: "GF-VEG-01", name: "Tomato", qty: 1.25, unitPrice: 40 },
        ],
        payments: [{ method: "CASH", amount: 104 }], totals: { gross: 104 },
      },
    },
    {
      id: `GDP/${y}/002207`,
      payload: {
        storeCode: "GDP", billedAt: ist(1, 12, 3).toISOString(),
        lines: [{ gtin: "8901058000290", name: "Maggi Masala 280 g", qty: 3, unitPrice: 56 }],
        payments: [{ method: "CARD", amount: 168, reference: "****4421 / 207731" }], totals: { gross: 168 },
      },
    },
    {
      id: `GDP/${y}/002208`,
      payload: {
        storeCode: "GDP", billedAt: ist(1, 16, 28).toISOString(), buyer: { gstin: gstin("33", "AAFCK7714R"), name: "Kovai Caterers" },
        lines: [{ itemCode: "GF-4410", name: "Fortune Sunflower Oil 1 L", qty: 4, unitPrice: 165, gstPct: 5 }],
        payments: [{ method: "UPI", amount: 660, reference: "433916000218" }], totals: { gross: 660 },
      },
    },
    {
      // Aavin milk isn't in Annapoorna's catalogue yet: this waits in Item mapping.
      id: `RSP/${y}/004813`,
      payload: {
        storeCode: "RSP", billedAt: ist(0, 8, 0).toISOString(),
        lines: [
          { itemCode: "GF-9001", name: "Aavin Toned Milk 500 ml", qty: 2, unitPrice: 24, gstPct: 0, batch: "AV1203", expiry: ist(-2, 0, 0).toISOString().slice(0, 10) },
          { itemCode: "GF-1001", name: "Amul Taaza Toned Milk 500 ml", qty: 1, unitPrice: 28 },
        ],
        payments: [{ method: "CASH", amount: 76 }], totals: { gross: 76 },
      },
    },
    {
      // Half a packet of Maggi: the POS sent a quantity that can't be right, so it's refused.
      id: `RSP/${y}/004814`,
      payload: {
        storeCode: "RSP", billedAt: ist(0, 8, 30).toISOString(),
        lines: [{ itemCode: "GF-2040", name: "Maggi Masala 280 g", qty: 1.5, unitPrice: 56 }],
        payments: [{ method: "CASH", amount: 84 }], totals: { gross: 84 },
      },
    },
  ];
  // Bills keep their billing times; they count as received now, waiting for the worker (the sweeper picks them up within a few minutes).
  const now = Date.now();
  for (const [i, b] of bills.entries()) {
    const payload = { externalTxnId: b.id, ...b.payload };
    await tx.importedTransaction.create({
      data: {
        id: randomUUID(), tenantId, connectionId: conn.id, externalTxnId: b.id, idempotencyKey: b.id, payloadHash: sha256(JSON.stringify(payload)),
        payload, storeId: anna.stores.find((s) => s.code === b.payload.storeCode)!.id, receivedAt: new Date(now - (bills.length - i) * 1000),
      },
    });
  }
  await tx.integrationConnection.update({ where: { id: conn.id }, data: { lastUsedAt: new Date(now) } });
}
