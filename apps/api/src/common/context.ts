import { AsyncLocalStorage } from "node:async_hooks";
import type { Permission, RoleAssignment } from "@smartexpiry/shared";

export interface StaffPrincipal {
  kind: "staff";
  userId: string;
  name: string;
  /** Active tenant for this request; null for Super Admin platform sessions. */
  tenantId: string | null;
  tenantStatus: string | null;
  assignments: RoleAssignment[];
  permissions: Set<Permission>;
  /** Super Admin acting on the platform: RLS tenant isolation is lifted. */
  platform: boolean;
  sessionFamily: string;
}

export interface CustomerPrincipal {
  kind: "customer";
  customerId: string;
  sessionFamily: string;
}

export type Principal = StaffPrincipal | CustomerPrincipal;

export interface RequestState {
  ip: string | null;
  userAgent: string | null;
  principal?: Principal;
}

/** Per-request state, set by middleware and filled in by the auth guard. */
export const requestContext = new AsyncLocalStorage<RequestState>();

export function currentRequest(): RequestState | undefined {
  return requestContext.getStore();
}

export function currentStaff(): StaffPrincipal {
  const p = requestContext.getStore()?.principal;
  if (!p || p.kind !== "staff") throw new Error("No staff principal in request context");
  return p;
}
