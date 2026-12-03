import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  classifyCode, computeSale, invoiceNumber, placeOfSupply, type PaymentInput, type PaymentMethod, type SaleLineInput,
} from "@smartexpiry/shared";
import { ApiError, api, get, patch, post, type SessionPayload } from "./api";
import { idbGet, idbSet, idbUpdate } from "./idb";
import type { Uom } from "./catalogue";

/* ================================================================ shapes */

export interface TillPairing { terminalId: string; deviceToken: string; storeId: string; storeCode: string; code: string; name: string }
export interface TerminalRow { id: string; code: string; name: string; isActive: boolean; paired: boolean; pairedAt: string | null; lastSeenAt: string | null; store: { id: string; code: string; name: string } }
export interface TillSession {
  terminal: { id: string; code: string; name: string };
  store: { id: string; code: string; name: string; address: string | null; city: string; pincode: string | null; stateCode: string; gstin: string | null };
  seller: { legalName: string };
  shift: { id: string; cashierId: string; cashier: string | null; openedAt: string; openingFloatPaise: number } | null;
  blocks: { startNo: number; endNo: number }[];
  lastSyncedNo: number;
  offlineHours: number;
  me: { id: string; name: string; hasPin: boolean; canRefund: boolean };
}
export interface SnapBatch { batchId: string; batchNo: string; expiryDate: string | null; qty: number }
export interface SnapItem {
  listingId: string; name: string; brand: string | null; uom: Uom; gtin: string | null; sku: string | null; plu: string | null; aliases: string[];
  hsnCode: string | null; mrpPaise: number | null; sellPaise: number; gstPct: number; batches: SnapBatch[];
}
export interface Snapshot { storeId: string; asOf: string; today: string; items: SnapItem[] }

export interface SaleBody {
  id: string; terminalId: string; shiftId: string; invoiceNo: string; billedAt: string; customerMobile?: string; buyerGstin?: string; buyerName?: string;
  billDiscountPaise?: number; lines: (SaleLineInput & { tenantProductId: string; batchId?: string })[]; payments: PaymentInput[]; clientTotalPaise: number;
}
export interface SaleResult { id: string; invoiceNo: string; status: "created" | "replayed" | "rejected"; totalPaise?: number; changePaise?: number; issues?: { code: string; message: string }[]; code?: string; detail?: string }

/** The invoice as the API returns it, and as the till builds it offline. */
export interface InvoiceDoc {
  id: string; invoiceNo: string; billedAt: string; offline: boolean; kind: "B2B" | "B2C";
  seller: { legalName: string; storeName: string; storeCode: string; address: string | null; city: string; pincode: string | null; stateCode: string; gstin: string | null };
  buyer: { gstin: string | null; name: string | null; mobile: string | null };
  supplyState: string; terminal: string | null; cashier: string | null; source?: "POS" | "IMPORT";
  lines: {
    id: string; lineNo: number; name: string; hsnCode: string | null; uom: Uom; qty: number; returnedQty: number; mrpPaise: number | null; unitPaise: number;
    discountPaise: number; gstPct: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; totalPaise: number;
    batches: { batchNo: string; expiryDate: string | null; qty: number }[];
  }[];
  totals: { grossPaise: number; discountPaise: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; roundOffPaise: number; totalPaise: number };
  payments: { method: PaymentMethod; amountPaise: number; tenderedPaise: number | null; reference: string | null }[];
  changePaise: number;
  returns: {
    id: string; number: string; createdAt: string; reason: string; totalPaise: number; roundOffPaise: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number;
    refund: { method: PaymentMethod; amountPaise: number }[];
    lines: { saleLineId: string; qty: number; restock: boolean; totalPaise: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number }[];
  }[];
  issues: { id: string; code: string; message: string; resolvedAt: string | null; resolution: string | null }[];
  ebillToken?: string;
  /** Set on the till until the bill reaches the server. */
  pending?: boolean;
}
export interface SaleRow {
  id: string; invoiceNo: string; billedAt: string; store: { id: string; code: string }; terminal: string | null; source: "POS" | "IMPORT"; totalPaise: number; customerMobile: string | null;
  b2b: boolean; offline: boolean; lines: number; returns: number; openIssues: number; methods: PaymentMethod[]; cashier: string | null;
}
export interface ShiftReport {
  id: string; status: "OPEN" | "CLOSED"; store: { id: string; code: string; name: string }; terminal: { code: string; name: string }; openedAt: string; closedAt: string | null;
  note: string | null; cashierId: string; cashier: string | null; closedBy: string | null; openingFloatPaise: number; bills: number; offlineBills: number; salesPaise: number;
  discountPaise: number; returns: number; refundsPaise: number; tenders: { method: PaymentMethod; takenPaise: number; refundedPaise: number }[];
  expectedCashPaise: number; countedCashPaise: number | null; variancePaise: number | null;
}
export interface ShiftRow { id: string; status: "OPEN" | "CLOSED"; store: { id: string; code: string }; terminal: string; cashier: string | null; openedAt: string; closedAt: string | null; bills: number; salesPaise: number; variancePaise: number | null }
export interface SyncIssueRow { id: string; code: string; message: string; detail: Record<string, unknown>; createdAt: string; resolvedAt: string | null; resolution: string | null; sale: { id: string; invoiceNo: string; billedAt: string; offline: boolean; store: string } }
export interface CustomerRow { mobile: string; visits: number; spentPaise: number; firstVisit: string; lastVisit: string; linked: boolean; linkedVia: "APP" | "POS_OTP" | "QR" | null; linkedAt: string | null; name: string | null }
export interface ReturnResult { id: string; number: string; invoiceNo: string; totalPaise: number; roundOffPaise: number; approvedBy: string | null; wastage: { number: string; valuePaise: number } | null }

