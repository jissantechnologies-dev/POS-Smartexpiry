import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AdjustmentReason, AlertType, PoStatus } from "@smartexpiry/shared";
import { get, patch, post } from "./api";
import type { Uom } from "./catalogue";

/** Phase 5 API: suppliers, purchasing, stock operations, alerts. */

export interface Supplier {
  id: string; name: string; gstin: string | null; stateCode: string | null; contactName: string | null; phone: string | null;
  email: string | null; address: string | null; paymentTermsDays: number; isActive: boolean;
}
type StoreRef = { id: string; code: string; name?: string };

export interface PoRow { id: string; number: string; status: PoStatus; expectedDate: string | null; totalPaise: number; lines: number; store: StoreRef; supplier: { id: string; name: string }; createdAt: string }
export interface PoLine { id: string; tenantProductId: string; product: { name: string; uom: Uom; gtin: string | null }; qty: number; receivedQty: number; unitCostPaise: number; gstPct: number }
export interface PoDetail {
  id: string; number: string; status: PoStatus; expectedDate: string | null; notes: string | null; store: StoreRef & { stateCode: string };
  supplier: { id: string; name: string; gstin: string | null; stateCode: string | null };
  taxablePaise: number; taxPaise: number; totalPaise: number; createdAt: string; approvedAt: string | null; closedReason: string | null;
  actions: string[]; lines: PoLine[]; receipts: { id: string; number: string; createdAt: string; totalPaise: number }[];
}
export interface GrnRow { id: string; number: string; createdAt: string; supplierInvoiceNo: string | null; totalPaise: number; lines: number; store: StoreRef; supplier: { id: string; name: string }; poNumber: string | null }
export interface LineWarning { line: number; code: string; message: string }

export interface OnHand {
  batchId: string; locationId: string; qty: number; product: string; uom: Uom; listingId: string; batchNo: string; expiryDate: string | null;
  unitCostPaise: number; store: StoreRef; location: { id: string; name: string; kind: string };
}
export interface AdjustmentRow {
  id: string; number: string; kind: "ADJUSTMENT" | "WASTAGE" | "COUNT"; reason: AdjustmentReason; note: string | null; valuePaise: number; createdAt: string;
  store: StoreRef; by: string | null; lines: { product: string; uom: Uom; batchNo: string; expiryDate: string | null; location: string; qty: number; unitCostPaise: number }[];
}
export interface TransferRow {
  id: string; number: string; status: "DISPATCHED" | "RECEIVED"; note: string | null; dispatchedAt: string; receivedAt: string | null;
  from: { store: StoreRef; location: string }; to: { store: StoreRef; location: string }; canReceive: boolean;
  lines: { batchId: string; product: string; uom: Uom; batchNo: string; expiryDate: string | null; qty: number; receivedQty: number | null }[];
}
export interface CountRow { id: string; number: string; status: "OPEN" | "POSTED" | "CANCELLED"; startedAt: string; postedAt: string | null; store: StoreRef; location: string; lines: number; counted: number }
export interface CountDetail {
  id: string; number: string; status: CountRow["status"]; startedAt: string; store: StoreRef; location: { id: string; name: string };
  lines: { batchId: string; product: string; uom: Uom; gtin: string | null; batchNo: string; expiryDate: string | null; expectedQty: number; countedQty: number | null }[];
}
export interface AlertItem {
  id: string; type: AlertType; storeId: string | null; title: string; status: "OPEN" | "ACKNOWLEDGED" | "RESOLVED"; createdAt: string;
  tenantProductId: string | null; batchId: string | null; detail: { qty?: number; reorderLevel?: number; daysLeft?: number; expiryDate?: string; batchNo?: string; window?: number; uom?: Uom };
}

const qs = (o: Record<string, string | undefined>) => new URLSearchParams(Object.entries(o).filter(([, v]) => v) as [string, string][]).toString();

function useInvalidating<V, R>(fn: (v: V) => Promise<R>, ...keys: string[][]) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => Promise.all(keys.map((k) => qc.invalidateQueries({ queryKey: k }))) });
}
// Anything that moves stock refreshes stock views, alerts and the catalogue.
const STOCK = [["inventory"], ["catalogue"], ["alerts"]];

