import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { get, patch, post } from "./api";

/** Phase 4 API: product master, GST, catalogue, batches, expiry watch. */

export type Uom = "PCS" | "KG" | "L";
export type Bucket = "expired" | "7d" | "15d" | "30d" | "later" | "none";

export interface MasterProduct {
  id: string; gtin: string | null; name: string; brand: string | null; category: string | null; hsnCode: string | null;
  uom: Uom; netQuantity: string | null; typicalShelfLifeDays: number | null; isVerified: boolean;
  proposedByTenant: string | null; createdAt: string; updatedAt: string;
}
export interface Gst { ratePct: number; cessPct: number; source: "hsn" | "override"; hsnCode?: string }

export interface CatalogueRow {
  id: string; product: MasterProduct; sku: string | null; plu: string | null; aliases: string[];
  mrpPaise: number | null; sellPaise: number; costPaise: number | null; reorderLevel: number | null; isActive: boolean;
  gst: Gst | null; stock: number; expiredQty: number; batches: number; nearestExpiry: string | null; nearestBucket: Bucket; lowStock: boolean;
}

export interface BatchStock { locationId: string; location: string; kind: string; store: { id: string; code: string; name: string }; qty: number }
export interface BatchRow {
  id: string; batchNo: string; mfgDate: string | null; expiryDate: string | null; bestBeforeDate: string | null;
  receivedQty: number; costPaise: number | null; createdAt: string; bucket: Bucket; qty: number; stock: BatchStock[];
}
export interface CatalogueDetail extends Omit<CatalogueRow, "stock" | "expiredQty" | "batches" | "nearestExpiry" | "nearestBucket" | "lowStock"> {
  gstOverridePct: number | null; createdAt: string; updatedAt: string; batches: BatchRow[];
}

export interface Lookup {
  code: { kind: "gtin" | "gs1" | "scale" | "store" | "unknown"; gtin?: string | null; expiry?: string; batch?: string; mfgDate?: string; code?: string; label?: { kind: string; plu: string; weightKg?: number; pricePaise?: number } };
  product: MasterProduct | null;
  listingId: string | null;
}

export interface ExpiringItem {
  batchId: string; batchNo: string; expiryDate: string; bucket: Bucket; daysLeft: number; qty: number; valuePaise: number;
  listingId: string; product: { id: string; name: string; brand: string | null; category: string | null; uom: Uom };
  sellPaise: number; store: { id: string; code: string; name: string }; location: { id: string; name: string; kind: string };
}
export interface Expiring { today: string; until: string; summary: Record<Bucket, number>; valuePaise: Record<Bucket, number>; items: ExpiringItem[] }

export interface Movement { id: string; batchId: string; type: string; qty: number; refType: string; refId: string; reason: string | null; at: string; location: string; actor: string | null }
export interface StockLocation { id: string; name: string; kind: string; storeId: string; store: { id: string; code: string; name: string } }

export interface TaxRate { id: string; hsnCode: string; description: string; ratePct: number; cessPct: number; effectiveFrom: string; effectiveTo: string | null; inForce: boolean }
export interface AdminProduct extends MasterProduct { retailers: number; proposedBy: string | null }

export interface DateWarning { code: string; message: string }

const qs = (o: Record<string, string | number | undefined>) =>
  new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)])).toString();

export const useCatalogue = (q: string, storeId?: string) =>
  useQuery({ queryKey: ["catalogue", "list", q, storeId], queryFn: () => get<CatalogueRow[]>(`/catalogue?${qs({ q, storeId })}`) });
export const useCatalogueItem = (id: string | null) =>
  useQuery({ queryKey: ["catalogue", "item", id], enabled: !!id, queryFn: () => get<CatalogueDetail>(`/catalogue/${id}`) });
export const useMovements = (listingId: string | null) =>
  useQuery({ queryKey: ["catalogue", "movements", listingId], enabled: !!listingId, queryFn: () => get<Movement[]>(`/stock/movements?tenantProductId=${listingId}`) });