/* ================================================================ pairing (this browser is a till) */

const PAIRING = "se_till";
export const readPairing = (): TillPairing | null => { try { return JSON.parse(localStorage.getItem(PAIRING) ?? "null"); } catch { return null; } };
export const savePairing = (p: TillPairing | null) => (p ? localStorage.setItem(PAIRING, JSON.stringify(p)) : localStorage.removeItem(PAIRING));

export const terminalHeaders = (p: TillPairing | null) => (p ? { "x-terminal-token": p.deviceToken } : undefined);

/** True when a request failed because the network is down, not because the server said no. */
export const isNetworkError = (e: unknown) => !(e instanceof ApiError) || e.status >= 500 || e.status === 0;

export const tillStaff = (p: TillPairing) =>
  api<{ terminal: { id: string; code: string; name: string; store: { code: string; name: string } }; staff: { id: string; name: string; role: string }[] }>("/pos/terminal/staff", { headers: terminalHeaders(p) });
export const pinSignIn = (p: TillPairing, userId: string, pin: string) =>
  api<SessionPayload>("/auth/pin", { method: "POST", json: { userId, pin }, headers: terminalHeaders(p) });

/* ================================================================ local till state */

const K = {
  session: (t: string) => `session:${t}`, snapshot: (t: string) => `snapshot:${t}`, next: (t: string) => `next:${t}`,
  queue: (t: string) => `queue:${t}`, failed: (t: string) => `failed:${t}`, held: (t: string) => `held:${t}`, recent: (t: string) => `recent:${t}`,
};

export interface QueuedSale { body: SaleBody; doc: InvoiceDoc }
export interface FailedSale extends QueuedSale { code: string; detail: string }
export interface HeldBill { id: string; heldAt: string; label: string; cart: unknown }

export const till = {
  session: (t: string) => idbGet<TillSession>(K.session(t)),
  saveSession: (t: string, s: TillSession) => idbSet(K.session(t), s),
  snapshot: (t: string) => idbGet<Snapshot>(K.snapshot(t)),
  saveSnapshot: (t: string, s: Snapshot) => idbSet(K.snapshot(t), s),
  queue: async (t: string) => (await idbGet<QueuedSale[]>(K.queue(t))) ?? [],
  failed: async (t: string) => (await idbGet<FailedSale[]>(K.failed(t))) ?? [],
  held: async (t: string) => (await idbGet<HeldBill[]>(K.held(t))) ?? [],
  recent: async (t: string) => (await idbGet<InvoiceDoc[]>(K.recent(t))) ?? [],
  hold: (t: string, h: HeldBill) => idbUpdate<HeldBill[]>(K.held(t), (v) => [h, ...(v ?? [])].slice(0, 20)),
  unhold: (t: string, id: string) => idbUpdate<HeldBill[]>(K.held(t), (v) => (v ?? []).filter((x) => x.id !== id)),
  remember: (t: string, d: InvoiceDoc) => idbUpdate<InvoiceDoc[]>(K.recent(t), (v) => [d, ...(v ?? []).filter((x) => x.id !== d.id)].slice(0, 30)),
  enqueue: (t: string, q: QueuedSale) => idbUpdate<QueuedSale[]>(K.queue(t), (v) => [...(v ?? []).filter((x) => x.body.id !== q.body.id), q]),
  discardFailed: (t: string, id: string) => idbUpdate<FailedSale[]>(K.failed(t), (v) => (v ?? []).filter((x) => x.body.id !== id)),
};

