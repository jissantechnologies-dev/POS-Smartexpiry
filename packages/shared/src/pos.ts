import { computeBillTotals, computeGstLine, type BillTotals, type GstLineResult } from "./gst.js";
import type { Paise } from "./money.js";

/**
 * Retail POS (Phase 6, FR-POS-01..08). Shared by the web POS, which must bill offline,
 * and the API, which recomputes every bill it receives, so both arrive at the same paise.
 */

/* ------------------------------------------------------------------ bill maths */

export interface SaleLineInput {
  /** Selling price per unit (per kg/l for loose items), GST included, as on the shelf. */
  unitPaise: Paise;
  qty: number;
  gstPct: number;
  /** Line discount in paise (FR-POS-01). */
  discountPaise?: Paise;
}

export interface SaleLineResult extends GstLineResult {
  /** Line discount plus this line's share of the bill discount. */
  discount: Paise;
  gross: Paise;
}

export interface SaleTotals extends BillTotals {
  gross: Paise;
  discount: Paise;
}

/** Place of supply: the buyer's state from their GSTIN for B2B bills, else the store's state. */
export function placeOfSupply(storeState: string, buyerGstin?: string | null): string {
  const g = buyerGstin?.trim();
  return g && /^\d{2}/.test(g) ? g.slice(0, 2) : storeState;
}

/**
 * Prices are tax-inclusive (MRP retail). A bill discount is spread over the lines in
 * proportion to their value after line discounts, largest remainder first, so the shares add
 * up exactly and GST is charged on the discounted value of each line.
 */
export function computeSale(
  lines: readonly SaleLineInput[],
  opts: { billDiscountPaise?: Paise; sellerState: string; supplyState: string },
): { lines: SaleLineResult[]; totals: SaleTotals } {
  const gross = lines.map((l) => Math.round(l.unitPaise * l.qty));
  const after = lines.map((l, i) => gross[i]! - (l.discountPaise ?? 0));
  const base = after.reduce((a, b) => a + Math.max(0, b), 0);
  const bill = Math.min(opts.billDiscountPaise ?? 0, base);
  const share = after.map(() => 0);
  if (bill > 0 && base > 0) {
    const exact = after.map((v) => (Math.max(0, v) * bill) / base);
    exact.forEach((x, i) => { share[i] = Math.floor(x); });
    let left = bill - share.reduce((a, b) => a + b, 0);
    const order = exact.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    for (const [, i] of order) { if (left <= 0) break; share[i]! += 1; left -= 1; }
  }
  const out = lines.map((l, i): SaleLineResult => {
    const discount = (l.discountPaise ?? 0) + share[i]!;
    const r = computeGstLine({
      unitPrice: l.unitPaise, qty: l.qty, gstPct: l.gstPct, discount, taxInclusive: true,
      sellerState: opts.sellerState, supplyState: opts.supplyState,
    });
    return { ...r, discount, gross: gross[i]! };
  });
  const t = computeBillTotals(out);
  return {
    lines: out,
    totals: { ...t, gross: gross.reduce((a, b) => a + b, 0), discount: out.reduce((a, l) => a + l.discount, 0) },
  };
}

/** Why a line can't be billed as entered. */
export function saleLineProblem(l: SaleLineInput, uom: "PCS" | "KG" | "L"): string | null {
  if (!(l.qty > 0)) return "Enter a quantity.";
  if (uom === "PCS" && !Number.isInteger(l.qty)) return "Sold in whole pieces.";
  if ((l.discountPaise ?? 0) < 0) return "A discount can't be negative.";
  if ((l.discountPaise ?? 0) > Math.round(l.unitPaise * l.qty)) return "The discount is more than the line.";
  return null;
}

/* ------------------------------------------------------------------ payments (FR-POS-03) */

