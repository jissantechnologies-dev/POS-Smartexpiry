import type { Paise } from "./money.js";

export interface GstLineInput {
  /** Price per unit in paise. Inclusive of GST when `taxInclusive` is true (typical MRP retail). */
  unitPrice: Paise;
  qty: number;
  /** GST rate in percent, e.g. 5 or 18. Comes from the HSN rate table, never hard-coded. */
  gstPct: number;
  /** Line discount in paise, applied before tax. */
  discount?: Paise;
  taxInclusive?: boolean;
  /** Seller and place-of-supply state codes ("29" = Karnataka). Equal means CGST+SGST, otherwise IGST. */
  sellerState: string;
  supplyState: string;
}

export interface GstLineResult {
  taxable: Paise;
  cgst: Paise;
  sgst: Paise;
  igst: Paise;
  total: Paise;
}

/** Per-line GST rounded to the paisa. CGST/SGST split evenly; an odd paisa goes to SGST. */
export function computeGstLine(i: GstLineInput): GstLineResult {
  const gross = Math.round(i.unitPrice * i.qty) - (i.discount ?? 0);
  const taxable = i.taxInclusive ? Math.round((gross * 100) / (100 + i.gstPct)) : gross;
  const tax = i.taxInclusive ? gross - taxable : Math.round((taxable * i.gstPct) / 100);
  const intra = i.sellerState === i.supplyState;
  const cgst = intra ? Math.floor(tax / 2) : 0;
  const sgst = intra ? tax - cgst : 0;
  const igst = intra ? 0 : tax;
  return { taxable, cgst, sgst, igst, total: taxable + tax };
}

export interface BillTotals extends GstLineResult {
  roundOff: Paise;
  payable: Paise;
}

/** Sums lines and rounds the payable amount to the nearest rupee (per-tenant setting later). */
export function computeBillTotals(lines: GstLineResult[]): BillTotals {
  const sum = lines.reduce(
    (a, l) => ({
      taxable: a.taxable + l.taxable,
      cgst: a.cgst + l.cgst,
      sgst: a.sgst + l.sgst,
      igst: a.igst + l.igst,
      total: a.total + l.total,
    }),
    { taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 },
  );
  const payable = Math.round(sum.total / 100) * 100;
  return { ...sum, roundOff: payable - sum.total, payable };
}

/** GSTIN = 2-digit state + 10-char PAN + entity code + Z + checksum. Checks format and checksum. */
export function isValidGstin(gstin: string): boolean {
  const g = gstin.trim().toUpperCase();
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) return false;
  const chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = chars.indexOf(g[i]!) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(v / 36) + (v % 36);
  }
  return chars[(36 - (sum % 36)) % 36] === g[14];
}
