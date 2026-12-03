import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DeliveryStatus, ImportStatus } from "@smartexpiry/shared";
import { get, patch, post } from "./api";

export interface ConnectionRow {
  id: string; name: string; keyPrefix: string; needsKey: boolean; isActive: boolean; webhookUrl: string | null; ipAllowlist: string[];
  fieldMapping: Record<string, string>; defaultStore: { id: string; code: string; name: string } | null;
  createdAt: string; rotatedAt: string | null; lastUsedAt: string | null; lastReceivedAt: string | null;
  last24h: { received: number; completed: number; failed: number };
  backlog: { needsMapping: number; retrying: number; dead: number };
  pendingMappings: number; failingWebhooks: number; avgLatencyMs: number | null;
  health: "ok" | "attention" | "failing" | "off";
}
export interface Credentials { apiKey: string; secret: string }
export interface ImportRow {
  id: string; externalTxnId: string; connection: { id: string; name: string }; status: ImportStatus; attempts: number; error: string | null;
  saleId: string | null; receivedAt: string; processedAt: string | null; nextAttemptAt: string | null; totalPaise: number | null; lines: number;
}
export interface DeliveryRow {
  id: string; connection?: { id: string; name: string }; event: string; status: DeliveryStatus; attempts: number; lastStatusCode: number | null;
  error: string | null; createdAt: string; deliveredAt: string | null; nextAttemptAt?: string | null; payload?: unknown;
}
export interface ImportDetail extends Omit<ImportRow, "totalPaise" | "lines"> {
  idempotencyKey: string; payload: Record<string, unknown>; deliveries: DeliveryRow[];
  result: { saleId: string; invoiceNo: string; totalPaise: number; issues: { code: string; message: string }[]; warnings: string[] } | null;
}
export interface MappingRow {
  id: string; connection: { id: string; name: string }; externalKey: string; sampleName: string | null; sampleLine: Record<string, unknown>;
  status: "PENDING" | "MAPPED" | "IGNORED"; product: { id: string; name: string } | null; seenCount: number; firstSeenAt: string; lastSeenAt: string; billsWaiting: number;
}

const qs = (o: Record<string, string | undefined>) =>
  new URLSearchParams(Object.entries(o).filter((e): e is [string, string] => !!e[1])).toString();

function useInvalidating<V, R>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: ["integrations"] }) });
}

/** The monitor refreshes itself while bills are being worked on. */
const live = { refetchInterval: 5_000 };

export const useConnections = () => useQuery({ queryKey: ["integrations", "connections"], queryFn: () => get<ConnectionRow[]>("/integrations/connections"), ...live });
export const useImports = (f: { connectionId?: string; status?: string; q?: string }) =>
  useQuery({ queryKey: ["integrations", "imports", f], queryFn: () => get<ImportRow[]>(`/integrations/imports?${qs(f)}`), ...live });
export const useImport = (id: string | null) =>
  useQuery({ queryKey: ["integrations", "import", id], enabled: !!id, queryFn: () => get<ImportDetail>(`/integrations/imports/${id}`), ...live });
export const useMappings = (status?: string) =>
  useQuery({ queryKey: ["integrations", "mappings", status], queryFn: () => get<MappingRow[]>(`/integrations/mappings?${qs({ status })}`), ...live });
export const useDeliveries = (f: { connectionId?: string; status?: string }) =>
  useQuery({ queryKey: ["integrations", "deliveries", f], queryFn: () => get<DeliveryRow[]>(`/integrations/deliveries?${qs(f)}`), ...live });

export const useCreateConnection = () =>
  useInvalidating((v: Record<string, unknown>) => post<{ connection: { id: string; name: string; keyPrefix: string } } & Credentials>("/integrations/connections", v));
export const useUpdateConnection = () =>
  useInvalidating(({ id, ...b }: { id: string } & Record<string, unknown>) => patch<{ id: string }>(`/integrations/connections/${id}`, b));
export const useRotateKey = () => useInvalidating((id: string) => post<{ id: string; keyPrefix: string } & Credentials>(`/integrations/connections/${id}/rotate`));
export const usePing = () => useInvalidating((id: string) => post<{ deliveryId: string }>(`/integrations/connections/${id}/ping`));
export const useReplay = () => useInvalidating((v: { ids?: string[]; connectionId?: string }) => post<{ queued: number }>("/integrations/imports/replay", v));
export const useResolveMapping = () =>
  useInvalidating(({ id, ...b }: { id: string; tenantProductId?: string; ignore?: boolean }) => post<{ retried: number }>(`/integrations/mappings/${id}`, b));
export const useReplayDelivery = () => useInvalidating((id: string) => post(`/integrations/deliveries/${id}/replay`));