export const PAYMENT_METHODS = ["CASH", "UPI", "CARD"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_LABEL: Record<PaymentMethod, string> = { CASH: "Cash", UPI: "UPI", CARD: "Card" };

export interface PaymentInput {
  method: PaymentMethod;
  /** What this tender pays towards the bill. */
  amountPaise: Paise;
  /** Cash handed over; the difference is change. */
  tenderedPaise?: Paise;
  /** UPI: UTR / reference number. */
  reference?: string;
  /** Card: last 4 digits and the terminal's approval code. */
  cardLast4?: string;
  approvalCode?: string;
}

/** Checks tenders against the amount payable. Returns the change due in cash. */
export function checkPayments(payable: Paise, payments: readonly PaymentInput[]): { errors: { index: number; field: string; message: string }[]; changePaise: Paise } {
  const errors: { index: number; field: string; message: string }[] = [];
  let change = 0;
  payments.forEach((p, i) => {
    if (!(p.amountPaise > 0) || !Number.isInteger(p.amountPaise)) errors.push({ index: i, field: "amountPaise", message: "Enter an amount." });
    if (p.method === "UPI" && !/^[A-Za-z0-9]{6,30}$/.test(p.reference ?? "")) errors.push({ index: i, field: "reference", message: "Enter the UPI reference (UTR) from the customer's phone." });
    if (p.method === "CARD") {
      if (!/^\d{4}$/.test(p.cardLast4 ?? "")) errors.push({ index: i, field: "cardLast4", message: "Enter the card's last 4 digits." });
      if (!/^[A-Za-z0-9]{4,12}$/.test(p.approvalCode ?? "")) errors.push({ index: i, field: "approvalCode", message: "Enter the approval code from the card slip." });
    }
    if (p.method === "CASH" && p.tenderedPaise !== undefined) {
      if (p.tenderedPaise < p.amountPaise) errors.push({ index: i, field: "tenderedPaise", message: "Cash received is less than the amount." });
      else change += p.tenderedPaise - p.amountPaise;
    }
  });
  if (payments.filter((p) => p.method === "CASH").length > 1) errors.push({ index: -1, field: "payments", message: "Take cash as one tender." });
  const paid = payments.reduce((a, p) => a + (p.amountPaise > 0 ? p.amountPaise : 0), 0);
  if (paid !== payable) errors.push({ index: -1, field: "payments", message: paid < payable ? `₹${((payable - paid) / 100).toFixed(2)} still to collect.` : "The tenders add up to more than the bill." });
  return { errors, changePaise: change };
}

/* ------------------------------------------------------------------ numbering (FR-POS-07) */

/**
 * Invoice numbers come from blocks reserved per terminal, so offline tills never collide:
 * KRM-T1-000501. At most 16 characters, unique for good (so also within a financial year),
 * as GST rule 46 requires.
 */
export const INVOICE_BLOCK_SIZE = 500;
export const invoiceNumber = (storeCode: string, terminalCode: string, n: number) => `${storeCode}-${terminalCode}-${String(n).padStart(6, "0")}`;

export function parseInvoiceNumber(no: string): { storeCode: string; terminalCode: string; n: number } | null {
  const m = /^([A-Z0-9]{2,6})-(T[1-9A-Z])-(\d{6})$/.exec(no);
  return m ? { storeCode: m[1]!, terminalCode: m[2]!, n: Number(m[3]) } : null;
}

/** Credit notes are numbered per store and are issued online only: KRM-CN-000001. */
export const creditNoteNumber = (storeCode: string, n: number) => `${storeCode}-CN-${String(n).padStart(6, "0")}`;

/* ------------------------------------------------------------------ returns (FR-POS-05) */

export interface ReturnableLine { qty: number; taxable: Paise; cgst: Paise; sgst: Paise; igst: Paise; total: Paise }

/**
 * Credit for returning `qty` of a line: pro rata on what was charged. Returning the last of a
 * line credits exactly what is left, so a line can never be refunded more than it cost.
 */
export function returnAmounts(line: ReturnableLine, alreadyReturned: ReturnableLine, qty: number): Omit<ReturnableLine, "qty"> {
  const left = Math.round((line.qty - alreadyReturned.qty) * 1000) / 1000;
  if (qty <= 0 || qty > left + 1e-9) throw new Error("Return quantity out of range");
  const keys = ["taxable", "cgst", "sgst", "igst"] as const;
  const out = { taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 };
  for (const k of keys) {
    const remaining = line[k] - alreadyReturned[k];
    out[k] = Math.abs(qty - left) < 1e-9 ? remaining : Math.min(remaining, Math.round((line[k] * qty) / line.qty));
  }
  out.total = out.taxable + out.cgst + out.sgst + out.igst;
  return out;
}

/* ------------------------------------------------------------------ shifts (FR-POS-06) */

/** Cash that should be in the drawer: float + cash taken − cash refunded. */
export const expectedCash = (floatPaise: Paise, cashIn: Paise, cashRefunded: Paise) => floatPaise + cashIn - cashRefunded;

/** A 4–6 digit PIN that isn't trivially guessable. */
export function pinProblem(pin: string): string | null {
  if (!/^\d{4,6}$/.test(pin)) return "Use 4 to 6 digits.";
  if (/^(\d)\1+$/.test(pin)) return "Don't use the same digit throughout.";
  if ("0123456789".includes(pin) || "9876543210".includes(pin)) return "Don't use a run of digits like 1234.";
  return null;
}

/* ------------------------------------------------------------------ sync (FR-POS-07, UC-04) */

/** Problems found when a bill reaches the server. The bill is kept; a manager reviews these. */
export const SYNC_ISSUE_LABEL = {
  STOCK_SHORT: "Sold more than the system had",
  EXPIRED_SOLD: "Expired batch sold",
  PRICE_CHANGED: "Price changed since the till's catalogue",
  GST_RATE_CHANGED: "GST rate differs from today's rate",
  PAYMENT_MISMATCH: "Payments don't match the total",
  TOTAL_MISMATCH: "Till total differs from the server's",
  SHIFT_CLOSED: "Shift was closed before this bill synced",
  PRODUCT_INACTIVE: "Item was deactivated",
} as const;
export type SyncIssueCode = keyof typeof SYNC_ISSUE_LABEL;

/** How long a till may bill without reaching the server (tenant setting, FR-TEN-04). */
export const DEFAULT_OFFLINE_HOURS = 72;

/** Terminal codes are "T" plus one character (T1..T9, TA..TZ), keeping invoice numbers within 16 characters. */
export function terminalCode(index: number): string | null {
  const chars = "123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  return index >= 0 && index < chars.length ? `T${chars[index]}` : null;
}
