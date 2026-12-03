import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatINR, formatINRShort, type TemplateKey, type TemplateLocale, type TemplateText, type TemplateVar } from "@smartexpiry/shared";
import { del, download, get, put } from "./api";

/** Phase 10 API: retailer reports, dashboards, platform usage, audit search and message templates. */

export type ColumnKind = "text" | "money" | "qty" | "int" | "pct" | "date";
export interface Column { key: string; label: string; kind: ColumnKind }
export type Row = Record<string, string | number | null>;
export interface Section { key: string; title: string; note?: string; columns: Column[]; rows: Row[]; totals?: Row }
export interface Kpi { label: string; value: number; kind: ColumnKind; prev?: number | null; hint?: string }
export interface Report {
  report: string; title: string; from: string | null; to: string | null; storeId: string | null;
  stores: { id: string; code: string; name: string }[];
  generatedAt: string; kpis?: Kpi[]; notes?: string[]; sections: Section[];
}

export const qs = (o: Record<string, string | number | undefined | null>) =>
  new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => [k, String(v)])).toString();

/** `path` is the report's route, e.g. /reports/sales or /admin/reports/usage. */
export const useReport = (path: string, params: Record<string, string | number | undefined>, enabled = true) =>
  useQuery({
    queryKey: ["report", path, params], enabled, placeholderData: keepPreviousData, staleTime: 60_000,
    queryFn: () => get<Report>(`${path}?${qs(params)}`),
  });

export const downloadReport = (path: string, params: Record<string, string | number | undefined>, section?: string) =>
  download(`${path}?${qs({ ...params, format: "csv", section })}`);

/* ---------------------------------------------------------------- dashboards */

export interface RetailDashboardData {
  today: string; storeId: string | null;
  sales?: {
    today: number; bills: number; avg: number; linkedToday: number; sameTimeYesterday: number; billsSameTimeYesterday: number;
    series: { date: string; net: number; bills: number }[];
    stores: { id: string; name: string; sales: number; bills: number }[];
    customers: { linked: number; new7d: number };
  };
  stock?: {
    expired: { value: number; batches: number }; next7: { value: number; batches: number };
    wastageMonth: number; wastageLastMonth: number;
    expiring: { product: string; batchNo: string; store: string; expiryDate: string; qty: number; uom: string; value: number; daysLeft: number }[];
    lowStock: { id: string; title: string; store: string; at: string }[];
  };
}

export const useRetailDashboard = (storeId?: string) =>
  useQuery({
    queryKey: ["reports", "dashboard", storeId ?? ""], placeholderData: keepPreviousData, refetchInterval: 60_000,
    queryFn: () => get<RetailDashboardData>(`/reports/dashboard?${qs({ storeId })}`),
  });

export interface IntegrationHealth {
  id: string; name: string; tenant: string; state: "Healthy" | "Needs attention" | "Failing" | "Off"; lastUsedAt: string | null;
  received24h: number; successRate: number | null; failed24h: number; queued: number; waitingForMapping: number; webhookFailed24h: number;
}
export interface PlatformDashboardData {
  kpis: {
    activeRetailers: number; pending: number; byStatus: Record<string, number>; stores: number; mrrPaise: number;
    customers: number; customersNew7d: number; bills30d: number; gmv30dPaise: number; reminders24h: number; pushDeliveredPct: number | null;
  };
  series: { date: string; bills: number; gmv: number; imported: number; retailers: number }[];
  integrations: IntegrationHealth[];
  audit: { id: number; at: string; action: string; entity: string; actor: string; tenant: string | null }[];
}

export const usePlatformDashboard = () =>
  useQuery({ queryKey: ["admin", "dashboard"], refetchInterval: 60_000, queryFn: () => get<PlatformDashboardData>("/admin/dashboard") });

/* ---------------------------------------------------------------- audit */

export interface AuditActor { kind: "staff" | "customer" | "unknown"; id: string; name: string; email: string | null }
export interface AuditRow {
  id: number; at: string; action: string; entity: string; entityId: string | null; tenantId: string | null; tenant: string | null;
  actor: AuditActor | null; before: unknown; after: unknown; ip: string | null;
}
export interface AuditPage { items: AuditRow[]; nextCursor: number | null; actions?: { action: string; count: number }[] }
export interface AuditFilters { q?: string; action?: string; entity?: string; tenantId?: string; scope?: "platform"; from?: string; to?: string }

/** `platform` searches every business (Super Admin); otherwise the signed-in business only. */
export const useAudit = (platform: boolean, f: AuditFilters) =>
  useInfiniteQuery({
    queryKey: ["audit", platform, f],
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last: AuditPage) => last.nextCursor ?? undefined,
    queryFn: ({ pageParam }) => get<AuditPage>(`${platform ? "/admin/audit" : "/audit"}?${qs({ ...f, cursor: pageParam, limit: 50 })}`),
    placeholderData: keepPreviousData,
  });

export const downloadAudit = (platform: boolean, f: AuditFilters) => download(`${platform ? "/admin/audit" : "/audit"}?${qs({ ...f, format: "csv" })}`);

/* ---------------------------------------------------------------- templates */

export interface TemplateRow {
  key: TemplateKey; label: string; when: string; vars: TemplateVar[];
  locales: { locale: TemplateLocale; builtIn: TemplateText; override: (TemplateText & { updatedAt: string; updatedBy: string | null }) | null }[];
}
export interface TemplatesResponse { limits: { title: number; body: number }; templates: TemplateRow[] }

export const useTemplates = () => useQuery({ queryKey: ["admin", "templates"], queryFn: () => get<TemplatesResponse>("/admin/templates") });

function useTemplateMutation<V>(fn: (v: V) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: ["admin", "templates"] }), qc.invalidateQueries({ queryKey: ["audit"] })]) });
}
export const useSaveTemplate = () =>
  useTemplateMutation((v: { key: TemplateKey; locale: TemplateLocale } & TemplateText) => put(`/admin/templates/${v.key}/${v.locale}`, { title: v.title, body: v.body }));
export const useResetTemplate = () =>
  useTemplateMutation((v: { key: TemplateKey; locale: TemplateLocale }) => del(`/admin/templates/${v.key}/${v.locale}`));

/* ---------------------------------------------------------------- formatting */


export function fmtCell(kind: ColumnKind, v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === "") return kind === "text" ? "" : "–";
  const n = typeof v === "number" ? v : Number(v);
  switch (kind) {
    case "money": return formatINR(n);
    case "int": return Math.round(n).toLocaleString("en-IN");
    case "qty": return (Math.round(n * 1000) / 1000).toLocaleString("en-IN", { maximumFractionDigits: 3 });
    case "pct": return `${n.toLocaleString("en-IN", { maximumFractionDigits: 1 })}%`;
    case "date": return /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? new Date(`${v}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : String(v);
    default: return String(v);
  }
}

/** For KPI tiles: short money (₹4.2 L). */
export const fmtKpi = (kind: ColumnKind, v: number) => (kind === "money" ? formatINRShort(v) : fmtCell(kind, v));
