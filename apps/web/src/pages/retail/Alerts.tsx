import { useState } from "react";
import { Link } from "react-router";
import { AlertTriangle, BellOff, CalendarClock, Check, PackageMinus, RefreshCw } from "lucide-react";
import { ALERT_TYPE_LABEL, type AlertType, type Permission } from "@smartexpiry/shared";
import { Badge, PageHeader, Panel, Skeleton, fmtDate } from "@/components/ui";
import { Empty, ErrorNote, fmtDateTime } from "@/components/forms";
import { useAuth } from "@/auth/AuthContext";
import { fmtQty } from "@/lib/catalogue";
import { useAcknowledge, useAlerts, useScanAlerts, type AlertItem } from "@/lib/inventory";

const ICON: Record<AlertType, typeof AlertTriangle> = { EXPIRED_ON_HAND: AlertTriangle, NEAR_EXPIRY: CalendarClock, LOW_STOCK: PackageMinus };
const TONE: Record<AlertType, "bad" | "warn" | "info"> = { EXPIRED_ON_HAND: "bad", NEAR_EXPIRY: "warn", LOW_STOCK: "info" };

/** What to do about it, and where. */
function next(a: AlertItem, can: (p: Permission) => boolean): { to: string; label: string } | null {
  if (a.type === "LOW_STOCK") return can("purchases.create") ? { to: "/retail/purchases", label: "Order more" } : null;
  if (a.type === "EXPIRED_ON_HAND") return can("stock.adjust") ? { to: "/retail/inventory", label: "Write off" } : null;
  return { to: "/retail/expiry", label: "Plan markdown" };
}

export default function Alerts() {
  const { can } = useAuth();
  const [status, setStatus] = useState<"open" | "all">("open");
  const [type, setType] = useState<AlertType | "">("");
  const alerts = useAlerts(status);
  const ack = useAcknowledge();
  const scan = useScanAlerts();
  const items = (alerts.data?.items ?? []).filter((a) => !type || a.type === type);
  const by = (t: AlertType) => (alerts.data?.items ?? []).filter((a) => a.type === t && a.status !== "RESOLVED").length;

  return (
    <>
      <PageHeader eyebrow="Stock" title="Alerts">
        <button className="btn-outline" disabled={scan.isPending} onClick={() => scan.mutate()}>
          <RefreshCw size={16} className={scan.isPending ? "animate-spin" : ""} /> Check stock now
        </button>
      </PageHeader>
      {scan.data && <p className="mb-3 text-sm text-ink-500" role="status">Checked: {scan.data.raised} new, {scan.data.resolved} cleared.</p>}
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        {(["EXPIRED_ON_HAND", "NEAR_EXPIRY", "LOW_STOCK"] as const).map((t) => {
          const Icon = ICON[t];
          return (
            <button key={t} onClick={() => setType(type === t ? "" : t)} aria-pressed={type === t}
              className={`card flex items-center gap-3 p-4 text-left ${type === t ? "ring-2 ring-brand-500" : ""}`}>
              <Icon size={22} className={t === "EXPIRED_ON_HAND" ? "text-bad" : t === "NEAR_EXPIRY" ? "text-soon" : "text-brand-600"} aria-hidden="true" />
              <span><span className="block text-2xl font-bold tabular">{by(t)}</span><span className="text-sm text-ink-500">{ALERT_TYPE_LABEL[t]}</span></span>
            </button>
          );
        })}
      </div>
      <Panel title={type ? ALERT_TYPE_LABEL[type] : "All alerts"} action={
        <select className="input h-9 w-auto" value={status} onChange={(e) => setStatus(e.target.value as "open" | "all")} aria-label="Show">
          <option value="open">Open and acknowledged</option>
          <option value="all">Include cleared</option>
        </select>
      }>
        <ErrorNote error={alerts.error ?? ack.error ?? scan.error} className="mx-4 mb-3" />
        {alerts.isLoading && <Skeleton className="mx-4 mb-4 h-48" />}
        {alerts.data && items.length === 0 && <Empty icon={BellOff} title="Nothing needs attention">Alerts clear themselves when stock is sold, written off or restocked.</Empty>}
        {items.length > 0 && (
          <ul className="divide-y divide-ink-200 border-t border-ink-200">
            {items.map((a) => {
              const Icon = ICON[a.type];
              const go = next(a, can);
              const d = a.detail;
              return (
                <li key={a.id} className={`flex flex-wrap items-start gap-3 px-4 py-3 ${a.status === "RESOLVED" ? "opacity-60" : ""}`}>
                  <Icon size={18} className={`mt-0.5 shrink-0 ${a.type === "EXPIRED_ON_HAND" ? "text-bad" : a.type === "NEAR_EXPIRY" ? "text-soon" : "text-brand-600"}`} aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">{a.title}</div>
                    <div className="text-xs text-ink-500">
                      {[
                        d.qty != null && d.uom ? `${fmtQty(d.qty, d.uom)} on hand` : null,
                        d.reorderLevel != null ? `reorder at ${d.reorderLevel}` : null,
                        d.expiryDate ? `expiry ${fmtDate(d.expiryDate)}` : null,
                        d.window ? `${d.window}-day window` : null,
                        `raised ${fmtDateTime(a.createdAt)}`,
                      ].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {a.status === "ACKNOWLEDGED" && <Badge>Seen</Badge>}
                    {a.status === "RESOLVED" && <Badge tone="good">Cleared</Badge>}
                    {a.status === "OPEN" && <Badge tone={TONE[a.type]}>New</Badge>}
                    {go && a.status !== "RESOLVED" && <Link to={go.to} className="btn-outline h-8 px-2 text-xs">{go.label}</Link>}
                    {a.status === "OPEN" && (
                      <button className="btn-ghost h-8 px-2 text-xs" disabled={ack.isPending} onClick={() => ack.mutate(a.id)}><Check size={14} /> Mark seen</button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </>
  );
}
