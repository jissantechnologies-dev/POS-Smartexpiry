import { Link } from "react-router";
import { ArrowRight, Download, PackageMinus, ShoppingCart, Smartphone } from "lucide-react";
import { formatINRShort, formatINRWhole, formatINR, daysUntil, parseLocalDate } from "@smartexpiry/shared";
import { ColumnChart, BarList } from "@/components/Charts";
import { Badge, Delta, ExpiryPill, Kpi, PageHeader, Panel, Skeleton, fmtDate } from "@/components/ui";
import { useRetailerDashboard } from "@/lib/queries";
import { useAuth } from "@/auth/AuthContext";

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

export default function RetailDashboard() {
  const { user } = useAuth();
  const { data, isLoading } = useRetailerDashboard();
  const today = new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" });

  return (
    <>
      <PageHeader eyebrow={today} title={`${greeting()}, ${user?.name.split(" ")[0]}`}>
        <button className="btn-outline"><Download size={16} /> Export</button>
        <Link to="/pos" className="btn-primary"><ShoppingCart size={16} /> Open POS</Link>
      </PageHeader>

      {isLoading || !data ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-28" />)}</div>
      ) : (
        <div className="grid gap-5">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi label="Sales today" value={formatINRShort(data.kpis.salesToday)} sub={<>{data.kpis.billsToday.toLocaleString("en-IN")} bills · avg {formatINRWhole(data.kpis.avgBill)} · so far</>} />
            <Kpi label="Expiring in 7 days" value={formatINRShort(data.kpis.nearExpiry7dValue)} tone="warn" sub={`${data.kpis.nearExpiryBatches} batches across 5 stores, at cost`} />
            <Kpi label="Wastage this month" value={formatINRShort(data.kpis.wastageMonth)} sub={<><Delta now={data.kpis.wastageMonth} prev={data.kpis.wastageLastMonth} invert /> vs last month</>} />
            <Kpi label="Customers on SmartExpiry" value={data.kpis.linkedCustomers.toLocaleString("en-IN")} sub={`${data.kpis.remindersSent7d.toLocaleString("en-IN")} reminders sent this week`} />
          </div>

          <div className="grid gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
            <Panel title="Net sales, last 14 days" action={<span className="text-xs text-ink-500">All stores · today in progress</span>}>
              <div className="px-4 pb-4">
                <ColumnChart
                  data={data.sales.map((s) => ({ label: parseLocalDate(s.date).toLocaleDateString("en-IN", { day: "numeric", month: "short" }), value: s.sales }))}
                  format={formatINRWhole}
                  tickFormat={(v) => (v === 0 ? "0" : formatINRShort(v))}
                />
              </div>
            </Panel>
            <Panel title="Store performance today">
              <div className="px-4 pb-4">
                <BarList rows={data.stores.map((s) => ({ label: s.name, value: s.salesToday, sub: `${s.bills} bills` }))} format={formatINRShort} />
              </div>
            </Panel>
          </div>

          <div className="grid gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
            <Panel title="Batches needing action" action={<Link to="/retail/expiry" className="text-sm font-semibold text-brand-600 hover:underline inline-flex items-center gap-1">Expiry watch <ArrowRight size={14} /></Link>}>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-ink-50 text-left text-xs text-ink-500">
                    <tr>
                      <th className="px-4 py-2 font-semibold">Product · batch</th>
                      <th className="px-4 py-2 font-semibold">Store</th>
                      <th className="px-4 py-2 font-semibold">Expiry</th>
                      <th className="px-4 py-2 font-semibold text-right">Qty</th>
                      <th className="px-4 py-2 font-semibold text-right">Value</th>
                      <th className="px-4 py-2 font-semibold">Suggested action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-ink-200">
                    {data.expiring.map((b) => {
                      const d = daysUntil(b.expiryDate);
                      return (
                        <tr key={b.batchNo + b.store} className="hover:bg-ink-50">
                          <td className="px-4 py-2.5 min-w-[240px]">
                            <div className="font-medium">{b.product}</div>
                            <div className="text-xs text-ink-500 font-mono">{b.batchNo} · {fmtDate(b.expiryDate)}</div>
                          </td>
                          <td className="px-4 py-2.5 whitespace-nowrap">{b.store}</td>
                          <td className="px-4 py-2.5"><ExpiryPill date={b.expiryDate} /></td>
                          <td className="px-4 py-2.5 text-right tabular">{b.qty}</td>
                          <td className="px-4 py-2.5 text-right tabular whitespace-nowrap">{formatINR(b.value)}</td>
                          <td className="px-4 py-2.5">
                            {d < 0 ? <Badge tone="bad"><PackageMinus size={12} /> Write off</Badge>
                              : d <= 2 ? <Badge tone="warn">Mark down 30%</Badge>
                              : d <= 7 ? <Badge tone="info">Move to front</Badge>
                              : <Badge>Return to supplier</Badge>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Panel>

            <div className="grid gap-5 content-start">
              <Panel title="Low stock">
                <ul className="divide-y divide-ink-200 text-sm">
                  {data.lowStock.map((l) => (
                    <li key={l.product + l.store} className="flex items-center justify-between gap-3 px-4 py-2.5">
                      <span className="min-w-0"><span className="block font-medium truncate">{l.product}</span><span className="text-xs text-ink-500">{l.store}</span></span>
                      <span className="text-right whitespace-nowrap tabular"><b className="text-soon">{l.qty}</b> <span className="text-xs text-ink-500">/ reorder at {l.reorder}</span></span>
                    </li>
                  ))}
                </ul>
                <div className="p-4 pt-2"><button className="btn-outline w-full">Create purchase order</button></div>
              </Panel>
              <section className="rounded-xl bg-brand-900 text-white p-5">
                <Smartphone className="text-brand-300" />
                <h2 className="mt-3 text-lg font-semibold">Customers linked today: 38</h2>
                <p className="mt-1 text-sm text-brand-100">Ask for the mobile number at billing. Customers who opt in get their items and expiry reminders in the SmartExpiry app.</p>
              </section>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
