import { daysUntil, parseLocalDate } from "./expiry.js";

/* ------------------------------------------------------------------ FEFO allocation */

export interface FefoBatch {
  batchId: string;
  batchNo: string;
  expiryDate: string | null;
  availableQty: number;
}

export interface FefoPlan {
  /** Batches to take from, earliest expiry first. */
  allocations: { batchId: string; batchNo: string; expiryDate: string | null; qty: number }[];
  /** Quantity that couldn't be covered by sellable stock. */
  shortBy: number;
  /** Batches skipped because they have expired (FR-BAT-04: never offered for sale). */
  expired: FefoBatch[];
}

/**
 * FEFO (FR-BAT-04): fill `qty` from the earliest-expiring sellable batches. Expired batches
 * are excluded; batches with no expiry come last. Ties break on batch number for stability.
 */
export function planFefo(batches: readonly FefoBatch[], qty: number, now: Date = new Date()): FefoPlan {
  const expired = batches.filter((b) => b.availableQty > 0 && b.expiryDate !== null && daysUntil(b.expiryDate, now) < 0);
  const sellable = batches
    .filter((b) => b.availableQty > 0 && !expired.includes(b))
    .sort((a, b) => {
      if (a.expiryDate === b.expiryDate) return a.batchNo.localeCompare(b.batchNo);
      if (a.expiryDate === null) return 1;
      if (b.expiryDate === null) return -1;
      return a.expiryDate.localeCompare(b.expiryDate);
    });
  const allocations: FefoPlan["allocations"] = [];
  let left = round3(qty);
  for (const b of sellable) {
    if (left <= 0) break;
    const take = round3(Math.min(left, b.availableQty));
    allocations.push({ batchId: b.batchId, batchNo: b.batchNo, expiryDate: b.expiryDate, qty: take });
    left = round3(left - take);
  }
  return { allocations, shortBy: Math.max(0, left), expired };
}

/** Quantities are kept to 3 decimals (grams for loose items). */
export const round3 = (n: number) => Math.round(n * 1000) / 1000;

/* ------------------------------------------------------------------ batch dates */

export interface BatchDates {
  mfgDate?: string | null;
  expiryDate?: string | null;
  bestBeforeDate?: string | null;
  /** Product's typical shelf life (FR-PRD-05), used as a sanity check. */
  typicalShelfLifeDays?: number | null;
}

export interface DateCheck {
  errors: { field: string; message: string }[];
  /** Plausible but unusual: the user must confirm before saving. */
  warnings: { code: string; message: string }[];
}

/**
 * Checks dates typed at goods receipt or batch creation. Errors block saving; warnings
 * catch typical mistakes (a swapped day and month, a wrong year) without forbidding them.
 */
export function checkBatchDates(d: BatchDates, now: Date = new Date()): DateCheck {
  const errors: DateCheck["errors"] = [];
  const warnings: DateCheck["warnings"] = [];
  const mfg = d.mfgDate ? parseLocalDate(d.mfgDate) : null;
  const exp = d.expiryDate ? parseLocalDate(d.expiryDate) : null;

  if (mfg && daysUntil(mfg, now) > 0) errors.push({ field: "mfgDate", message: "Manufacturing date can't be in the future." });
  if (mfg && exp && exp <= mfg) errors.push({ field: "expiryDate", message: "Expiry must be after the manufacturing date." });
  if (d.bestBeforeDate && exp && parseLocalDate(d.bestBeforeDate) > exp) {
    errors.push({ field: "bestBeforeDate", message: "Best-before can't be later than expiry." });
  }
  if (exp && daysUntil(exp, now) < 0) errors.push({ field: "expiryDate", message: "This batch has already expired. Record it as wastage instead." });

  if (exp && daysUntil(exp, now) > 365 * 5) {
    warnings.push({ code: "EXPIRY_FAR", message: "Expiry is more than 5 years away. Check the year." });
  }
  const shelf = d.typicalShelfLifeDays;
  if (shelf && exp) {
    const start = mfg ?? now;
    const life = Math.round((exp.getTime() - start.getTime()) / 86_400_000);
    if (life > shelf * 2) {
      warnings.push({ code: "SHELF_LIFE_LONG", message: `That's ${life} days of shelf life; this product usually lasts about ${shelf}. Check day and month aren't swapped.` });
    } else if (mfg && life < shelf / 3) {
      warnings.push({ code: "SHELF_LIFE_SHORT", message: `That's only ${life} days of shelf life; this product usually lasts about ${shelf}.` });
    }
  }
  return { errors, warnings };
}

