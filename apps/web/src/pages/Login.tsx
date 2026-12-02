import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { ArrowRight, Boxes, Building2, ShieldCheck, ShoppingCart, Smartphone, Store } from "lucide-react";
import { AuthLayout } from "@/components/AuthLayout";
import { ErrorNote, Field, fieldErr } from "@/components/forms";
import { useAuth } from "@/auth/AuthContext";
import { post, type SessionPayload } from "@/lib/api";

/** Seeded development logins (packages/db/src/seed.ts). Shown only in development builds. */
const DEMO_PASSWORD = "SmartExpiry@2026";
const DEMO_ACCOUNTS = [
  { label: "Super Admin", name: "Ananya Rao", login: "ananya@smartexpiry.in", icon: ShieldCheck },
  { label: "Retailer Admin", name: "Vikram Shetty", login: "vikram@freshmartstores.in", icon: Building2 },
  { label: "Store Manager", name: "Lakshmi · Koramangala", login: "lakshmi@freshmartstores.in", icon: Store },
  { label: "Cashier", name: "Ravi · Koramangala", login: "ravi.k@freshmartstores.in", icon: ShoppingCart },
  { label: "Inventory Manager", name: "Farhan · Koramangala", login: "farhan@freshmartstores.in", icon: Boxes },
  { label: "Pending retailer", name: "Kochi Fresh Mart", login: "thomas@kochifreshmart.in", icon: Building2 },
];
const SHOW_DEMO = import.meta.env.DEV || import.meta.env.VITE_DEMO_LOGINS === "true";

export default function Login() {
  const { status, me, signIn } = useAuth();
  const navigate = useNavigate();
  const [mode, setMode] = useState<"staff" | "customer">("staff");
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  if (status === "signed-in" && me) return <Navigate to={me.home} replace />;

  const go = async (l: string, p: string) => {
    setBusy(true);
    setError(null);
    try {
      const m = await signIn(l, p);
      navigate(m.home, { replace: true });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void go(login, password);
  };

  return (
    <AuthLayout
      aside={
        <>
          <h2 className="text-3xl font-bold leading-tight">Every batch, every expiry date, from your shelf to your customer's fridge.</h2>
          <p className="mt-3 text-brand-100">Bill with FEFO batch picking, cut wastage, and remind customers before food goes off.</p>
        </>
      }
    >
      <h1 className="text-3xl font-bold">Sign in</h1>
      <div className="mt-5 grid grid-cols-2 rounded-lg bg-ink-100 p-1 text-sm font-semibold" role="tablist" aria-label="Who is signing in">
        {(["staff", "customer"] as const).map((m) => (
          <button key={m} role="tab" aria-selected={mode === m} onClick={() => { setMode(m); setError(null); }}
            className={`rounded-md py-2 ${mode === m ? "bg-white shadow-sm text-ink-900" : "text-ink-500 hover:text-ink-900"}`}>
            {m === "staff" ? "Retail staff & admins" : "Shoppers"}
          </button>
        ))}
      </div>

      {mode === "staff" ? (
        <>
          <form className="mt-6 grid gap-4" onSubmit={onSubmit}>
            <Field label="Email or mobile" value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" required
              error={fieldErr(error, "login")} placeholder="you@yourstore.in or 98450 12345" />
            <div>
              <div className="flex justify-between">
                <label className="label" htmlFor="password">Password</label>
                <Link className="text-sm text-brand-600 hover:underline" to="/forgot-password">Forgot password?</Link>
              </div>
              <input id="password" type="password" className="input" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
            </div>
            <ErrorNote error={error} />
            <button className="btn-primary h-11 mt-1" type="submit" disabled={busy}>{busy ? "Signing in…" : <>Sign in <ArrowRight size={16} /></>}</button>
          </form>
          <p className="mt-6 text-sm text-ink-500">
            New retailer? <Link to="/register" className="font-semibold text-brand-600 hover:underline">Register your business</Link>
          </p>

          {SHOW_DEMO && (
            <div className="mt-10">
              <div className="eyebrow mb-3">Development · seeded accounts</div>
              <div className="grid grid-cols-2 gap-2">
                {DEMO_ACCOUNTS.map((u) => (
                  <button key={u.login} disabled={busy} onClick={() => { setLogin(u.login); setPassword(DEMO_PASSWORD); void go(u.login, DEMO_PASSWORD); }}
                    className="card flex items-center gap-3 p-3 text-left hover:border-brand-400 hover:bg-brand-50 transition-colors">
                    <u.icon size={18} className="text-brand-600 shrink-0" aria-hidden="true" />
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold truncate">{u.label}</span>
                      <span className="block text-xs text-ink-500 truncate">{u.name}</span>
                    </span>
                  </button>
                ))}
              </div>
              <p className="mt-3 text-xs text-ink-500">Password for every seeded login: <code className="font-mono">{DEMO_PASSWORD}</code>. Hidden in production builds.</p>
            </div>
          )}
        </>
      ) : (
        <CustomerOtp />
      )}
    </AuthLayout>
  );
}

/** Mobile OTP sign-in for shoppers (FR-APP-01). The real app is Expo (Phase 8); this opens the preview. */
function CustomerOtp() {
  const { acceptSession } = useAuth();
  const navigate = useNavigate();
  const [mobile, setMobile] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState<{ devCode?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    setBusy(true); setError(null);
    try {
      setSent(await post<{ devCode?: string }>("/auth/otp", { mobile, purpose: "CUSTOMER_LOGIN" }));
    } catch (err) { setError(err); } finally { setBusy(false); }
  };

  const verify = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const s = await post<SessionPayload>("/auth/customer/verify", { mobile, code });
      navigate(acceptSession(s).home, { replace: true });
    } catch (err) { setError(err); } finally { setBusy(false); }
  };

  return (
    <div className="mt-6">
      <p className="text-sm text-ink-500 flex gap-2"><Smartphone size={16} className="mt-0.5 text-brand-600 shrink-0" />Track what's in your kitchen and get reminded before it expires. No password needed.</p>
      {!sent ? (
        <form className="mt-5 grid gap-4" onSubmit={send}>
          <Field label="Mobile number" value={mobile} onChange={(e) => setMobile(e.target.value)} inputMode="tel" autoComplete="tel" placeholder="98450 12345" required
            error={fieldErr(error, "mobile")} />
          <ErrorNote error={fieldErr(error, "mobile") ? null : error} />
          <button className="btn-primary h-11" disabled={busy}>Send code <ArrowRight size={16} /></button>
        </form>
      ) : (
        <form className="mt-5 grid gap-4" onSubmit={verify}>
          <Field label={`Code sent to ${mobile}`} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
            inputMode="numeric" autoComplete="one-time-code" placeholder="6 digits" required autoFocus
            hint={sent.devCode ? <>Development: your code is <b className="font-mono text-ink-900">{sent.devCode}</b></> : "It can take up to a minute to arrive."} />
          <ErrorNote error={error} />
          <button className="btn-primary h-11" disabled={busy || code.length !== 6}>Verify and continue <ArrowRight size={16} /></button>
          <button type="button" className="btn-ghost" onClick={() => { setSent(null); setCode(""); setError(null); }}>Use a different number</button>
        </form>
      )}
    </div>
  );
}