/** Next invoice number from the till's reserved blocks; null when it has run out. */
export async function nextInvoiceNo(s: TillSession, storeCode: string): Promise<string | null> {
  const stored = (await idbGet<number>(K.next(s.terminal.id))) ?? 0;
  let n = Math.max(stored, s.lastSyncedNo + 1);
  const block = s.blocks.find((b) => b.endNo >= n);
  if (!block) return null;
  n = Math.max(n, block.startNo);
  return invoiceNumber(storeCode, s.terminal.code, n);
}
/** Marks a number as used (after the bill is saved or queued). */
export const consumeInvoiceNo = (terminalId: string, invoiceNo: string) =>
  idbUpdate<number>(K.next(terminalId), (v) => Math.max(v ?? 0, Number(invoiceNo.slice(-6)) + 1));

/** Numbers left in the till's blocks. */
export async function numbersLeft(s: TillSession): Promise<number> {
  const next = Math.max((await idbGet<number>(K.next(s.terminal.id))) ?? 0, s.lastSyncedNo + 1);
  return s.blocks.reduce((a, b) => a + Math.max(0, b.endNo - Math.max(b.startNo, next) + 1), 0);
}

/** Loads the till from the server, falling back to what was cached last time. */
export async function loadTill(terminalId: string, storeId: string): Promise<{ session: TillSession; snapshot: Snapshot; online: boolean }> {
  try {
    let session = await get<TillSession>(`/pos/terminals/${terminalId}/session`);
    if ((await numbersLeft(session)) < 200) {
      const r = await post<{ blocks: TillSession["blocks"]; lastSyncedNo: number }>(`/pos/terminals/${terminalId}/blocks`);
      session = { ...session, ...r };
    }
    const snapshot = await get<Snapshot>(`/pos/snapshot?storeId=${storeId}`);
    await Promise.all([till.saveSession(terminalId, session), till.saveSnapshot(terminalId, snapshot)]);
    return { session, snapshot, online: true };
  } catch (e) {
    if (!isNetworkError(e)) throw e;
    const [session, snapshot] = await Promise.all([till.session(terminalId), till.snapshot(terminalId)]);
    if (!session || !snapshot) throw new Error("This till has never been online, so it has no catalogue yet. Connect it once to start billing.");
    return { session, snapshot, online: false };
  }
}

/**
 * Uploads queued offline bills. Bills the server took (or had already) leave the queue; bills it
 * refused move to the failed list for a manager to look at.
 */
export async function syncQueue(terminalId: string): Promise<{ sent: number; failed: number; left: number }> {
  const queue = await till.queue(terminalId);
  if (!queue.length) return { sent: 0, failed: 0, left: 0 };
  const batch = queue.slice(0, 50);
  const { results } = await post<{ results: SaleResult[] }>("/pos/sync", { sales: batch.map((q) => q.body) });
  const done = new Set(results.filter((r) => r.status !== "rejected").map((r) => r.id));
  const rejected = results.filter((r) => r.status === "rejected");
  if (rejected.length) {
    await idbUpdate<FailedSale[]>(K.failed(terminalId), (v) => [...(v ?? []), ...rejected.map((r) => ({ ...batch.find((q) => q.body.id === r.id)!, code: r.code ?? "REJECTED", detail: r.detail ?? "" }))]);
  }
  const gone = new Set([...done, ...rejected.map((r) => r.id)]);
  const left = await idbUpdate<QueuedSale[]>(K.queue(terminalId), (v) => (v ?? []).filter((q) => !gone.has(q.body.id)));
  for (const q of batch) if (done.has(q.body.id)) await till.remember(terminalId, { ...q.doc, pending: false });
  return { sent: done.size, failed: rejected.length, left: left.length };
}

/* ================================================================ scanning and the cart */

export interface CartLine {
  key: string; item: SnapItem; qty: number; discountPaise: number;
  /** A batch read from a GS1 label; otherwise FEFO decides at the server. */
  batchId?: string;
}

