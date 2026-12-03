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
  /** Signed in from the last session on this device because the network is down (offline till). */
  offline: boolean;
  me: Me | null;
  user: UserView | null;
  can: (p: Permission) => boolean;
  signIn: (login: string, password: string) => Promise<Me>;
  acceptSession: (s: SessionPayload) => Me;
  switchTenant: (tenantId: string | null) => Promise<Me>;
  signOut: () => Promise<void>;
  reload: () => Promise<void>;
}

/** The last profile, so an offline till can carry on after a reload. Holds no credentials. */
const ME_CACHE = "se_me_cache";
const cacheMe = (me: Me | null) => { try { if (me) localStorage.setItem(ME_CACHE, JSON.stringify(me)); else localStorage.removeItem(ME_CACHE); } catch { /* private mode */ } };
const cachedMe = (): Me | null => { try { return JSON.parse(localStorage.getItem(ME_CACHE) ?? "null"); } catch { return null; } };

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
  const [offline, setOffline] = useState(false);

  const acceptSession = useCallback((s: SessionPayload) => {
    setAccessToken(s.accessToken);
    setMe(s.me);
    setOffline(false);
    cacheMe(s.me);
    setStatus("signed-in");
    return s.me;
  }, []);

  const drop = useCallback(() => {
    setAccessToken(null);
    setMe(null);
    setOffline(false);
    cacheMe(null);
    setStatus("anonymous");
    qc.clear();
  }, [qc]);

  const reload = useCallback(async () => {
    try {
      const s = await refreshSession();
      if (s) acceptSession(s); else drop();
    } catch {
      // No network. A till keeps billing as the last cashier; everything else waits for the connection.
      const last = cachedMe();
      if (last) { setMe(last); setOffline(true); setStatus("signed-in"); } else { setMe(null); setStatus("anonymous"); }
    }
  }, [acceptSession, drop]);

  useEffect(() => {
    onUnauthenticated(drop);
    void reload();
  }, [drop, reload]);

  const value = useMemo<AuthState>(() => ({
    status,
    offline,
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
  }), [status, offline, me, acceptSession, reload, drop, qc]);

  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthCtx);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
