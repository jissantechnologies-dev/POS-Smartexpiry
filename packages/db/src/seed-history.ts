/**
 * Phase 10 seed: six weeks of trading history at FreshMart's five stores, so reports and dashboards
 * have something real to show. Bills are billed on a retired counter (T9) in each store, priced and
 * taxed with the same code as the till, and paid in cash, UPI or card. Some are business (B2B)
 * invoices, one a week goes out of state. Expired and damaged stock is written off as wastage.
 *
 * History doesn't move stock (current stock is what the inventory seed set) and isn't linked to any
 * household. Deterministic: the same numbers every time. The API tests seed without it, so their
 * exact counts don't change; the reports tests turn it on.
 */
import { randomUUID } from "node:crypto";
import { computeSale, financialYear, invoiceNumber, resolveTaxRate, type TaxRateRow } from "@smartexpiry/shared";
import type { Tx } from "./index.js";

const DAYS = 42;

/** mulberry32: small, fast, deterministic. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const at = (day: string, minutes: number) => new Date(Date.parse(`${day}T00:00:00+05:30`) + minutes * 60_000);

/** How often each item sells (relative), and typical quantities. */
const POPULAR: Record<string, { w: number; qty: number[] }> = {
  MILK: { w: 14, qty: [1, 1, 2, 2, 3] }, BREAD: { w: 7, qty: [1, 1, 2] }, DAHI: { w: 5, qty: [1, 1, 2] }, BUTTER: { w: 4, qty: [1, 1, 2] },
  PANEER: { w: 3, qty: [1, 1, 2] }, MAGGI: { w: 7, qty: [1, 2, 4] }, PARLE: { w: 4, qty: [1, 1, 2] }, GOODDAY: { w: 5, qty: [1, 2, 3] },
  BHUJIA: { w: 3, qty: [1, 1, 2] }, COKE: { w: 4, qty: [1, 2] }, ATTA: { w: 3, qty: [1, 1, 2] }, OIL: { w: 3, qty: [1, 1, 2] },
  SALT: { w: 3, qty: [1, 1] }, COLGATE: { w: 2, qty: [1, 1, 2] }, SURF: { w: 2, qty: [1, 1] },
  TOMATO: { w: 6, qty: [0.5, 0.75, 1, 1.25, 2] }, BANANA: { w: 5, qty: [0.5, 1, 1.5] },
};
const STORE_BILLS: Record<string, number> = { KRM: 42, IND: 34, WFD: 26, JPN: 20, HSR: 16 };
const B2B_BUYERS: [string, string][] = [
  ["29AAGCS4410M1Z8", "Sri Sai Caterers"], ["29AABCU9603R1ZM", "Udupi Grand Hotel"], ["29AAFCR5055K1Z9", "Rainbow Day Care"],
  ["33AACCT3518Q1ZT", "Thendral Foods, Hosur"],
];

