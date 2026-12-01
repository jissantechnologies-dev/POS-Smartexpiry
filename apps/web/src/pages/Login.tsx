import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { ArrowRight, Building2, ShieldCheck, ShoppingCart, Smartphone, Store, Boxes } from "lucide-react";
import { Logo } from "@/components/ui";
import { homeFor, useAuth } from "@/auth/AuthContext";
import { DEMO_USERS, ROLE_LABEL, type Role } from "@/mocks/data";

const ROLE_ICON: Partial<Record<Role, typeof Store>> = {
  SUPER_ADMIN: ShieldCheck,
  RETAILER_ADMIN: Building2,
  STORE_MANAGER: Store,
  CASHIER: ShoppingCart,
  INVENTORY_MANAGER: Boxes,
  CUSTOMER: Smartphone,
};

export function AuthLayout({ children, aside }: { children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <div className="min-h-screen grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <div className="flex flex-col px-5 sm:px-10 py-8">
        <Link to="/login"><Logo /></Link>
        <div className="flex-1 grid place-items-center py-10">
          <div className="w-full max-w-md">{children}</div>
        </div>
        <p className="text-xs text-ink-500">© 2026 SmartExpiry · Made for Indian retail</p>
      </div>
      <div className="hidden lg:flex sticky top-0 h-screen overflow-hidden bg-brand-900 text-white p-12 flex-col justify-between gap-10">
        <ShelfIllustration />
        <div className="max-w-md">{aside}</div>
      </div>
    </div>
  );
}

/** Decorative shelf of products, each tagged with how long it has left. */
function ShelfIllustration() {
  const rows = [
    [{ n: "Dahi", d: "Today", t: "bad" }, { n: "Milk", d: "1 day", t: "warn" }, { n: "Atta", d: "52 days", t: "ok" }, { n: "Paneer", d: "2 days", t: "warn" }],
    [{ n: "Butter", d: "6 days", t: "warn" }, { n: "Bread", d: "2 days", t: "warn" }, { n: "Salt", d: "18 mo", t: "ok" }, { n: "Oil", d: "7 mo", t: "ok" }],
  ];
  return (
    <div className="grid gap-8 min-h-0" aria-hidden="true">
      {rows.map((r, i) => (
        <div key={i}>
          <div className="grid grid-cols-4 gap-4">
            {r.map((p) => (
              <div key={p.n} className="rounded-xl bg-brand-800/70 border border-brand-700 p-4">
                <div className="h-14 rounded-lg bg-brand-700/60 mb-3" />
                <div className="text-sm font-semibold">{p.n}</div>
                <div className={`mt-1 inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ${p.t === "bad" ? "bg-[#f2857c] text-[#3d1c19]" : p.t === "warn" ? "bg-[#f0a54a] text-[#3a2a14]" : "bg-brand-300 text-brand-900"}`}>{p.d}</div>
              </div>
            ))}
          </div>
          <div className="mt-3 h-2 rounded bg-brand-700" />
        </div>
      ))}
    </div>
  );
}

export default function Login() {
  const { user, signIn } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState("vikram@freshmartstores.in");
  const [password, setPassword] = useState("demo-password");

  if (user) return <Navigate to={homeFor(user.role)} replace />;

  const go = (role: Role) => {
    signIn(role);
    navigate(homeFor(role));
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const match = DEMO_USERS.find((u) => u.email === email.trim().toLowerCase());
    go(match?.role ?? "RETAILER_ADMIN");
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
      <p className="mt-1.5 text-ink-500">Retailers, store staff and SmartExpiry admins.</p>
      <form className="mt-8 grid gap-4" onSubmit={onSubmit}>
        <div>
          <label className="label" htmlFor="email">Email or mobile</label>
          <input id="email" className="input" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" />
        </div>
        <div>
          <div className="flex justify-between">
            <label className="label" htmlFor="password">Password</label>
            <a className="text-sm text-brand-600 hover:underline" href="#forgot">Forgot password?</a>
          </div>
          <input id="password" type="password" className="input" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
        </div>
        <button className="btn-primary h-11 mt-2" type="submit">Sign in <ArrowRight size={16} /></button>
      </form>
      <p className="mt-6 text-sm text-ink-500">
        New retailer? <Link to="/register" className="font-semibold text-brand-600 hover:underline">Register your business</Link>
      </p>

      <div className="mt-10">
        <div className="eyebrow mb-3">Preview as a demo user</div>
        <div className="grid grid-cols-2 gap-2">
          {DEMO_USERS.map((u) => {
            const Icon = ROLE_ICON[u.role] ?? Store;
            return (
              <button key={u.id} onClick={() => go(u.role)} className="card flex items-center gap-3 p-3 text-left hover:border-brand-400 hover:bg-brand-50 transition-colors">
                <Icon size={18} className="text-brand-600 shrink-0" />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold truncate">{ROLE_LABEL[u.role]}</span>
                  <span className="block text-xs text-ink-500 truncate">{u.name}</span>
                </span>
              </button>
            );
          })}
        </div>
        <p className="mt-3 text-xs text-ink-500">Demo sign-in only. Real authentication arrives in Phase 3.</p>
      </div>
    </AuthLayout>
  );
}
