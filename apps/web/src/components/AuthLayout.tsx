import { Link } from "react-router";
import { Logo } from "./ui";

/** Split layout for sign-in, registration and account screens. */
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
