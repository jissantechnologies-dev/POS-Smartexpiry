/**
 * Phase 6 seed: tills, cashier PINs and yesterday's closed shift at Koramangala with real bills,
 * a return and a sync issue, so the invoice, shift and customer screens have something to show.
 * Tills are paired from the browser (a device token can't be seeded into it).
 */
import { randomUUID } from "node:crypto";
import { computeSale, creditNoteNumber, expectedCash, financialYear, invoiceNumber, resolveTaxRate, returnAmounts, type TaxRateRow } from "@smartexpiry/shared";
import type { Tx } from "./index.js";

type HashFn = (secret: string) => Promise<string>;

export const DEMO_PINS: Record<string, string> = {
  "ravi.k@freshmartstores.in": "2580",
  "lakshmi@freshmartstores.in": "1357",
  "vikram@freshmartstores.in": "2468",
};

const ymd = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
/** An instant `daysAgo` days back at hh:mm IST. */
const ist = (daysAgo: number, hh: number, mm: number) => {
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const d = new Date(`${today}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00+05:30`);
  return new Date(d.getTime() - daysAgo * 86_400_000);
};

export async function seedPos(tx: Tx, hash: HashFn) {
  const fresh = await tx.tenant.findFirstOrThrow({ where: { legalName: { startsWith: "FreshMart" } }, include: { stores: { include: { locations: true } } } });
  const tenantId = fresh.id;
  const krm = fresh.stores.find((s) => s.code === "KRM")!;
  const ind = fresh.stores.find((s) => s.code === "IND")!;

  for (const [email, pin] of Object.entries(DEMO_PINS)) {
    await tx.user.update({ where: { email }, data: { posPinHash: await hash(pin) } });
  }
  const ravi = await tx.user.findFirstOrThrow({ where: { email: "ravi.k@freshmartstores.in" } });

  const term = async (storeId: string, code: string, name: string, used: number) => {
    const t = await tx.terminal.create({ data: { tenantId, storeId, code, name, nextInvoiceNo: 501, lastSeenAt: used ? ist(1, 21, 0) : null } });
    await tx.invoiceBlock.create({ data: { tenantId, terminalId: t.id, startNo: 1, endNo: 500 } });
    return t;
  };
  const t1 = await term(krm.id, "T1", "Counter 1", 1);
  await term(krm.id, "T2", "Counter 2", 0);
  await term(ind.id, "T1", "Counter 1", 0);

  // ---------------------------------------------------------------- yesterday's shift at KRM T1
  const rates: TaxRateRow[] = (await tx.taxRate.findMany()).map((r) => ({
    hsnCode: r.hsnCode, ratePct: Number(r.ratePct), cessPct: Number(r.cessPct), effectiveFrom: ymd(r.effectiveFrom)!, effectiveTo: ymd(r.effectiveTo),
  }));
  const day = ymd(ist(1, 12, 0))!;
  const listing = async (sku: string) => {
    const l = await tx.tenantProduct.findFirstOrThrow({ where: { tenantId, sku }, include: { product: true } });
    const gst = l.gstOverridePct != null ? Number(l.gstOverridePct) : resolveTaxRate(rates, l.product.hsnCode ?? "", day)?.ratePct ?? 0;
    return { ...l, gst };
  };
  const shift = await tx.shift.create({
    data: { tenantId, storeId: krm.id, terminalId: t1.id, cashierId: ravi.id, status: "OPEN", openingFloatPaise: 200_000, openedAt: ist(1, 8, 55) },
  });

  /** FEFO from KRM stock that hadn't expired yesterday; moves stock like the API does. */
  const allocate = async (saleId: string, saleLineId: string, tpId: string, qty: number) => {
    const levels = await tx.stockLevel.findMany({
      where: { tenantId, location: { storeId: krm.id }, qty: { gt: 0 }, batch: { tenantProductId: tpId } },
      include: { batch: true, location: true },
    });
    const pool = levels
      .filter((l) => !l.batch.expiryDate || ymd(l.batch.expiryDate)! >= day)
      .sort((a, b) => (ymd(a.batch.expiryDate) ?? "9999").localeCompare(ymd(b.batch.expiryDate) ?? "9999") || Number(b.location.kind === "SHOP_FLOOR") - Number(a.location.kind === "SHOP_FLOOR"));
    let left = qty;
    const out: { batchId: string; locationId: string; qty: number }[] = [];
    for (const l of pool) {
      if (left <= 0) break;
      const take = Math.min(left, Number(l.qty));
      left = Math.round((left - take) * 1000) / 1000;
      out.push({ batchId: l.batchId, locationId: l.locationId, qty: take });
      await tx.stockLevel.update({ where: { batchId_locationId: { batchId: l.batchId, locationId: l.locationId } }, data: { qty: { decrement: take }, version: { increment: 1 } } });
      await tx.stockMovement.create({ data: { tenantId, batchId: l.batchId, locationId: l.locationId, type: "SALE", qty: -take, refType: "SALE", refId: saleId, actorId: ravi.id, at: ist(1, 12, 0) } });
      await tx.saleAllocation.create({ data: { tenantId, saleLineId, ...out.at(-1)! } });
    }
    return out;
  };

  type Pay = { method: "CASH" | "UPI" | "CARD"; reference?: string; tendered?: number };
  const bills: { at: [number, number]; items: [string, number][]; pay: Pay; mobile?: string; b2b?: [string, string]; offline?: boolean }[] = [
    { at: [9, 12], items: [["BUTTER", 1], ["PARLE", 1]], pay: { method: "CASH", tendered: 10_000 }, mobile: "+919845012345" },
    { at: [9, 47], items: [["MAGGI", 4], ["GOODDAY", 2], ["SALT", 1]], pay: { method: "UPI", reference: "433512908877" } },
    { at: [10, 30], items: [["TOMATO", 1.255], ["BANANA", 0.85]], pay: { method: "CASH", tendered: 20_000 } },
    { at: [11, 5], items: [["COLGATE", 1], ["SURF", 1]], pay: { method: "CARD", reference: "****4821 / 093511" }, mobile: "+919886011223" },
    { at: [12, 40], items: [["PARLE", 2], ["BHUJIA", 1], ["COKE", 2]], pay: { method: "UPI", reference: "433519004412" }, mobile: "+919845012345" },
    { at: [15, 18], items: [["ATTA", 2], ["OIL", 2]], pay: { method: "UPI", reference: "433522187730" }, b2b: ["29AAGCS4410M1Z8", "Sri Sai Caterers"] },
    { at: [18, 2], items: [["BUTTER", 2], ["BHUJIA", 1]], pay: { method: "CASH", tendered: 20_000 } },
    { at: [19, 26], items: [["MAGGI", 2], ["COKE", 1]], pay: { method: "CASH", tendered: 10_000 }, offline: true },
  ];
  const sales: { id: string; invoiceNo: string; lines: { id: string; qty: number; taxable: number; cgst: number; sgst: number; igst: number; total: number }[]; allocs: Map<string, { batchId: string; locationId: string; qty: number }[]>; total: number }[] = [];
  let n = 0;
  for (const b of bills) {
    n++;
    const items = await Promise.all(b.items.map(async ([sku, qty]) => ({ l: await listing(sku), qty })));
    const supply = b.b2b ? b.b2b[0].slice(0, 2) : krm.stateCode;
    const calc = computeSale(items.map((i) => ({ unitPaise: i.l.sellPaise, qty: i.qty, gstPct: i.l.gst })), { sellerState: krm.stateCode, supplyState: supply });
    const t = calc.totals;
    const id = randomUUID();
    const invoiceNo = invoiceNumber("KRM", "T1", n);
    const billedAt = ist(1, b.at[0], b.at[1]);
    // Cash is handed over in notes: at least what the customer said, rounded up to the next ₹100.
    const tendered = b.pay.method === "CASH" ? Math.max(b.pay.tendered ?? 0, Math.ceil(t.payable / 10_000) * 10_000) : null;
    const change = tendered === null ? 0 : tendered - t.payable;
    await tx.sale.create({
      data: {
        id, tenantId, storeId: krm.id, terminalId: t1.id, shiftId: shift.id, invoiceNo, cashierId: ravi.id, customerMobile: b.mobile ?? null,
        buyerGstin: b.b2b?.[0] ?? null, buyerName: b.b2b?.[1] ?? null, supplyState: supply, grossPaise: t.gross, discountPaise: t.discount,
        taxablePaise: t.taxable, cgstPaise: t.cgst, sgstPaise: t.sgst, igstPaise: t.igst, roundOffPaise: t.roundOff, totalPaise: t.payable,
        changePaise: change, billedAt, syncedAt: b.offline ? ist(1, 20, 41) : billedAt, offline: !!b.offline,
      },
    });
    const lineRows = [];
    const allocs = new Map<string, { batchId: string; locationId: string; qty: number }[]>();
    for (const [i, it] of items.entries()) {
      const r = calc.lines[i]!;
      const lineId = randomUUID();
      await tx.saleLine.create({
        data: {
          id: lineId, tenantId, saleId: id, lineNo: i + 1, tenantProductId: it.l.id, qty: it.qty, mrpPaise: it.l.mrpPaise, unitPaise: it.l.sellPaise,
          discountPaise: r.discount, gstPct: it.l.gst, hsnCode: it.l.product.hsnCode, taxablePaise: r.taxable, cgstPaise: r.cgst, sgstPaise: r.sgst, igstPaise: r.igst, totalPaise: r.total,
        },
      });
      allocs.set(lineId, await allocate(id, lineId, it.l.id, it.qty));
      lineRows.push({ id: lineId, qty: it.qty, ...r });
    }
    await tx.payment.create({
      data: {
        tenantId, saleId: id, shiftId: shift.id, method: b.pay.method, amountPaise: t.payable, createdAt: billedAt,
        tenderedPaise: tendered, reference: b.pay.reference ?? null,
      },
    });
    if (b.offline) {
      await tx.syncIssue.create({
        data: {
          tenantId, storeId: krm.id, saleId: id, code: "PRICE_CHANGED", createdAt: ist(1, 20, 41),
          message: "Price changed since the till's catalogue: Coca-Cola PET", detail: { line: 1, product: "Coca-Cola PET", charged: 4000, price: 4000 },
        },
      });
    }
    sales.push({ id, invoiceNo, lines: lineRows, allocs, total: t.payable });
  }

  const fy = financialYear(new Date());
  // One damaged pack of Good Day returned from bill 2 and written off.
  const s2 = sales[1]!;
  const gd = s2.lines[1]!;
  const amounts = returnAmounts(gd, { qty: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 }, 1);
  const refund = Math.round(amounts.total / 100) * 100;
  const retId = randomUUID();
  const cn = creditNoteNumber("KRM", 1);
  const lakshmi = await tx.user.findFirstOrThrow({ where: { email: "lakshmi@freshmartstores.in" } });
  await tx.saleReturn.create({
    data: {
      id: retId, tenantId, storeId: krm.id, saleId: s2.id, number: cn, shiftId: shift.id, reason: "Pack torn, biscuits broken",
      taxablePaise: amounts.taxable, cgstPaise: amounts.cgst, sgstPaise: amounts.sgst, igstPaise: amounts.igst, roundOffPaise: refund - amounts.total,
      totalPaise: refund, createdBy: ravi.id, approvedBy: lakshmi.id, createdAt: ist(1, 16, 10),
    },
  });
  await tx.saleReturnLine.create({ data: { tenantId, returnId: retId, saleLineId: gd.id, qty: 1, restock: false, taxablePaise: amounts.taxable, cgstPaise: amounts.cgst, sgstPaise: amounts.sgst, igstPaise: amounts.igst, totalPaise: amounts.total } });
  await tx.saleLine.update({ where: { id: gd.id }, data: { returnedQty: 1 } });
  await tx.payment.create({ data: { tenantId, returnId: retId, shiftId: shift.id, method: "CASH", amountPaise: -refund, createdAt: ist(1, 16, 10) } });
  // The returned pack goes back to its batch and straight out again as damaged wastage.
  const a = s2.allocs.get(gd.id)![0]!;
  await tx.stockMovement.create({ data: { tenantId, batchId: a.batchId, locationId: a.locationId, type: "RETURN", qty: 1, refType: "CN", refId: retId, actorId: ravi.id, at: ist(1, 16, 10) } });
  const batch = await tx.batch.findUniqueOrThrow({ where: { id: a.batchId }, include: { tenantProduct: true } });
  const cost = batch.costPaise ?? batch.tenantProduct.costPaise ?? 0;
  const adj = await tx.stockAdjustment.create({
    data: { tenantId, number: `ADJ/KRM/${fy}/00001`, storeId: krm.id, kind: "WASTAGE", reason: "DAMAGED", note: `Returned on ${cn}`, valuePaise: -cost, createdBy: ravi.id, createdAt: ist(1, 16, 10) },
  });
  await tx.stockAdjustmentLine.create({ data: { tenantId, adjustmentId: adj.id, batchId: a.batchId, locationId: a.locationId, qty: -1, unitCostPaise: cost } });
  await tx.stockMovement.create({ data: { tenantId, batchId: a.batchId, locationId: a.locationId, type: "WASTAGE", qty: -1, refType: "ADJ", refId: adj.id, reason: `DAMAGED: Returned on ${cn}`, actorId: ravi.id, at: ist(1, 16, 10) } });

  // Close the shift ₹50 short.
  const cashIn = (await tx.payment.findMany({ where: { shiftId: shift.id, method: "CASH" } })).reduce((s, p) => s + p.amountPaise, 0);
  const expected = expectedCash(200_000, cashIn, 0);
  await tx.shift.update({
    where: { id: shift.id },
    data: { status: "CLOSED", closedAt: ist(1, 21, 5), closedBy: ravi.id, expectedCashPaise: expected, countedCashPaise: expected - 5_000, variancePaise: -5_000, note: "₹50 short, probably change given twice" },
  });

  await tx.docSequence.createMany({ data: [{ tenantId, key: "CN/KRM", next: 2 }, { tenantId, key: `ADJ/KRM/${fy}`, next: 2 }] });
  return { terminals: 3, sales: sales.length };
}
