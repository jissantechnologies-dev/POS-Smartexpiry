import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { forget, restore, setSignedOutHandler, signOut as apiSignOut, type Me } from "./api";
import { disablePush } from "./push";

interface AuthState {
  status: "loading" | "signedOut" | "signedIn";
  me: Me | null;
  signedIn: (me: Me) => void;
  signOut: () => Promise<void>;
  /** After erasure: the server session is already gone. */
  erased: () => Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<AuthState["status"]>("loading");
  const [me, setMe] = useState<Me | null>(null);

  const reset = useCallback(() => { setMe(null); setStatus("signedOut"); qc.clear(); }, [qc]);

  useEffect(() => {
    setSignedOutHandler(reset);
    restore()
      .then((m) => { if (m) { setMe(m); setStatus("signedIn"); } else setStatus("signedOut"); })
      .catch(() => setStatus("signedOut"));
  }, [reset]);

  const value = useMemo<AuthState>(() => ({
    status, me,
    signedIn: (m) => { setMe(m); setStatus("signedIn"); },
    signOut: async () => { await disablePush(); await apiSignOut(); reset(); },
    erased: async () => { await forget(); reset(); },
  }), [status, me, reset]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth outside AuthProvider");
  return v;
}
