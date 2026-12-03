/**
 * API client. The access token lives only in memory; the refresh token is an
 * httpOnly cookie the browser sends to /api/v1/auth. A 401 TOKEN_EXPIRED triggers
 * one shared refresh, then the request is retried once.
 */
import type { Permission, StaffRole } from "@smartexpiry/shared";

const BASE = "/api/v1";

export interface FieldError { field: string; message: string }

/** RFC 9457 problem details from the API. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly errors: FieldError[] = [],
    /** The whole problem body, for extras such as duplicate candidates or date warnings. */
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
  }
  fieldError(field: string): string | undefined {
    return this.errors.find((e) => e.field === field)?.message;
  }
}

let accessToken: string | null = null;
let onSessionLost: (() => void) | null = null;
let refreshing: Promise<SessionPayload | null> | null = null;

export function setAccessToken(t: string | null) { accessToken = t; }
export function onUnauthenticated(fn: () => void) { onSessionLost = fn; }

export interface SessionPayload { accessToken: string; expiresIn: number; me: Me }

async function parse<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(res.status, body.code ?? "ERROR", body.detail ?? "Something went wrong. Please try again.", body.errors ?? [], body);
  }
  return body as T;
}

/** Exchanges the refresh cookie for a new access token. Concurrent callers share one request. */
export function refreshSession(): Promise<SessionPayload | null> {
  refreshing ??= (async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetch(`${BASE}/auth/refresh`, { method: "POST", credentials: "same-origin" });
      if (res.ok) {
        const s = (await res.json()) as SessionPayload;
        accessToken = s.accessToken;
        return s;
      }
      const body = await res.json().catch(() => ({}));
      if (body.code !== "REFRESH_RACE") break; // another tab rotated first; its new cookie is now ours
    }
    accessToken = null;
    return null;
  })().finally(() => { refreshing = null; });
  return refreshing;
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const send = () => {
    const headers = new Headers(init.headers);
    if (accessToken) headers.set("authorization", `Bearer ${accessToken}`);
    if (init.json !== undefined) headers.set("content-type", "application/json");
    return fetch(`${BASE}${path}`, {
      ...init, headers, credentials: "same-origin",
      body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
    });
  };
  let res = await send();
  if (res.status === 401 && !path.startsWith("/auth/login")) {
    const body = await res.clone().json().catch(() => ({}));
    if (body.code === "TOKEN_EXPIRED" && (await refreshSession())) {
      res = await send();
    } else if (body.code !== "INVALID_CREDENTIALS") {
      accessToken = null;
      onSessionLost?.();
    }
  }
  return parse<T>(res);
}

export const get = <T,>(path: string) => api<T>(path);
export const post = <T,>(path: string, json?: unknown) => api<T>(path, { method: "POST", json: json ?? {} });
export const patch = <T,>(path: string, json: unknown) => api<T>(path, { method: "PATCH", json });
export const del = <T,>(path: string) => api<T>(path, { method: "DELETE" });
export const put = <T,>(path: string, json: unknown) => api<T>(path, { method: "PUT", json });

/** Fetches a file the API makes (CSV exports) with the session token and saves it. */
export async function download(path: string): Promise<void> {
  const go = () => fetch(`${BASE}${path}`, { headers: accessToken ? { authorization: `Bearer ${accessToken}` } : {}, credentials: "same-origin" });
  let res = await go();
  if (res.status === 401 && (await refreshSession())) res = await go();
  if (!res.ok) await parse(res);
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "report.csv";
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ------------------------------------------------------------ response shapes */

export interface RoleView { role: StaffRole; storeId: string | null; storeName: string | null }
export interface Membership { tenantId: string; legalName: string; status: string; roles: RoleView[] }

export type Me =
  | {
      kind: "staff";
      user: { id: string; name: string; email: string | null; mobile: string | null };
      platform: boolean;
      isSuperAdmin: boolean;
      activeTenant: { id: string; legalName: string; status: string } | null;
      roles: RoleView[];
      permissions: Permission[];
      memberships: Membership[];
      home: string;
    }
  | { kind: "customer"; customer: { id: string; mobile: string; name: string | null; locale: string }; home: string };

export interface Subscription {
  id: string; plan: string; storeLimit: number; userLimit: number; terminalLimit: number; pricePaise: number;
  trialEndsAt: string | null; currentPeriodEnd: string | null;
}

export interface TenantRow {
  id: string; legalName: string; gstin: string | null; city: string | null; offering: "POS" | "INTEGRATION" | "BOTH";
  hostingTier: "PILOT" | "SHARED" | "ENTERPRISE"; status: string; statusReason: string | null; createdAt: string; approvedAt: string | null;
  contact: { name: string; email: string; phone: string }; stores: number; roleAssignments: number; subscription: Subscription | null;
}

export interface StoreRow {
  id: string; code: string; name: string; address: string | null; city: string; pincode: string | null;
  stateCode: string; gstin: string | null; isActive: boolean; staff: number;
}

export interface StaffRow {
  id: string; name: string; email: string | null; mobile: string | null; isActive: boolean; lastLoginAt: string | null; isYou: boolean;
  roles: { id: string; role: StaffRole; store: { id: string; code: string; name: string } | null; canRemove: boolean }[];
}

export interface TenantProfile {
  id: string; legalName: string; gstin: string | null; pan: string | null; offering: string; hostingTier: string; status: string;
  statusReason: string | null; city: string | null; contactName: string; contactEmail: string; contactPhone: string;
  settings: TenantSettings; subscription: Subscription | null; usage: { stores: number; users: number }; createdAt: string;
}

export interface TenantSettings {
  invoiceFormat?: string; rounding?: string; fefo?: string; offlineHours?: number; reminderLeadDays?: number;
}
