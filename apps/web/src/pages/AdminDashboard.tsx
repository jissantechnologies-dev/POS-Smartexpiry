import { useState } from "react";
import { Link } from "react-router";
import { formatINRShort, formatINRWhole } from "@smartexpiry/shared";
import { ColumnChart } from "@/components/Charts";
import { Badge, Kpi, PageHeader, Panel, Skeleton } from "@/components/ui";
import { ErrorNote, fmtDateTime } from "@/components/forms";
import { usePlatformDashboard, type IntegrationHealth } from "@/lib/reports";

const HEALTH_TONE: Record<IntegrationHealth["state"], "good" | "warn" | "bad" | "neutral"> = {
  Healthy: "good", "Needs attention": "warn", Failing: "bad", Off: "neutral",
};
const SERIES = [
  { id: "gmv", label: "Value billed", money: true },
  { id: "bills", label: "Bills", money: false },
  { id: "imported", label: "Imported bills", money: false },
] as const;

const ago = (iso: string | null) => {
  if (!iso) return "never used";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

/** Super Admin home: live platform figures (Phase 10). */
export default function AdminDashboard() {
  const { data, isLoading, error } = usePlatformDashboard();
  const [series, setSeries] = useState<(typeof SERIES)[number]["id"]>("gmv");
  const s = SERIES.find((x) => x.id === series)!;

  return (
    <>
      <PageHeader eyebrow="SmartExpiry platform" title="Platform overview">
        <Link to="/admin/usage" className="btn-outline">Usage report</Link>
        <Link to="/admin/retailers" className="btn-primary">Manage retailers</Link>
      </PageHeader>
      {!!data?.kpis.pending && (
        <Link to="/admin/retailers" className="mb-6 flex items-center justify-between gap-4 rounded-xl border border-soon/30 bg-soon-bg px-4 py-3 text-sm text-soon hover:border-soon">
          <span><b>{data.kpis.pending} retailer{data.kpis.pending === 1 ? "" : "s"}</b> waiting for approval</span><span className="font-semibold">Review →</span>
        </Link>
      )}

      {error ? <ErrorNote error={error} /> : isLoading || !data ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-28" />)}</div>
      ) : (
        <div className="grid gap-5">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi label="Active retailers" value={String(data.kpis.activeRetailers)} sub={`${data.kpis.stores} stores · ${data.kpis.pending} awaiting approval`} />
            <Kpi label="Monthly recurring revenue" value={formatINRShort(data.kpis.mrrPaise)} sub="Active paid subscriptions" />
            <Kpi label="Billed, last 30 days" value={formatINRShort(data.kpis.gmv30dPaise)} sub={`${data.kpis.bills30d.toLocaleString("en-IN")} bills across all retailers`} />
            <Kpi label="App customers" value={data.kpis.customers.toLocaleString("en-IN")} sub={`+${data.kpis.customersNew7d.toLocaleString("en-IN")} in the last 7 days`} />
          </div>

          <div className="grid gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            <Panel
              title={`${s.label}, last 30 days`}
              action={
                <select className="input h-8 w-auto text-xs" aria-label="Chart" value={series} onChange={(e) => setSeries(e.target.value as typeof series)}>
                  {SERIES.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                </select>
              }
            >
              <div className="px-4 pb-4">
                <ColumnChart
                  data={data.series.map((d) => ({ label: d.date.slice(8), value: d[series] }))}
                  format={(v) => (s.money ? formatINRWhole(v) : v.toLocaleString("en-IN"))}
                  tickFormat={(v) => (v === 0 ? "0" : s.money ? formatINRShort(v) : v.toLocaleString("en-IN"))}
                />
                <p className="mt-2 text-xs text-ink-500">
                  Reminders sent in the last 24 h: <b className="text-ink-700">{data.kpis.reminders24h.toLocaleString("en-IN")}</b>
                  {data.kpis.pushDeliveredPct !== null && <> · {data.kpis.pushDeliveredPct.toFixed(1)}% of pushes delivered</>}
                </p>
              </div>
            </Panel>
            <Panel title="Integration health" action={<span className="text-xs text-ink-500">last 24 h</span>}>
              {data.integrations.length === 0 ? <p className="px-4 pb-5 text-sm text-ink-500">No POS connections yet.</p> : (
                <ul className="divide-y divide-ink-200 text-sm">
                  {data.integrations.map((i) => (
                    <li key={i.id} className="px-4 py-3 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1">
                      <span className="font-medium truncate">{i.name}</span>
                      <Badge tone={HEALTH_TONE[i.state]}>{i.state}</Badge>
                      <span className="text-xs text-ink-500 truncate">{i.tenant} · {ago(i.lastUsedAt)}</span>
                      <span className="text-xs text-ink-500 tabular text-right whitespace-nowrap">
                        {i.received24h} in{i.successRate !== null && ` · ${i.successRate.toFixed(1)}% ok`} · {i.queued} queued
                        {i.waitingForMapping > 0 && ` · ${i.waitingForMapping} to map`}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>

          <Panel title="Recent audit events" action={<Link to="/admin/audit" className="text-sm font-semibold text-brand-700 hover:underline">Open audit log →</Link>}>
            {data.audit.length === 0 ? <p className="px-4 pb-5 text-sm text-ink-500">Nothing recorded yet.</p> : (
              <ul className="divide-y divide-ink-200 text-sm">
                {data.audit.map((a) => (
                  <li key={a.id} className="flex gap-4 px-4 py-2.5">
                    <span className="w-32 shrink-0 text-xs text-ink-500 pt-0.5 tabular">{fmtDateTime(a.at)}</span>
                    <span className="min-w-0">
                      <span className="block font-mono text-xs">{a.action} <span className="text-ink-500">· {a.entity}</span></span>
                      <span className="text-xs text-ink-500">{a.actor}{a.tenant ? ` · ${a.tenant}` : " · platform"}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      )}
    </>
  );
}
