/**
 * Phase 5 seed: suppliers, purchase orders in two states and a transfer in transit, so every
 * inventory screen has something to act on. Alerts are not seeded: the first scan raises them.
 */
import { docNumber, financialYear, purchaseTotals } from "@smartexpiry/shared";
import type { Tx } from "./index.js";

/** Shared with seed.ts. Imported lazily to avoid a cycle. */
type GstinFn = (state: string, pan: string, entity?: string) => string;

export async function seedInventory(tx: Tx, gstin: GstinFn) {
  const fresh = await tx.tenant.findFirstOrThrow({ where: { legalName: { startsWith: "FreshMart" } }, include: { stores: { include: { locations: true } } } });
  const tenantId = fresh.id;
  const store = (code: string) => fresh.stores.find((s) => s.code === code)!;
  const loc = (code: string, kind: string) => store(code).locations.find((l) => l.kind === kind)!;
  const user = async (email: string) => (await tx.user.findFirstOrThrow({ where: { email } })).id;
  const [farhan, lakshmi] = [await user("farhan@freshmartstores.in"), await user("lakshmi@freshmartstores.in")];
  const fy = financialYear(new Date());
  const seq = new Map<string, number>();
  const number = (type: "PO" | "TRF", code: string) => {
    const key = `${type}/${code}/${fy}`;
    const n = (seq.get(key) ?? 0) + 1;
    seq.set(key, n);
    return docNumber(type, code, fy, n);
  };

  const suppliers = {
    dairy: await tx.supplier.create({ data: { tenantId, name: "Nandi Dairy Distributors", gstin: gstin("29", "AAFFN4821K"), stateCode: "29", contactName: "Manjunath", phone: "+91 98450 22110", paymentTermsDays: 7 } }),
    fmcg: await tx.supplier.create({ data: { tenantId, name: "Sri Balaji Agencies", gstin: gstin("29", "AAKFS7765Q"), stateCode: "29", contactName: "Venkatesh", phone: "+91 98861 40420", paymentTermsDays: 15 } }),
    tn: await tx.supplier.create({ data: { tenantId, name: "Chennai FMCG Traders", gstin: gstin("33", "AABCC3109H"), stateCode: "33", contactName: "Senthil", email: "orders@chennaifmcg.example", paymentTermsDays: 30 } }),
  };
  await tx.supplier.create({ data: { tenantId, name: "Hosur Farm Fresh (loose produce)", stateCode: "33", phone: "+91 94430 55120", paymentTermsDays: 0 } });

  const listing = async (sku: string) => tx.tenantProduct.findFirstOrThrow({ where: { tenantId, sku } });
  const po = async (code: string, supplier: { id: string; stateCode: string | null }, status: "PENDING_APPROVAL" | "APPROVED", by: string, items: [string, number, number][]) => {
    const lines = await Promise.all(items.map(async ([sku, qty, gstPct]) => {
      const l = await listing(sku);
      return { tenantProductId: l.id, qty, unitCostPaise: l.costPaise!, gstPct };
    }));
    const t = purchaseTotals(lines, supplier.stateCode, store(code).stateCode);
    const row = await tx.purchaseOrder.create({
      data: {
        tenantId, number: number("PO", code), storeId: store(code).id, supplierId: supplier.id, status, createdBy: by,
        submittedAt: new Date(Date.now() - 86_400_000), taxablePaise: t.taxable, taxPaise: t.tax, totalPaise: t.total,
        ...(status === "APPROVED" ? { approvedBy: lakshmi, approvedAt: new Date(Date.now() - 3_600_000) } : {}),
        expectedDate: new Date(Date.now() + 2 * 86_400_000),
      },
    });
    await tx.purchaseOrderLine.createMany({ data: lines.map((l) => ({ tenantId, poId: row.id, ...l })) });
  };
  await po("KRM", suppliers.dairy, "PENDING_APPROVAL", farhan, [["MILK", 60, 0], ["DAHI", 24, 5], ["PANEER", 12, 0]]);
  await po("KRM", suppliers.fmcg, "APPROVED", farhan, [["MAGGI", 48, 5], ["GOODDAY", 36, 5], ["SURF", 12, 18]]);

  // Surf Excel on its way from Koramangala to Indiranagar: out of KRM, not yet in at IND.
  const surf = await listing("SURF");
  const batch = await tx.batch.findFirstOrThrow({ where: { tenantProductId: surf.id } });
  const from = loc("KRM", "SHOP_FLOOR"), to = loc("IND", "SHOP_FLOOR");
  const t = await tx.stockTransfer.create({
    data: { tenantId, number: number("TRF", "KRM"), fromStoreId: store("KRM").id, fromLocationId: from.id, toStoreId: store("IND").id, toLocationId: to.id, dispatchedBy: farhan, note: "IND running short before the weekend" },
  });
  await tx.stockTransferLine.create({ data: { tenantId, transferId: t.id, batchId: batch.id, qty: 6 } });
  await tx.stockLevel.update({ where: { batchId_locationId: { batchId: batch.id, locationId: from.id } }, data: { qty: { decrement: 6 }, version: { increment: 1 } } });
  await tx.stockMovement.create({ data: { tenantId, batchId: batch.id, locationId: from.id, type: "TRANSFER_OUT", qty: -6, refType: "TRF", refId: t.id, actorId: farhan } });

  for (const [key, used] of seq) await tx.docSequence.create({ data: { tenantId, key, next: used + 1 } });
}