export const useSuppliers = (enabled = true) => useQuery({ queryKey: ["inventory", "suppliers"], enabled, queryFn: () => get<Supplier[]>("/suppliers") });
export const useSaveSupplier = () =>
  useInvalidating(({ id, ...b }: { id?: string } & Record<string, unknown>) => (id ? patch<Supplier>(`/suppliers/${id}`, b) : post<Supplier>("/suppliers", b)), ["inventory", "suppliers"]);

export const usePurchaseOrders = (status: string) =>
  useQuery({ queryKey: ["inventory", "pos", status], queryFn: () => get<PoRow[]>(`/purchase-orders?${qs({ status })}`) });
export const usePurchaseOrder = (id: string | null) =>
  useQuery({ queryKey: ["inventory", "po", id], enabled: !!id, queryFn: () => get<PoDetail>(`/purchase-orders/${id}`) });
export const useCreatePo = () => useInvalidating((v: Record<string, unknown>) => post<{ id: string; number: string }>("/purchase-orders", v), ["inventory"]);
export const useUpdatePo = () => useInvalidating(({ id, ...b }: { id: string } & Record<string, unknown>) => patch(`/purchase-orders/${id}`, b), ["inventory"]);
export const usePoAction = () =>
  useInvalidating(({ id, ...b }: { id: string; action: string; reason?: string }) => post<{ status: PoStatus }>(`/purchase-orders/${id}/actions`, b), ["inventory"]);

export const useGoodsReceipts = () => useQuery({ queryKey: ["inventory", "grns"], queryFn: () => get<GrnRow[]>("/goods-receipts") });
export const useReceive = () =>
  useInvalidating((v: Record<string, unknown>) => post<{ id: string; number: string; poStatus: PoStatus | null }>("/goods-receipts", v), ...STOCK);

export const useOnHand = (storeId: string, q: string) =>
  useQuery({ queryKey: ["inventory", "on-hand", storeId, q], queryFn: () => get<OnHand[]>(`/stock/on-hand?${qs({ storeId, q })}`) });
export const useAdjustments = () => useQuery({ queryKey: ["inventory", "adjustments"], queryFn: () => get<AdjustmentRow[]>("/stock-adjustments") });
export const useAdjust = () => useInvalidating((v: Record<string, unknown>) => post<{ number: string; valuePaise: number; kind: string }>("/stock-adjustments", v), ...STOCK);

export const useTransfers = () => useQuery({ queryKey: ["inventory", "transfers"], queryFn: () => get<TransferRow[]>("/transfers") });
export const useDispatch = () => useInvalidating((v: Record<string, unknown>) => post<{ number: string; status: string }>("/transfers", v), ...STOCK);
export const useReceiveTransfer = () =>
  useInvalidating(({ id, ...b }: { id: string; lines?: { batchId: string; receivedQty: number }[] }) => post(`/transfers/${id}/receive`, b), ...STOCK);

export const useCounts = () => useQuery({ queryKey: ["inventory", "counts"], queryFn: () => get<CountRow[]>("/counts") });
export const useCount = (id: string | null) => useQuery({ queryKey: ["inventory", "count", id], enabled: !!id, queryFn: () => get<CountDetail>(`/counts/${id}`) });
export const useStartCount = () => useInvalidating((v: { locationId: string; note?: string }) => post<{ id: string }>("/counts", v), ["inventory"]);
export const useRecordCount = () =>
  useInvalidating(({ id, lines }: { id: string; lines: { batchId: string; countedQty: number | null }[] }) => patch(`/counts/${id}/lines`, { lines }), ["inventory", "count"]);
export const useCountAction = () =>
  useInvalidating(({ id, action }: { id: string; action: "post" | "cancel" }) => post<{ variances?: number; valuePaise?: number }>(`/counts/${id}/${action}`), ...STOCK);

export const useAlerts = (status: "open" | "all", enabled = true) =>
  useQuery({ queryKey: ["alerts", status], enabled, refetchInterval: 5 * 60_000, queryFn: () => get<{ counts: { open: number; acknowledged: number }; items: AlertItem[] }>(`/alerts?${qs({ status })}`) });
export const useAcknowledge = () => useInvalidating((id: string) => post(`/alerts/${id}/acknowledge`), ["alerts"]);
export const useScanAlerts = () => useInvalidating(() => post<{ raised: number; resolved: number }>("/alerts/scan"), ["alerts"]);
