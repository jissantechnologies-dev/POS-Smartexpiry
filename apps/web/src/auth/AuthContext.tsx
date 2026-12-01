import { createContext, useContext, useState, type ReactNode } from "react";
import { DEMO_USERS, type DemoUser, type Role } from "@/mocks/data";

/**
 * Demo sign-in for Phase 2. No password is checked and nothing leaves the browser.
 * Phase 3 replaces this with JWT + refresh-token auth against the NestJS API.
 */
interface AuthState {
  user: DemoUser | null;
  signIn: (role: Role) => void;
  signOut: () => void;
}

const KEY = "se.demoUser";
const AuthCtx = createContext<AuthState | null>(null);

function load(): DemoUser | null {
  try {
    const id = localStorage.getItem(KEY);
    return DEMO_USERS.find((u) => u.id === id) ?? null;
  } catch {
    return null;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<DemoUser | null>(load);

  const signIn = (role: Role) => {
    const u = DEMO_USERS.find((x) => x.role === role) ?? DEMO_USERS[0]!;
    try { localStorage.setItem(KEY, u.id); } catch { /* storage blocked; session-only */ }
    setUser(u);
  };
  const signOut = () => {
    try { localStorage.removeItem(KEY); } catch { /* ignore */ }
    setUser(null);
  };

  return <AuthCtx.Provider value={{ user, signIn, signOut }}>{children}</AuthCtx.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthCtx);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}

/** Where each role lands after sign-in. */
export function homeFor(role: Role): string {
  switch (role) {
    case "SUPER_ADMIN": return "/admin";
    case "CASHIER": return "/pos";
    case "CUSTOMER": return "/customer";
    default: return "/retail";
  }
}
