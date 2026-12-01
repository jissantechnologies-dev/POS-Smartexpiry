import type { ReactNode } from "react";
import { expiryStatus, daysUntil, parseLocalDate, type ExpiryStatus } from "@smartexpiry/shared";
import { AlertTriangle, CircleCheck, Clock, HelpCircle, XCircle } from "lucide-react";

export function Logo({ className = "", light = false }: { className?: string; light?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-2 font-display font-bold text-lg tracking-tight ${light ? "text-white" : "text-ink-900"} ${className}`}>
      <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true">
        <rect width="32" height="32" rx="8" fill={light ? "#ffffff" : "#0f6b4f"} />
        <rect x="7" y="9" width="18" height="15" rx="3" fill="none" stroke={light ? "#0f6b4f" : "#fff"} strokeWidth="2" />
        <path d="M7 13.5h18M12 7v4M20 7v4" stroke={light ? "#0f6b4f" : "#fff"} strokeWidth="2" />
        <path d="M12 18.5l2.6 2.6 5-5" stroke="#e8a04a" strokeWidth="2.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span>Smart<span className={light ? "text-brand-200" : "text-brand-600"}>Expiry</span></span>
    </span>
  );
}

const STATUS_STYLE: Record<ExpiryStatus, { cls: string; icon: typeof Clock }> = {
  expired: { cls: "bg-expired-bg text-expired", icon: XCircle },
  today: { cls: "bg-expired-bg text-expired", icon: AlertTriangle },
  soon: { cls: "bg-soon-bg text-soon", icon: Clock },
  upcoming: { cls: "bg-brand-50 text-brand-700", icon: CircleCheck },
  unknown: { cls: "bg-ink-100 text-ink-500", icon: HelpCircle },
};

export function expiryLabel(date: string | null): string {
  if (!date) return "Expiry needed";
  const d = daysUntil(date);
  if (d < -1) return `Expired ${-d} days ago`;
  if (d === -1) return "Expired yesterday";
  if (d === 0) return "Expires today";
  if (d === 1) return "Expires tomorrow";
  if (d <= 60) return `${d} days left`;
  return `Exp ${fmtDate(date)}`;
}

/** Expiry status chip: icon + text, never colour alone. */
export function ExpiryPill({ date, compact = false }: { date: string | null; compact?: boolean }) {
  const s = expiryStatus(date);
  const { cls, icon: Icon } = STATUS_STYLE[s];
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap ${cls}`}>
      <Icon size={12} aria-hidden="true" />
      {compact && date ? fmtDate(date) : expiryLabel(date)}
    </span>
  );
}

export function fmtDate(iso: string): string {
  return parseLocalDate(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

export function Badge({ tone = "neutral", children }: { tone?: "neutral" | "good" | "warn" | "bad" | "info"; children: ReactNode }) {
  const cls = {
    neutral: "bg-ink-100 text-ink-700",
    good: "bg-brand-50 text-brand-700",
    warn: "bg-soon-bg text-soon",
    bad: "bg-expired-bg text-expired",
    info: "bg-sky-50 text-sky-800",
  }[tone];
  return <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap ${cls}`}>{children}</span>;
}

export function Kpi({ label, value, sub, tone }: { label: string; value: string; sub?: ReactNode; tone?: "warn" | "bad" }) {
  return (
    <div className="card p-4 min-w-0">
      <div className="eyebrow">{label}</div>
      <div className={`mt-1.5 font-display text-2xl font-semibold tabular ${tone === "warn" ? "text-soon" : tone === "bad" ? "text-expired" : "text-ink-900"}`}>{value}</div>
      {sub && <div className="mt-1 text-xs text-ink-500">{sub}</div>}
    </div>
  );
}

export function Delta({ now, prev, invert = false }: { now: number; prev: number; invert?: boolean }) {
  const pct = prev === 0 ? 0 : ((now - prev) / prev) * 100;
  const good = invert ? pct < 0 : pct >= 0;
  return (
    <span className={good ? "text-brand-700 font-semibold" : "text-expired font-semibold"}>
      {pct >= 0 ? "▲" : "▼"} {Math.abs(pct).toFixed(1)}%
    </span>
  );
}

export function Panel({ title, action, children, className = "" }: { title: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card min-w-0 ${className}`}>
      <header className="flex items-center justify-between gap-3 px-4 pt-4 pb-3">
        <h2 className="text-base font-semibold">{title}</h2>
        {action}
      </header>
      {children}
    </section>
  );
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`animate-pulse rounded-lg bg-ink-100 ${className}`} />;
}

export function PageHeader({ eyebrow, title, children }: { eyebrow?: string; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
      <div>
        {eyebrow && <div className="eyebrow mb-1">{eyebrow}</div>}
        <h1 className="text-2xl sm:text-3xl font-bold">{title}</h1>
      </div>
      {children && <div className="flex flex-wrap gap-2">{children}</div>}
    </div>
  );
}
