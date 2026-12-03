import { API_URL } from "./config";
import { readToken, writeToken } from "./tokenStore";

/** An RFC 9457 problem from the API, with the stable code and any per-field errors. */
export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly errors: { field: string; message: string }[] = []) {
    super(message);
  }
}

export function errorText(e: unknown): string {
  if (e instanceof ApiError) return e.errors.length ? e.errors.map((x) => x.message).join(" ") : e.message;
  if (e instanceof Error && /network request failed|failed to fetch/i.test(e.message)) return `Can't reach SmartExpiry at ${API_URL}. Check your connection.`;
  return e instanceof Error ? e.message : "Something went wrong.";
}

export interface Me {
  kind: "customer";
  customer: { id: string; mobile: string; name: string | null; locale: string; householdId: string | null };
}
interface SessionResponse { accessToken: string; refreshToken?: string; me: Me }

let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
let onSignedOut: () => void = () => {};

export function setSignedOutHandler(fn: () => void) { onSignedOut = fn; }

async function raw(path: string, init: RequestInit & { json?: unknown } = {}, token = accessToken): Promise<Response> {
  const headers: Record<string, string> = { "X-Client": "app", Accept: "application/json" };
  if (init.json !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(`${API_URL}${path}`, { ...init, headers: { ...headers, ...(init.headers as Record<string, string> | undefined) }, body: init.json !== undefined ? JSON.stringify(init.json) : init.body });
}

async function toError(res: Response): Promise<ApiError> {
  const body = (await res.json().catch(() => null)) as { code?: string; detail?: string; errors?: { field: string; message: string }[] } | null;
  return new ApiError(res.status, body?.code ?? "HTTP_" + res.status, body?.detail ?? `Request failed (${res.status}).`, body?.errors ?? []);
}

async function adopt(s: SessionResponse): Promise<Me> {
  accessToken = s.accessToken;
  if (s.refreshToken) await writeToken(s.refreshToken);
  return s.me;
}

/** Swaps the stored refresh token for a new pair. One refresh at a time, shared by every waiting request. */
export function refresh(): Promise<boolean> {
  refreshing ??= (async () => {
    try {
      const token = await readToken();
      if (!token) return false;
      const res = await raw("/auth/refresh", { method: "POST", json: { refreshToken: token } }, null);
      if (!res.ok) {
        if (res.status === 401) await writeToken(null);
        return false;
      }
      await adopt((await res.json()) as SessionResponse);
      return true;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  let res = await raw(path, init);
  if (res.status === 401 && (await refresh())) res = await raw(path, init);
  if (res.status === 401) {
    accessToken = null;
    onSignedOut();
  }
  if (!res.ok) throw await toError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const get = <T>(path: string) => api<T>(path);
export const post = <T>(path: string, json: unknown = {}) => api<T>(path, { method: "POST", json });
export const patch = <T>(path: string, json: unknown) => api<T>(path, { method: "PATCH", json });
export const put = <T>(path: string, json: unknown) => api<T>(path, { method: "PUT", json });
export const del = <T>(path: string) => api<T>(path, { method: "DELETE" });

/* --------------------------------------------------------------- sign-in */

export async function sendCode(mobile: string): Promise<{ devCode?: string }> {
  const res = await raw("/auth/otp", { method: "POST", json: { mobile, purpose: "CUSTOMER_LOGIN" } }, null);
  if (!res.ok) throw await toError(res);
  return res.json();
}

export async function verifyCode(mobile: string, code: string, name?: string): Promise<Me> {
  const res = await raw("/auth/customer/verify", { method: "POST", json: { mobile, code, ...(name ? { name } : {}) } }, null);
  if (!res.ok) throw await toError(res);
  return adopt((await res.json()) as SessionResponse);
}

/** On launch: a stored refresh token means we're still signed in. */
export async function restore(): Promise<Me | null> {
  if (!(await refresh())) return null;
  return get<Me>("/auth/me");
}

export async function signOut(): Promise<void> {
  const token = await readToken();
  if (token) await raw("/auth/logout", { method: "POST", json: { refreshToken: token } }, null).catch(() => undefined);
  accessToken = null;
  await writeToken(null);
}

/** Forget the session locally, e.g. after the account was erased. */
export async function forget(): Promise<void> {
  accessToken = null;
  await writeToken(null);
}