const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
export const isExpired = (b: SnapBatch, today = istToday()) => b.expiryDate !== null && b.expiryDate < today;
export const sellable = (i: SnapItem, today = istToday()) => i.batches.filter((b) => b.qty > 0 && !isExpired(b, today));
export const stockOf = (i: SnapItem) => Math.round(sellable(i).reduce((a, b) => a + b.qty, 0) * 1000) / 1000;

export type ScanResult =
  | { kind: "add"; item: SnapItem; qty?: number; batchId?: string; note?: string }
  | { kind: "blocked"; message: string }
  | { kind: "search"; matches: SnapItem[] };

/** Turns whatever the scanner (or keyboard) produced into an item, locally, in well under 150 ms. */
export function resolveScan(snap: Snapshot, raw: string): ScanResult {
  const text = raw.trim();
  if (!text) return { kind: "search", matches: [] };
  const code = classifyCode(text);
  const byGtin = (g: string) => snap.items.find((i) => i.gtin === g);
  if (code.kind === "gtin") { const i = byGtin(code.gtin); if (i) return { kind: "add", item: i }; }
  if (code.kind === "gs1" && code.gtin) {
    const i = byGtin(code.gtin);
    if (i) {
      const b = code.data.batch ? i.batches.find((x) => x.batchNo.toUpperCase() === code.data.batch!.toUpperCase()) : undefined;
      if (code.data.expiry && code.data.expiry < istToday()) return { kind: "blocked", message: `${i.name} (batch ${code.data.batch ?? "?"}) expired on ${code.data.expiry}. Take it off the shelf; it can't be sold.` };
      return { kind: "add", item: i, batchId: b?.batchId, note: code.data.batch && !b ? `Batch ${code.data.batch} isn't in stock records; the earliest batch will be used.` : undefined };
    }
  }
  if (code.kind === "scale") {
    const i = snap.items.find((x) => x.plu && x.plu.padStart(5, "0") === code.label.plu);
    if (i) {
      const qty = code.label.kind === "weight" ? code.label.weightKg : Math.round((code.label.pricePaise / i.sellPaise) * 1000) / 1000;
      return { kind: "add", item: i, qty };
    }
  }
  if (code.kind === "store" || code.kind === "gtin") {
    const c = (code.kind === "store" ? code.code : text).toUpperCase();
    const i = snap.items.find((x) => x.sku?.toUpperCase() === c || x.plu === c || x.aliases.some((a) => a.toUpperCase() === c));
    if (i) return { kind: "add", item: i };
  }
  const q = text.toLowerCase();
  const matches = snap.items.filter((i) => i.name.toLowerCase().includes(q) || i.brand?.toLowerCase().includes(q) || i.sku?.toLowerCase() === q).slice(0, 8);
  return { kind: "search", matches };
}

/** The bill as the shared GST code computes it: identical to what the server will compute. */
export function priceCart(cart: CartLine[], storeState: string, buyerGstin: string | undefined, billDiscountPaise: number) {
  const supplyState = placeOfSupply(storeState, buyerGstin);
  return { supplyState, ...computeSale(cart.map((l) => ({ unitPaise: l.item.sellPaise, qty: l.qty, gstPct: l.item.gstPct, discountPaise: l.discountPaise })), { billDiscountPaise, sellerState: storeState, supplyState }) };
}

/** FEFO on the till's copy of stock, for the printed invoice and to keep the local count right. */
export function takeLocally(snap: Snapshot, line: CartLine): { batchNo: string; expiryDate: string | null; qty: number }[] {
  const item = snap.items.find((i) => i.listingId === line.item.listingId);
  if (!item) return [];
  const order = [...item.batches].filter((b) => b.qty > 0 && (b.batchId === line.batchId || !isExpired(b)))
    .sort((a, b) => Number(b.batchId === line.batchId) - Number(a.batchId === line.batchId) || (a.expiryDate ?? "9999").localeCompare(b.expiryDate ?? "9999"));
  let left = line.qty;
  const out = [];
  for (const b of order) {
    if (left <= 0) break;
    const take = Math.round(Math.min(left, b.qty) * 1000) / 1000;
    b.qty = Math.round((b.qty - take) * 1000) / 1000;
    left = Math.round((left - take) * 1000) / 1000;
    out.push({ batchNo: b.batchNo, expiryDate: b.expiryDate, qty: take });
  }
  return out;
}

/* ================================================================ server data (managers and the till) */

