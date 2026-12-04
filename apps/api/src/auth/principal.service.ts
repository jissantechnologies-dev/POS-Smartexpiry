import { Injectable } from "@nestjs/common";
import { permissionsFor, type RoleAssignment, type StaffRole } from "@smartexpiry/shared";
import type { Tx } from "@smartexpiry/db";
import { DbService } from "../db/db.service.js";
import type { StaffPrincipal } from "../common/context.js";

export interface Membership {
  tenantId: string;
  legalName: string;
  status: string;
  roles: { role: StaffRole; storeId: string | null; storeName: string | null }[];
}

/** A session family is live while one of its refresh tokens is unrevoked and unexpired. refresh_tokens has no RLS. */
export async function sessionLive(tx: Tx, familyId: string): Promise<boolean> {
  return (await tx.refreshToken.count({ where: { familyId, revokedAt: null, expiresAt: { gt: new Date() } } })) > 0;
}

/** Loads who a staff user is, fresh from the database, so role changes apply at once. */
@Injectable()
export class PrincipalService {
  constructor(private readonly db: DbService) {}

  /** Returns null when the user is gone or deactivated. */
  /**
   * With `checkSession`, also confirms the session family is live in the same transaction (the auth
   * guard runs this on every request, so one round trip fewer matters) and answers "ended" if not.
   */
  async loadStaff(userId: string, requestedTenant: string | null, sessionFamily: string): Promise<StaffPrincipal | null>;
  async loadStaff(userId: string, requestedTenant: string | null, sessionFamily: string, opts: { checkSession: true }): Promise<StaffPrincipal | null | "ended">;
  async loadStaff(userId: string, requestedTenant: string | null, sessionFamily: string, opts: { checkSession?: boolean } = {}): Promise<StaffPrincipal | null | "ended"> {
    return this.db.as({ userId }, async (tx): Promise<StaffPrincipal | null | "ended"> => {
      if (opts.checkSession && !(await sessionLive(tx, sessionFamily))) return "ended";
      const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true, name: true, isActive: true } });
      if (!user || !user.isActive) return null;
      // Oldest first, so the default business at sign-in is stable: the one the person joined first.
      const rows = await tx.userRole.findMany({
        where: { userId }, select: { role: true, tenantId: true, storeId: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      const assignments: RoleAssignment[] = rows.map((r) => ({ role: r.role, tenantId: r.tenantId, storeId: r.storeId }));

      const isSuperAdmin = assignments.some((a) => a.role === "SUPER_ADMIN");
      // Fall back to the first tenant the user belongs to if the requested one is no longer theirs.
      let tenantId = requestedTenant && assignments.some((a) => a.tenantId === requestedTenant) ? requestedTenant : null;
      if (!tenantId && !isSuperAdmin) tenantId = assignments.find((a) => a.tenantId)?.tenantId ?? null;
      if (!tenantId && !isSuperAdmin) return null; // no roles left anywhere

      let tenantStatus: string | null = null;
      if (tenantId) {
        const t = await tx.tenant.findUnique({ where: { id: tenantId }, select: { status: true } });
        tenantStatus = t?.status ?? null;
      }
      return {
        kind: "staff",
        userId,
        name: user.name,
        tenantId,
        tenantStatus,
        assignments,
        permissions: permissionsFor(assignments, tenantId),
        platform: tenantId === null && isSuperAdmin,
        sessionFamily,
      };
    });
  }

  /** Every tenant the user can switch to, with their roles there. */
  async memberships(userId: string): Promise<Membership[]> {
    const out = await this.db.as({ userId }, async (tx) => {
      const rows = await tx.userRole.findMany({
        where: { userId, tenantId: { not: null } },
        select: { role: true, storeId: true, tenantId: true, tenant: { select: { legalName: true, status: true } } },
        orderBy: { createdAt: "asc" },
      });
      const map = new Map<string, Membership>();
      for (const r of rows) {
        const m = map.get(r.tenantId!) ?? { tenantId: r.tenantId!, legalName: r.tenant!.legalName, status: r.tenant!.status, roles: [] };
        m.roles.push({ role: r.role, storeId: r.storeId, storeName: null });
        map.set(r.tenantId!, m);
      }
      return [...map.values()];
    });
    // Store names are only visible inside each tenant's own context.
    for (const m of out) {
      const ids = m.roles.map((r) => r.storeId).filter((s): s is string => !!s);
      if (!ids.length) continue;
      const stores = await this.db.as({ userId, tenantId: m.tenantId }, (tx) =>
        tx.store.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }));
      for (const r of m.roles) r.storeName = stores.find((s) => s.id === r.storeId)?.name ?? null;
    }
    return out;
  }
}