export const useStockLocations = (enabled = true) =>
  useQuery({ queryKey: ["catalogue", "locations"], enabled, queryFn: () => get<StockLocation[]>("/stock/locations") });
export const useExpiring = (withinDays: number, storeId?: string) =>
  useQuery({ queryKey: ["catalogue", "expiring", withinDays, storeId], queryFn: () => get<Expiring>(`/batches/expiring?${qs({ withinDays, storeId })}`) });
export const useProductSearch = (q: string) =>
  useQuery({ queryKey: ["products", "search", q], enabled: q.trim().length >= 2, queryFn: () => get<(MasterProduct & { listingId: string | null })[]>(`/products/search?${qs({ q })}`) });

export const lookupCode = (code: string) => get<Lookup>(`/products/lookup?${qs({ code })}`);

function useInvalidating<V, R>(fn: (v: V) => Promise<R>, ...keys: string[][]) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => Promise.all(keys.map((k) => qc.invalidateQueries({ queryKey: k }))) });
}

export const useAddListing = () => useInvalidating((v: Record<string, unknown>) => post<{ id: string }>("/catalogue", v), ["catalogue"], ["products"]);
export const useUpdateListing = () =>
  useInvalidating(({ id, ...b }: { id: string } & Record<string, unknown>) => patch<{ id: string }>(`/catalogue/${id}`, b), ["catalogue"]);
export const useProposeProduct = () => useInvalidating((v: Record<string, unknown>) => post<MasterProduct>("/products", v), ["products"], ["admin", "products"]);
export const useAddBatch = () =>
  useInvalidating(({ listingId, ...b }: { listingId: string } & Record<string, unknown>) =>
    post<{ id: string; merged: boolean; warnings: DateWarning[] }>(`/catalogue/${listingId}/batches`, b), ["catalogue"]);
export const useCorrectExpiry = () =>
  useInvalidating(({ batchId, ...b }: { batchId: string; expiryDate: string; reason: string }) =>
    patch<{ expiryDate: string; previous: string | null }>(`/batches/${batchId}/expiry`, b), ["catalogue"], ["tenant"]);

/* platform */
export const useAdminProducts = (status: string, q: string) =>
  useQuery({ queryKey: ["admin", "products", status, q], queryFn: () => get<AdminProduct[]>(`/admin/products?${qs({ status, q })}`) });
export const useUpdateMasterProduct = () =>
  useInvalidating(({ id, ...b }: { id: string } & Record<string, unknown>) => patch<MasterProduct>(`/admin/products/${id}`, b), ["admin", "products"], ["products"]);
export const useTaxRates = () => useQuery({ queryKey: ["tax-rates"], queryFn: () => get<TaxRate[]>("/tax-rates") });
export const useAddTaxRate = () => useInvalidating((v: Record<string, unknown>) => post("/admin/tax-rates", v), ["tax-rates"], ["catalogue"]);

export const BUCKET_LABEL: Record<Bucket, string> = {
  expired: "Expired", "7d": "Within 7 days", "15d": "8-15 days", "30d": "16-30 days", later: "Later", none: "No expiry",
};

/** Quantity with its unit: whole pieces, or kg/L to the gram. */
export function fmtQty(qty: number, uom: Uom): string {
  if (uom === "PCS") return `${qty.toLocaleString("en-IN")} pcs`;
  return `${qty.toLocaleString("en-IN", { maximumFractionDigits: 3 })} ${uom === "KG" ? "kg" : "L"}`;
}

/** "28.50" → 2850. Returns undefined for blank. */
export function rupeesToPaise(s: string): number | undefined {
  const t = s.trim();
  if (!t) return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
}
export const paiseToRupees = (p: number | null | undefined) => (p == null ? "" : (p / 100).toFixed(2).replace(/\.00$/, ""));