const qs = (o: Record<string, string | undefined>) => new URLSearchParams(Object.entries(o).filter(([, v]) => v) as [string, string][]).toString();
function useInvalidating<V, R>(fn: (v: V) => Promise<R>, ...keys: string[][]) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => Promise.all(keys.map((k) => qc.invalidateQueries({ queryKey: k }))) });
}

export const useTerminals = (storeId?: string) => useQuery({ queryKey: ["pos", "terminals", storeId], queryFn: () => get<TerminalRow[]>(`/pos/terminals?${qs({ storeId })}`) });
export const useCreateTerminal = () => useInvalidating((v: { storeId: string; name: string }) => post<{ terminal: TerminalRow; deviceToken: string }>("/pos/terminals", v), ["pos", "terminals"]);
export const usePairTerminal = () => useInvalidating((id: string) => post<{ terminal: TerminalRow; deviceToken: string }>(`/pos/terminals/${id}/pair`), ["pos", "terminals"]);
export const useUpdateTerminal = () => useInvalidating(({ id, ...b }: { id: string; name?: string; isActive?: boolean }) => patch<TerminalRow>(`/pos/terminals/${id}`, b), ["pos", "terminals"]);

export const useSales = (f: { storeId?: string; q?: string; from?: string; to?: string; shiftId?: string }) =>
  useQuery({ queryKey: ["sales", "list", f], queryFn: () => get<SaleRow[]>(`/sales?${qs(f)}`) });
export const useSale = (id: string | null) => useQuery({ queryKey: ["sales", "one", id], enabled: !!id, queryFn: () => get<InvoiceDoc>(`/sales/${id}`) });
export const useEbill = () => useMutation({ mutationFn: ({ id, mobile }: { id: string; mobile?: string }) => post<{ sent: boolean; to: string; link: string }>(`/sales/${id}/ebill`, mobile ? { mobile } : {}) });
export const useReturn = () => useInvalidating((v: Record<string, unknown>) => post<ReturnResult>("/pos/returns", v), ["sales"], ["pos", "shifts"], ["inventory"], ["catalogue"]);
export const useCustomers = (storeId?: string) => useQuery({ queryKey: ["sales", "customers", storeId], queryFn: () => get<CustomerRow[]>(`/sales/customers?${qs({ storeId })}`) });

export const useShifts = (f: { storeId?: string; status?: string }) => useQuery({ queryKey: ["pos", "shifts", f], queryFn: () => get<ShiftRow[]>(`/pos/shifts?${qs(f)}`) });
export const useShift = (id: string | null) => useQuery({ queryKey: ["pos", "shift", id], enabled: !!id, queryFn: () => get<ShiftReport>(`/pos/shifts/${id}`) });
export const useCloseShift = () => useInvalidating(({ id, ...b }: { id: string; countedCashPaise: number; note?: string }) => post<ShiftReport>(`/pos/shifts/${id}/close`, b), ["pos"]);

export const useSyncIssues = (status: "open" | "all") => useQuery({ queryKey: ["pos", "issues", status], queryFn: () => get<SyncIssueRow[]>(`/pos/sync-issues?${qs({ status })}`) });
export const useResolveIssue = () => useInvalidating(({ id, resolution }: { id: string; resolution: string }) => post(`/pos/sync-issues/${id}/resolve`, { resolution }), ["pos", "issues"], ["sales"]);
export const useSetPin = () => useMutation({ mutationFn: (v: { pin: string; password: string }) => api("/pos/pin", { method: "PUT", json: v }) });

/** `linked`: the shopper agreed to link this shop's bills to their SmartExpiry household. Otherwise the till can't tell whether they use the app. */
export const lookupCustomer = (mobile: string) => get<{ mobile: string; linked: boolean; name: string | null; visits: number; lastVisit: string | null }>(`/pos/customers/lookup?${qs({ mobile })}`);
/** FR-POS-08 consent at the till: a code goes to the shopper, who reads it out if they agree. */
export const sendConsentCode = (mobile: string) => post<{ sent: boolean; expiresInSec: number; devCode?: string }>("/pos/consents/code", { mobile });
export const confirmConsent = (mobile: string, code: string, storeId?: string) => post<{ mobile: string; linked: boolean; name: string | null }>("/pos/consents", { mobile, code, storeId });
export const fetchPublicBill = (token: string) => get<InvoiceDoc>(`/public/bills/${encodeURIComponent(token)}`);
