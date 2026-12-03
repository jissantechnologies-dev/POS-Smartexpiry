import { useState } from "react";
import { Link } from "react-router";
import { ArrowRight, BarChart3, PackageMinus, ShoppingCart, Smartphone } from "lucide-react";
import { formatINR, formatINRShort, formatINRWhole, parseLocalDate } from "@smartexpiry/shared";
import { BarList, ColumnChart } from "@/components/Charts";
import { Badge, Delta, ExpiryPill, Kpi, PageHeader, Panel, Skeleton } from "@/components/ui";
import { ErrorNote, fmtDateTime } from "@/components/forms";
import { useAuth } from "@/auth/AuthContext";
import { useStores } from "@/lib/queries";
import { useRetailDashboard } from "@/lib/reports";

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;

/** Retailer home (Phase 10: live). Each part appears only if the role can see it. */
export default function RetailDashboard() {
  const { user, can } = useAuth();
  const [storeId, setStoreId] = useState("");
  const stores = useStores();
  const { data, isLoading, error, isFetching } = useRetailDashboard(storeId || undefined);
  const today = new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" });
  const sales = data?.sales, stock = data?.stock;
  const storeLabel = storeId ? stores.data?.find((s) => s.id === storeId)?.name ?? "This store" : "All your stores";

  return (
    <>
      <PageHeader eyebrow={today} title={`${greeting()}, ${user?.name.split(" ")[0]}`}>
        {(stores.data?.length ?? 0) > 1 && (
          <select className="input h-9 w-auto" aria-label="Store" value={storeId} onChange={(e) => setStoreId(e.target.value)}>
            <option value="">All stores</option>
            {stores.data?.map((s) => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}
          </select>
        )}
        {can("reports.read") && <Link to="/retail/reports" className="btn-outline"><BarChart3 size={16} /> Reports</Link>}
        {can("pos.bill") && <Link to="/pos" className="btn-primary"><ShoppingCart size={16} /> Open POS</Link>}
      </PageHeader>

      {error ? <ErrorNote error={error} /> : isLoading || !data ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-28" />)}</div>
      ) : (
        <div className={`grid gap-5 transition-opacity ${isFetching ? "opacity-70" : ""}`}>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {sales && (
              <Kpi label="Net sales today" value={formatINRShort(sales.today)}
                sub={<>{plural(sales.bills, "bill")} · avg {formatINRWhole(sales.avg)} · {sales.sameTimeYesterday ? <><Delta now={sales.today} prev={sales.sameTimeYesterday} /> vs this time yesterday</> : "so far"}</>} />
            )}
            {stock && (
              <Kpi label="Expiring in 7 days" value={formatINRShort(stock.next7.value)} tone={stock.next7.batches ? "warn" : undefined}
                sub={`${plural(stock.next7.batches, "batch", "batches")} at cost${stock.expired.batches ? ` · ${formatINRShort(stock.expired.value)} already expired` : ""}`} />
            )}
            {stock && (
              <Kpi label="Wastage this month" value={formatINRShort(stock.wastageMonth)}
                sub={stock.wastageLastMonth ? <><Delta now={stock.wastageMonth} prev={stock.wastageLastMonth} invert /> vs all of last month</> : "At cost"} />
            )}
            {sales && (
              <Kpi label="Customers on SmartExpiry" value={sales.customers.linked.toLocaleString("en-IN")}
                sub={`+${sales.customers.new7d.toLocaleString("en-IN")} in 7 days · ${plural(sales.linkedToday, "bill")} linked today`} />
            )}
          </div>

          {sales && (
            <div className="grid gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
              <Panel title="Net sales, last 14 days" action={<span className="text-xs text-ink-500">{storeLabel} · today so far</span>}>
                <div className="px-4 pb-4">
                  <ColumnChart
                    data={sales.series.map((s) => ({ label: parseLocalDate(s.date).toLocaleDateString("en-IN", { day: "numeric", month: "short" }), value: s.net }))}
                    format={formatINRWhole}
                    tickFormat={(v) => (v === 0 ? "0" : formatINRShort(v))}
                  />
                </div>
              </Panel>
              <Panel title="Stores today" action={can("reports.read") && <Link to="/retail/reports?r=stores" className="text-sm font-semibold text-brand-600 hover:underline">Compare</Link>}>
                <div className="px-4 pb-4">
                  {sales.stores.length
                    ? <BarList rows={sales.stores.map((s) => ({ label: s.name, value: s.sales, sub: plural(s.bills, "bill") }))} format={formatINRShort} />
                    : <p className="text-sm text-ink-500">No stores.</p>}
                </div>
              </Panel>
            </div>
          )}

          {stock && (
            <div className="grid gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
              <Panel title="Batches needing action" action={<Link to="/retail/expiry" className="text-sm font-semibold text-brand-600 hover:underline inline-flex items-center gap-1">Expiry watch <ArrowRight size={14} /></Link>}>
                {stock.expiring.length === 0 ? (
                  <p className="px-4 pb-5 text-sm text-ink-500">Nothing expires in the next 7 days.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead className="bg-ink-50 text-left text-xs text-ink-500">
                        <tr>
                          <th className="px-4 py-2 font-semibold">Product · batch</th>
                          <th className="px-4 py-2 font-semibold">Store</th>
                          <th className="px-4 py-2 font-semibold">Expiry</th>
                          <th className="px-4 py-2 font-semibold text-right">Qty</th>
                          <th className="px-4 py-2 font-semibold text-right">At cost</th>
                          <th className="px-4 py-2 font-semibold">Suggested action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-ink-200">
                        {stock.expiring.map((b) => (
                          <tr key={b.batchNo + b.store} className="hover:bg-ink-50">
                            <td className="px-4 py-2.5 min-w-[220px]">
                              <div className="font-medium">{b.product}</div>
                              <div className="text-xs text-ink-500 font-mono">{b.batchNo}</div>
                            </td>
                            <td className="px-4 py-2.5 whitespace-nowrap">{b.store}</td>
                            <td className="px-4 py-2.5"><ExpiryPill date={b.expiryDate} /></td>
                            <td className="px-4 py-2.5 text-right tabular whitespace-nowrap">{b.qty.toLocaleString("en-IN")} {b.uom === "PCS" ? "" : b.uom.toLowerCase()}</td>
                            <td className="px-4 py-2.5 text-right tabular whitespace-nowrap">{formatINR(b.value)}</td>
                            <td className="px-4 py-2.5">
                              {b.daysLeft < 0 ? <Badge tone="bad"><PackageMinus size={12} /> Write off</Badge>
                                : b.daysLeft <= 2 ? <Badge tone="warn">Mark down</Badge>
                                : <Badge tone="info">Move to front</Badge>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Panel>

              <div className="grid gap-5 content-start">
                <Panel title="Low stock" action={can("alerts.read") && <Link to="/retail/alerts" className="text-sm font-semibold text-brand-600 hover:underline">All alerts</Link>}>
                  {stock.lowStock.length === 0 ? <p className="px-4 pb-5 text-sm text-ink-500">Nothing is below its reorder level.</p> : (
                    <ul className="divide-y divide-ink-200 text-sm">
                      {stock.lowStock.map((l) => (
                        <li key={l.id} className="px-4 py-2.5">
                          <span className="block font-medium">{l.title}</span>
                          <span className="text-xs text-ink-500">{l.store} · {fmtDateTime(l.at)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {can("purchases.create") && <div className="p-4 pt-2"><Link to="/retail/purchases" className="btn-outline w-full">Raise a purchase order</Link></div>}
                </Panel>
                {sales && (
                  <section className="rounded-xl bg-brand-900 text-white p-5">
                    <Smartphone className="text-brand-300" aria-hidden="true" />
                    <h2 className="mt-3 text-lg font-semibold">Bills linked to the app today: {sales.linkedToday.toLocaleString("en-IN")}</h2>
                    <p className="mt-1 text-sm text-brand-100">Ask for the mobile number at billing. Customers who opt in get their items and expiry reminders in the SmartExpiry app.</p>
                  </section>
                )}
              </div>
            </div>
          )}

          {!sales && !stock && <p className="text-sm text-ink-500">Your role doesn't include sales or stock figures.</p>}
        </div>
      )}
    </>
  );
}
