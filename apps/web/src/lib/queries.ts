import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as mock from "@/mocks/data";
import {
  del, get, patch, post,
  type StaffRow, type StoreRow, type Subscription, type TenantProfile, type TenantRow, type TenantSettings,
} from "./api";

/**
 * Data layer. Phase 3 screens (tenancy, stores, staff, plans) call the API. Dashboards,
 * POS and the customer app still resolve sample data until Phases 4-9 build their APIs;
 * components only see the hooks, so swapping a source never touches a screen.
 */
function fromMock<T>(data: T, ms = 250): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(structuredClone(data)), ms));
}

/* ---------------------------------------------------------------- sample data (Phases 4-9) */

export const useProducts = () => useQuery({ queryKey: ["products"], queryFn: () => fromMock(mock.PRODUCTS, 150) });

export const useRetailerDashboard = () =>
  useQuery({
    queryKey: ["retailer", "dashboard"],
    queryFn: () =>
      fromMock({
        kpis: mock.RETAILER_KPIS,
        sales: mock.SALES_14D,
        stores: mock.STORES,
        expiring: mock.EXPIRING_BATCHES,
        lowStock: mock.LOW_STOCK,
      }),
  });

export const usePlatformDashboard = () =>
  useQuery({
    queryKey: ["platform", "dashboard"],
    queryFn: () =>
      fromMock({
        kpis: mock.PLATFORM_KPIS,
        mrr: mock.MRR_12M,
        tenants: mock.TENANTS,
        integrations: mock.INTEGRATIONS,
        audit: mock.AUDIT_EVENTS,
      }),
  });

export const useHousehold = () =>
  useQuery({ queryKey: ["me", "household"], queryFn: () => fromMock({ items: mock.HOUSEHOLD_ITEMS, family: mock.FAMILY }) });

/* ---------------------------------------------------------------- Phase 3: live API */

export interface Page<T> { items: T[]; nextCursor: string | number | null }

export interface PlatformOverview {
  tenantsByStatus: Record<string, number>;
  stores: number;
  staffUsers: number;
  customers: number;
  mrrPaise: number;
}

export const useTenantList = (status: string, q: string) =>
  useQuery({
    queryKey: ["admin", "tenants", status, q],
    queryFn: () => {
      const params = new URLSearchParams({ limit: "100" });
      if (status) params.set("status", status);
      if (q) params.set("q", q);
      return get<Page<TenantRow>>(`/admin/tenants?${params}`);
    },
  });

export const usePlatformOverview = () =>
  useQuery({ queryKey: ["admin", "overview"], queryFn: () => get<PlatformOverview>("/admin/overview") });

export interface TenantDetail extends Omit<TenantRow, "stores" | "contact" | "roleAssignments"> {
  pan: string | null;
  contactName: string; contactEmail: string; contactPhone: string;
  stores: StoreRow[];
  roles: { id: string; role: string; storeId: string | null; user: { id: string; name: string; email: string | null; mobile: string | null; lastLoginAt: string | null } }[];
  audit: { id: number; action: string; at: string; after: unknown }[];
}

export const useTenantDetail = (id: string | null) =>
  useQuery({ queryKey: ["admin", "tenant", id], enabled: !!id, queryFn: () => get<TenantDetail>(`/admin/tenants/${id}`) });

/** A mutation that refreshes every query under the given key prefixes when it succeeds. */
function useInvalidating<V, R>(fn: (v: V) => Promise<R>, ...keys: string[][]) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => Promise.all(keys.map((k) => qc.invalidateQueries({ queryKey: k }))) });
}

export const useTenantStatus = () =>
  useInvalidating((v: { id: string; action: string; reason?: string }) =>
    post<TenantRow>(`/admin/tenants/${v.id}/status`, { action: v.action, reason: v.reason || undefined }), ["admin"]);

export const useSubscriptionUpdate = () =>
  useInvalidating(({ id, ...body }: { id: string; plan?: string; storeLimit?: number; userLimit?: number; pricePaise?: number; hostingTier?: string; trialEndsAt?: string }) =>
    patch<Subscription>(`/admin/tenants/${id}/subscription`, body), ["admin"]);

export const useTenantProfile = (enabled = true) =>
  useQuery({ queryKey: ["tenant", "profile"], enabled, queryFn: () => get<TenantProfile>("/tenant") });
export const useStores = (enabled = true) =>
  useQuery({ queryKey: ["tenant", "stores"], enabled, queryFn: () => get<StoreRow[]>("/stores") });
export const useStaff = () => useQuery({ queryKey: ["tenant", "staff"], queryFn: () => get<StaffRow[]>("/users") });

export const useCreateStore = () => useInvalidating((v: Record<string, unknown>) => post<StoreRow>("/stores", v), ["tenant"]);
export const useUpdateStore = () =>
  useInvalidating(({ id, ...b }: { id: string } & Record<string, unknown>) => patch<StoreRow>(`/stores/${id}`, b), ["tenant"]);
export const useCreateStaff = () =>
  useInvalidating((v: Record<string, unknown>) => post<{ existingAccount: boolean; user: { name: string } }>("/users", v), ["tenant"]);
export const useGrantRole = () =>
  useInvalidating((v: { userId: string; role: string; storeId?: string }) => post(`/users/${v.userId}/roles`, { role: v.role, storeId: v.storeId }), ["tenant"]);
export const useRevokeRole = () =>
  useInvalidating((v: { userId: string; roleId: string }) => del(`/users/${v.userId}/roles/${v.roleId}`), ["tenant"]);
export const useUpdateSettings = () =>
  useInvalidating((v: TenantSettings) => patch<TenantSettings>("/tenant/settings", v), ["tenant"]);
