import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ROLE_LABELS, type Permission, type StaffRole } from "@smartexpiry/shared";
import { onUnauthenticated, post, refreshSession, setAccessToken, type Me, type SessionPayload } from "@/lib/api";
import type { Role } from "@/mocks/data";

/**
 * Signed-in user, backed by the API (Phase 3). The session survives reloads through
 * the refresh cookie; the access token is kept in memory only.
 */
export interface UserView {
  name: string;
  /** Highest role in the active business, used for navigation and labels. */
  role: Role;
  roleLabel: string;
  tenant?: string;
  store?: string;
}

interface AuthState {
  status: "loading" | "anonymous" | "signed-in";
  me: Me | null;
  user: UserView | null;
  can: (p: Permission) => boolean;
  signIn: (login: string, password: string) => Promise<Me>;
  acceptSession: (s: SessionPayload) => Me;
  switchTenant: (tenantId: string | null) => Promise<Me>;
  signOut: () => Promise<void>;
  reload: () => Promise<void>;
}

const RANK: StaffRole[] = ["SUPER_ADMIN", "RETAILER_ADMIN", "STORE_MANAGER", "INVENTORY_MANAGER", "CASHIER", "SUPPLIER"];
const AuthCtx = createContext<AuthState | null>(null);

function toUser(me: Me | null): UserView | null {
  if (!me) return null;
  if (me.kind === "customer") return { name: me.customer.name ?? me.customer.mobile, role: "CUSTOMER", roleLabel: "Customer" };
  const top = [...me.roles].sort((a, b) => RANK.indexOf(a.role) - RANK.indexOf(b.role))[0];
  const role = (top?.role ?? "SUPPLIER") as Role;
  return {
    name: me.user.name,
    role,
    roleLabel: ROLE_LABELS[role as StaffRole] ?? role,
    tenant: me.activeTenant?.legalName,
    store: top?.storeName ?? undefined,
  };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [me, setMe] = useState<Me | null>(null);
  const [status, setStatus] = useState<AuthState["status"]>("loading");

  const acceptSession = useCallback((s: SessionPayload) => {
    setAccessToken(s.accessToken);
    setMe(s.me);
    setStatus("signed-in");
    return s.me;
  }, []);

  const drop = useCallback(() => {
    setAccessToken(null);
    setMe(null);
    setStatus("anonymous");
    qc.clear();
  }, [qc]);

  const reload = useCallback(async () => {
    const s = await refreshSession();
    if (s) acceptSession(s); else drop();
  }, [acceptSession, drop]);

  useEffect(() => {
    onUnauthenticated(drop);
    void reload();
  }, [drop, reload]);

  const value = useMemo<AuthState>(() => ({
    status,
    me,
    user: toUser(me),
    can: (p) => me?.kind === "staff" && me.permissions.includes(p),
    acceptSession,
    reload,
    async signIn(login, password) {
      const s = await post<SessionPayload>("/auth/login", { login, password });
      qc.clear();
      return acceptSession(s);
    },
    async switchTenant(tenantId) {
      const s = await post<SessionPayload>("/auth/switch-tenant", { tenantId });
      qc.clear();
      return acceptSession(s);
    },
    async signOut() {
      await post("/auth/logout").catch(() => undefined);
      drop();
    },
  }), [status, me, acceptSession, reload, drop, qc]);

  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthCtx);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