export async function seedHistory(tx: Tx) {
  const fresh = await tx.tenant.findFirstOrThrow({ where: { legalName: { startsWith: "FreshMart" } }, include: { stores: { include: { locations: true } } } });
  const tenantId = fresh.id;
  const rand = rng(20261203);
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]!;

  const rates: TaxRateRow[] = (await tx.taxRate.findMany()).map((r) => ({
    hsnCode: r.hsnCode, ratePct: Number(r.ratePct), cessPct: Number(r.cessPct),
    effectiveFrom: r.effectiveFrom.toISOString().slice(0, 10), effectiveTo: r.effectiveTo?.toISOString().slice(0, 10) ?? null,
  }));
  const listings = (await tx.tenantProduct.findMany({ where: { tenantId, sku: { in: Object.keys(POPULAR) } }, include: { product: true, batches: true } }))
    .map((l) => ({ ...l, gst: l.gstOverridePct != null ? Number(l.gstOverridePct) : resolveTaxRate(rates, l.product.hsnCode ?? "", todayIst())?.ratePct ?? 0 }));
  const weighted = listings.flatMap((l) => Array.from({ length: POPULAR[l.sku!]!.w }, () => l));

  const users = await tx.user.findMany({ where: { email: { in: ["ravi.k@freshmartstores.in", "suresh@freshmartstores.in", "vikram@freshmartstores.in", "lakshmi@freshmartstores.in", "deepa@freshmartstores.in", "farhan@freshmartstores.in"] } } });
  const user = (e: string) => users.find((u) => u.email === e)!.id;
  const cashiers: Record<string, string[]> = {
    KRM: [user("ravi.k@freshmartstores.in"), user("lakshmi@freshmartstores.in")],
    IND: [user("suresh@freshmartstores.in"), user("deepa@freshmartstores.in")],
  };
  const mobiles = Array.from({ length: 360 }, (_, i) => `+9198860${String(10_000 + ((i * 7919) % 89_999)).padStart(5, "0")}`);

  const today = todayIst();
  const sales: Record<string, unknown>[] = [], lines: Record<string, unknown>[] = [], payments: Record<string, unknown>[] = [];
  let bills = 0;
  for (const store of fresh.stores) {
    const base = STORE_BILLS[store.code];
    if (!base) continue;
    const term = await tx.terminal.create({ data: { tenantId, storeId: store.id, code: "T9", name: "Old counter (retired)", isActive: false, nextInvoiceNo: 1, lastSeenAt: at(addDays(today, -2), 21 * 60) } });
    const who = cashiers[store.code] ?? [user("vikram@freshmartstores.in")];
    let n = 0;
    for (let d = DAYS; d >= 2; d--) {
      const day = addDays(today, -d);
      const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
      // Busier weekends and month starts; a slow patch mid-month.
      const factor = (dow === 0 || dow === 6 ? 1.3 : 1) * (Number(day.slice(8)) <= 5 ? 1.15 : 1) * (0.8 + rand() * 0.4);
      const count = Math.round(base * factor);
      const times = Array.from({ length: count }, () => {
        // Morning and evening peaks between 08:00 and 22:00.
        const r = rand();
        return r < 0.4 ? 480 + rand() * 180 : r < 0.6 ? 660 + rand() * 300 : 1020 + rand() * 300;
      }).sort((a, b) => a - b);
      for (const minute of times) {
        n++;
        const b2b = rand() < 1 / 55 ? pick(B2B_BUYERS) : null;
        const nItems = b2b ? 3 + Math.floor(rand() * 4) : 1 + Math.floor(rand() * rand() * 6);
        const chosen = new Map<string, { l: (typeof listings)[number]; qty: number }>();
        for (let i = 0; i < nItems; i++) {
          const l = pick(weighted);
          const qty = pick(POPULAR[l.sku!]!.qty) * (b2b && l.product.uom === "PCS" ? 3 : 1);
          if (!chosen.has(l.id)) chosen.set(l.id, { l, qty });
        }
        const items = [...chosen.values()];
        const supply = b2b ? b2b[0].slice(0, 2) : store.stateCode;
        const calc = computeSale(items.map((i) => ({ unitPaise: i.l.sellPaise, qty: i.qty, gstPct: i.l.gst })), { sellerState: store.stateCode, supplyState: supply });
        const t = calc.totals;
        const id = randomUUID();
        const billedAt = at(day, Math.floor(minute));
        const method = b2b ? "UPI" : rand() < 0.55 ? "UPI" : rand() < 0.75 ? "CASH" : "CARD";
        const tendered = method === "CASH" ? Math.ceil(t.payable / 10_000) * 10_000 : null;
        sales.push({
          id, tenantId, storeId: store.id, terminalId: term.id, invoiceNo: invoiceNumber(store.code, "T9", n), cashierId: pick(who),
          customerMobile: !b2b && rand() < 0.35 ? pick(mobiles) : null, buyerGstin: b2b?.[0] ?? null, buyerName: b2b?.[1] ?? null, supplyState: supply,
          grossPaise: t.gross, discountPaise: t.discount, taxablePaise: t.taxable, cgstPaise: t.cgst, sgstPaise: t.sgst, igstPaise: t.igst,
          roundOffPaise: t.roundOff, totalPaise: t.payable, changePaise: tendered === null ? 0 : tendered - t.payable, billedAt, syncedAt: billedAt,
        });
        items.forEach((it, i) => {
          const r = calc.lines[i]!;
          lines.push({
            tenantId, saleId: id, lineNo: i + 1, tenantProductId: it.l.id, qty: it.qty, mrpPaise: it.l.mrpPaise, unitPaise: it.l.sellPaise,
            discountPaise: r.discount, gstPct: it.l.gst, hsnCode: it.l.product.hsnCode, taxablePaise: r.taxable, cgstPaise: r.cgst, sgstPaise: r.sgst, igstPaise: r.igst, totalPaise: r.total,
          });
        });
        payments.push({
          tenantId, saleId: id, method, amountPaise: t.payable, tenderedPaise: tendered, createdAt: billedAt,
          reference: method === "UPI" ? String(400_000_000_000 + Math.floor(rand() * 99_999_999_999)) : method === "CARD" ? `****${1000 + Math.floor(rand() * 9000)}` : null,
        });
      }
    }
    await tx.terminal.update({ where: { id: term.id }, data: { nextInvoiceNo: n + 1 } });
    bills += n;
  }
  for (let i = 0; i < sales.length; i += 1000) await tx.sale.createMany({ data: sales.slice(i, i + 1000) as never });
  for (let i = 0; i < lines.length; i += 2000) await tx.saleLine.createMany({ data: lines.slice(i, i + 2000) as never });
  for (let i = 0; i < payments.length; i += 2000) await tx.payment.createMany({ data: payments.slice(i, i + 2000) as never });

  // Wastage: dairy and bread past their date most weeks, now and then a damaged pack.
  const fy = financialYear(new Date());
  const perishable = listings.filter((l) => ["MILK", "BREAD", "DAHI", "PANEER", "TOMATO", "BANANA"].includes(l.sku!));
  const shelfStable = listings.filter((l) => ["GOODDAY", "PARLE", "MAGGI", "COKE", "BHUJIA"].includes(l.sku!));
  let adjustments = 0;
  for (const store of fresh.stores) {
    if (!STORE_BILLS[store.code]) continue;
    const loc = store.locations.find((l) => l.kind === "SHOP_FLOOR") ?? store.locations[0]!;
    const seq = await tx.docSequence.findUnique({ where: { tenantId_key: { tenantId, key: `ADJ/${store.code}/${fy}` } } });
    let next = seq?.next ?? 1;
    for (let d = DAYS; d >= 2; d -= 3 + Math.floor(rand() * 3)) {
      const day = addDays(today, -d);
      const damaged = rand() < 0.25;
      const pool = damaged ? shelfStable : perishable;
      const picks = [...new Set(Array.from({ length: 1 + Math.floor(rand() * 3) }, () => pick(pool)))];
      const rows = picks.map((l) => {
        const batch = l.batches[0]!;
        const qty = l.product.uom === "PCS" ? 1 + Math.floor(rand() * (damaged ? 2 : 6)) : Math.round((0.5 + rand() * 2.5) * 1000) / 1000;
        return { batchId: batch.id, qty, cost: batch.costPaise ?? l.costPaise ?? 0 };
      });
      const value = rows.reduce((s, r) => s + Math.round(r.qty * r.cost), 0);
      const adj = await tx.stockAdjustment.create({
        data: {
          tenantId, number: `ADJ/${store.code}/${fy}/${String(next++).padStart(5, "0")}`, storeId: store.id, kind: "WASTAGE",
          reason: damaged ? "DAMAGED" : "EXPIRED", note: damaged ? "Torn packs found on the shelf" : "Past date at the morning check", valuePaise: -value,
          createdBy: pick(cashiers[store.code] ?? [user("vikram@freshmartstores.in")]), createdAt: at(day, 8 * 60 + 30),
        },
      });
      await tx.stockAdjustmentLine.createMany({ data: rows.map((r) => ({ tenantId, adjustmentId: adj.id, batchId: r.batchId, locationId: loc.id, qty: -r.qty, unitCostPaise: r.cost })) });
      adjustments++;
    }
    await tx.docSequence.upsert({
      where: { tenantId_key: { tenantId, key: `ADJ/${store.code}/${fy}` } },
      create: { tenantId, key: `ADJ/${store.code}/${fy}`, next }, update: { next },
    });
  }
  return { bills, adjustments };
}
