/**
 * Inventory and purchasing rules (Phase 5, FR-INV-01..05) shared by the API and the web app.
 */
import { computeGstLine, type GstLineResult } from "./gst.js";
import type { Paise } from "./money.js";

/* ------------------------------------------------------------------ document numbers */

/** Indian financial year (April to March) as "26-27" for a date in it. */
export function financialYear(d: Date = new Date()): string {
  const y = d.getFullYear();
  const start = d.getMonth() >= 3 ? y : y - 1;
  return `${String(start % 100).padStart(2, "0")}-${String((start + 1) % 100).padStart(2, "0")}`;
}

export type DocType = "PO" | "GRN" | "ADJ" | "TRF" | "CNT";

/** e.g. PO/KRM/26-27/00042. The sequence restarts each financial year, per store and type. */
export function docNumber(type: DocType, storeCode: string, fy: string, seq: number): string {
  return `${type}/${storeCode}/${fy}/${String(seq).padStart(5, "0")}`;
}

/* ------------------------------------------------------------------ purchase orders */

export const PO_STATUSES = ["DRAFT", "PENDING_APPROVAL", "APPROVED", "PARTIALLY_RECEIVED", "RECEIVED", "CANCELLED"] as const;
export type PoStatus = (typeof PO_STATUSES)[number];

export const PO_STATUS_LABEL: Record<PoStatus, string> = {
  DRAFT: "Draft", PENDING_APPROVAL: "Waiting for approval", APPROVED: "Approved",
  PARTIALLY_RECEIVED: "Partly received", RECEIVED: "Received", CANCELLED: "Cancelled",
};

/** Which actions each status allows. Receiving needs an approved order. */
export const PO_ACTIONS: Record<PoStatus, readonly ("edit" | "submit" | "approve" | "reject" | "receive" | "cancel" | "close")[]> = {
  DRAFT: ["edit", "submit", "cancel"],
  PENDING_APPROVAL: ["approve", "reject", "cancel"],
  APPROVED: ["receive", "cancel"],
  PARTIALLY_RECEIVED: ["receive", "close"],
  RECEIVED: [],
  CANCELLED: [],
};

/** Status after a receipt, from ordered and received quantities per line. */
export function poStatusAfterReceipt(lines: readonly { qty: number; receivedQty: number }[]): PoStatus {
  return lines.every((l) => l.receivedQty >= l.qty) ? "RECEIVED" : "PARTIALLY_RECEIVED";
}

export interface PurchaseLineInput { qty: number; unitCostPaise: Paise; gstPct: number }

/**
 * Purchase totals. Costs are before GST (as on a supplier's tax invoice); input GST splits into
 * CGST+SGST within the state and IGST across states.
 */
export function purchaseTotals(lines: readonly PurchaseLineInput[], supplierState: string | null, storeState: string) {
  const per: GstLineResult[] = lines.map((l) => computeGstLine({
    unitPrice: l.unitCostPaise, qty: l.qty, gstPct: l.gstPct, taxInclusive: false,
    sellerState: supplierState ?? storeState, supplyState: storeState,
  }));
  const sum = per.reduce((a, l) => ({
    taxable: a.taxable + l.taxable, cgst: a.cgst + l.cgst, sgst: a.sgst + l.sgst, igst: a.igst + l.igst, total: a.total + l.total,
  }), { taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 });
  return { lines: per, ...sum, tax: sum.cgst + sum.sgst + sum.igst };
}

/* ------------------------------------------------------------------ adjustments */

export const ADJUSTMENT_REASONS = ["EXPIRED", "DAMAGED", "PILFERAGE", "COUNT_VARIANCE", "FOUND", "OTHER"] as const;
export type AdjustmentReason = (typeof ADJUSTMENT_REASONS)[number];

export const ADJUSTMENT_REASON_LABEL: Record<AdjustmentReason, string> = {
  EXPIRED: "Expired", DAMAGED: "Damaged", PILFERAGE: "Theft or pilferage", COUNT_VARIANCE: "Count variance",
  FOUND: "Found stock", OTHER: "Other",
};

/** Wastage writes stock off. Expired and damaged goods are wastage; the rest are adjustments. */
export const WASTAGE_REASONS: readonly AdjustmentReason[] = ["EXPIRED", "DAMAGED"];

/** Which direction each reason may move stock. */
export function reasonAllows(reason: AdjustmentReason, qty: number): boolean {
  if (qty === 0) return false;
  if (reason === "FOUND") return qty > 0;
  if (reason === "COUNT_VARIANCE" || reason === "OTHER") return true;
  return qty < 0;
}

/* ------------------------------------------------------------------ alerts */

export const DEFAULT_ALERT_WINDOWS = [30, 15, 7] as const;

/**
 * The near-expiry window a batch is in: the smallest configured window that still covers
 * its days left. Null when expired (a separate alert) or outside every window.
 */
export function alertWindowFor(daysLeft: number, windows: readonly number[] = DEFAULT_ALERT_WINDOWS): number | null {
  if (daysLeft < 0) return null;
  const covering = windows.filter((w) => daysLeft <= w).sort((a, b) => a - b);
  return covering[0] ?? null;
}

export type AlertType = "LOW_STOCK" | "NEAR_EXPIRY" | "EXPIRED_ON_HAND";
export const ALERT_TYPE_LABEL: Record<AlertType, string> = {
  LOW_STOCK: "Low stock", NEAR_EXPIRY: "Near expiry", EXPIRED_ON_HAND: "Expired stock on hand",
};