/* ------------------------------------------------------------------ GST rate resolution */

export interface TaxRateRow {
  hsnCode: string;
  ratePct: number;
  cessPct: number;
  effectiveFrom: string;
  effectiveTo: string | null;
}

/**
 * Rate for an HSN on a date: the longest matching HSN prefix wins, so "19059010" (bread, 0%)
 * beats "1905" (biscuits and bakery, 5%). Rates are data with effective dates, never hard-coded.
 */
export function resolveTaxRate(rates: readonly TaxRateRow[], hsn: string, on: string): TaxRateRow | null {
  const code = hsn.replace(/\D/g, "");
  let best: TaxRateRow | null = null;
  for (const r of rates) {
    if (!code.startsWith(r.hsnCode)) continue;
    if (r.effectiveFrom > on || (r.effectiveTo !== null && r.effectiveTo < on)) continue;
    if (!best || r.hsnCode.length > best.hsnCode.length || (r.hsnCode.length === best.hsnCode.length && r.effectiveFrom > best.effectiveFrom)) best = r;
  }
  return best;
}

export function isValidHsn(hsn: string): boolean {
  return /^(\d{4}|\d{6}|\d{8})$/.test(hsn);
}

/* ------------------------------------------------------------------ product identity */

const UNIT: Record<string, { base: "g" | "ml" | "pcs"; factor: number }> = {
  g: { base: "g", factor: 1 }, gm: { base: "g", factor: 1 }, gms: { base: "g", factor: 1 }, kg: { base: "g", factor: 1000 },
  ml: { base: "ml", factor: 1 }, l: { base: "ml", factor: 1000 }, ltr: { base: "ml", factor: 1000 }, litre: { base: "ml", factor: 1000 },
  pc: { base: "pcs", factor: 1 }, pcs: { base: "pcs", factor: 1 }, n: { base: "pcs", factor: 1 },
};

/** "500 ml", "1L", "1.5 kg", "200g" → { value in g/ml/pcs, base }. Null if unreadable. */
export function parseNetQuantity(s: string | null | undefined): { value: number; base: "g" | "ml" | "pcs" } | null {
  if (!s) return null;
  const m = s.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*([a-z]+)$/);
  if (!m) return null;
  const u = UNIT[m[2]!];
  return u ? { value: Math.round(Number(m[1]) * u.factor * 1000) / 1000, base: u.base } : null;
}

/** Canonical text for duplicate detection (FR-PRD-03): brand + name + net quantity, lower-case, no punctuation. */
export function productMatchKey(p: { brand?: string | null; name: string; netQuantity?: string | null }): string {
  const q = parseNetQuantity(p.netQuantity);
  const qty = q ? `${q.value}${q.base}` : "";
  const strip = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  // Drop the quantity if it is also written in the name ("Tata Salt 1 kg").
  const name = strip(p.name).replace(/\b\d+(\.\d+)?\s*(g|gm|gms|kg|ml|l|ltr|litre|pcs?)\b/g, "").replace(/\s+/g, " ").trim();
  return [strip(p.brand ?? ""), name, qty].filter(Boolean).join(" ");
}

/** Near-expiry windows a retailer watches (FR-INV-05: default 30 / 15 / 7 days). */
export type ExpiryBucket = "expired" | "7d" | "15d" | "30d" | "later" | "none";
export function expiryBucket(expiry: string | null, now: Date = new Date()): ExpiryBucket {
  if (!expiry) return "none";
  const d = daysUntil(expiry, now);
  return d < 0 ? "expired" : d <= 7 ? "7d" : d <= 15 ? "15d" : d <= 30 ? "30d" : "later";
}
