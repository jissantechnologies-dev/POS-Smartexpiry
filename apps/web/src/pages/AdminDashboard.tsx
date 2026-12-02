import { useState } from "react";
import { Link } from "react-router";
import { Check, Plus, Search } from "lucide-react";
import { formatINRShort, formatINRWhole } from "@smartexpiry/shared";
import { ColumnChart } from "@/components/Charts";
import { Badge, Delta, Kpi, PageHeader, Panel, Skeleton, fmtDate } from "@/components/ui";
import { usePlatformDashboard, usePlatformOverview } from "@/lib/queries";
import type { TenantRow } from "@/mocks/data";

const STATUS_TONE: Record<TenantRow["status"], "good" | "warn" | "bad" | "info" | "neutral"> = {
  Active: "good", Trial: "info", "Pending approval": "warn", "Past due": "bad", Suspended: "bad",
};

export default function AdminDashboard() {
  const { data, isLoading } = usePlatformDashboard();
  const [q, setQ] = useState("");
  const [approved, setApproved] = useState<string[]>([]);
  const live = usePlatformOverview();
  const pending = live.data?.tenantsByStatus.PENDING ?? 0;

  return (
    <>
      <PageHeader eyebrow="SmartExpiry platform" title="Platform overview">
        <Link to="/admin/retailers" className="btn-primary">Manage retailers</Link>
      </PageHeader>
      {pending > 0 && (
        <Link to="/admin/retailers" className="mb-6 flex items-center justify-between gap-4 rounded-xl border border-soon/30 bg-soon-bg px-4 py-3 text-sm text-soon hover:border-soon">
          <span><b>{pending} retailer{pending === 1 ? "" : "s"}</b> waiting for approval</span><span className="font-semibold">Review →</span>
        </Link>
      )}
      <p className="mb-4 text-xs text-ink-500">Charts and tables below are sample data until the reports phase. Retailers, subscriptions and the count above are live.</p>

      {isLoading || !data ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-28" />)}</div>
      ) : (
        <div className="grid gap-5">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi label="Active retailers" value={String(data.kpis.activeRetailers)} sub={`${data.kpis.stores} stores · ${data.kpis.pending} awaiting approval`} />
            <Kpi label="Monthly recurring revenue" value={formatINRShort(data.kpis.mrr)} sub={<><Delta now={data.kpis.mrr} prev={data.kpis.mrrPrev} /> vs last month</>} />
            <Kpi label="App customers" value={data.kpis.customers.toLocaleString("en-IN")} sub={`+${data.kpis.customersNew7d.toLocaleString("en-IN")} in the last 7 days`} />
            <Kpi label="Reminders, last 24 h" value={data.kpis.reminders24h.toLocaleString("en-IN")} sub={`${(data.kpis.deliveryRate * 100).toFixed(1)}% delivered`} />
          </div>

          <div className="grid gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            <Panel title="MRR, last 12 months">
              <div className="px-4 pb-4">
                <ColumnChart data={data.mrr.map((m) => ({ label: m.month, value: m.mrr }))} format={formatINRWhole} tickFormat={(v) => (v === 0 ? "0" : formatINRShort(v))} />
              </div>
            </Panel>
            <Panel title="Integration health">
              <ul className="divide-y divide-ink-200 text-sm">
                {data.integrations.map((i) => (
                  <li key={i.id} className="px-4 py-3 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1">
                    <span className="font-medium truncate">{i.connection}</span>
                    <Badge tone={i.state === "Healthy" ? "good" : i.state === "Degraded" ? "warn" : "bad"}>
                      <span className={`h-1.5 w-1.5 rounded-full ${i.state === "Healthy" ? "bg-brand-600" : i.state === "Degraded" ? "bg-soon" : "bg-expired"}`} />
                      {i.state}
                    </Badge>
                    <span className="text-xs text-ink-500 truncate">{i.tenant}</span>
                    <span className="text-xs text-ink-500 tabular text-right whitespace-nowrap">
                      {i.lastEventMins === 0 ? "now" : i.lastEventMins < 60 ? `${i.lastEventMins} min ago` : `${Math.round(i.lastEventMins / 60)} h ago`} · {(i.successRate * 100).toFixed(1)}% ok · {i.backlog} queued
                    </span>
                  </li>
                ))}
              </ul>
            </Panel>
          </div>

          <Panel
            title="Retailers"
            action={
              <label className="relative">
                <Search size={15} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-400" />
                <input className="input h-9 pl-8 w-48 sm:w-64" placeholder="Search retailers" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search retailers" />
              </label>
            }
          >
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-ink-50 text-left text-xs text-ink-500">
                  <tr>
                    {["Retailer", "Offering", "Hosting", "Stores", "MRR", "Joined", "Status", ""].map((h) => <th key={h} className="px-4 py-2 font-semibold whitespace-nowrap">{h}</th>)}
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-200">
                  {data.tenants.filter((t) => t.name.toLowerCase().includes(q.toLowerCase()) || t.city.toLowerCase().includes(q.toLowerCase())).map((t) => {
                    const status = approved.includes(t.id) ? "Trial" : t.status;
                    return (
                      <tr key={t.id} className="hover:bg-ink-50">
                        <td className="px-4 py-2.5"><div className="font-medium">{t.name}</div><div className="text-xs text-ink-500">{t.city}</div></td>
                        <td className="px-4 py-2.5 whitespace-nowrap">{t.offering}</td>
                        <td className="px-4 py-2.5 whitespace-nowrap">{t.tier} · {t.plan}</td>
                        <td className="px-4 py-2.5 tabular">{t.stores}</td>
                        <td className="px-4 py-2.5 tabular whitespace-nowrap">{t.mrr ? formatINRWhole(t.mrr) : "–"}</td>
                        <td className="px-4 py-2.5 whitespace-nowrap">{fmtDate(t.joined)}</td>
                        <td className="px-4 py-2.5"><Badge tone={STATUS_TONE[status]}>{status}</Badge></td>
                        <td className="px-4 py-2.5 text-right">
                          {status === "Pending approval" && (
                            <button className="btn-primary h-8 px-3 text-xs" onClick={() => setApproved([...approved, t.id])}><Check size={14} /> Approve</button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Panel>

          <Panel title="Recent audit events">
            <ul className="divide-y divide-ink-200 text-sm">
              {data.audit.map((a, i) => (
                <li key={i} className="flex gap-4 px-4 py-2.5">
                  <span className="font-mono text-xs text-ink-500 pt-0.5 tabular">{a.at}</span>
                  <span className="min-w-0"><span className="block">{a.action}</span><span className="text-xs text-ink-500">{a.actor} · {a.tenant}</span></span>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
      )}
    </>
  );
}
