import { useState } from "react";
import { useSearchParams } from "react-router";
import { BarChart3 } from "lucide-react";
import type { Permission } from "@smartexpiry/shared";
import { PageHeader } from "@/components/ui";
import { Empty } from "@/components/forms";
import { PeriodPicker, ReportBody, addDays, defaultPeriod, todayIst, type Period } from "@/components/ReportView";
import { useAuth } from "@/auth/AuthContext";
import { useStores } from "@/lib/queries";
import { downloadReport, useReport } from "@/lib/reports";

type TabId = "sales" | "gst" | "best-sellers" | "stores" | "stock-value" | "expiry" | "wastage" | "purchases";
interface TabDef { id: TabId; label: string; needs: Permission; period: "range" | "month" | "none"; blurb: string }

const TABS: TabDef[] = [
  { id: "sales", label: "Sales", needs: "sales.read", period: "range", blurb: "Net sales by day, store, cashier, category, payment mode or hour, against the period before." },
  { id: "gst", label: "GST", needs: "sales.read", period: "month", blurb: "Outward supplies laid out like GSTR-1: by rate, B2B, B2C large and small, credit notes, HSN and documents." },
  { id: "best-sellers", label: "Best sellers", needs: "sales.read", period: "range", blurb: "What sold most by value, quantity or margin, and what's in stock but didn't sell." },
  { id: "stores", label: "Store comparison", needs: "sales.read", period: "range", blurb: "Stores side by side: sales, average bill, returns, wastage, app linking and stock." },
  { id: "stock-value", label: "Stock value", needs: "stock.read", period: "none", blurb: "Stock on hand now, at cost, selling price and MRP." },
  { id: "expiry", label: "Near expiry", needs: "stock.read", period: "none", blurb: "Expired and soon-to-expire batches, with their value and what to do." },
  { id: "wastage", label: "Wastage", needs: "stock.read", period: "range", blurb: "Stock written off, at cost, by reason, category, store and product." },
  { id: "purchases", label: "Purchases", needs: "goods.receive", period: "range", blurb: "Goods received by supplier, with input GST." },
];

const SALES_BY = [
  { id: "day", label: "Day" }, { id: "store", label: "Store" }, { id: "cashier", label: "Cashier" },
  { id: "category", label: "Category" }, { id: "payment", label: "Payment mode" }, { id: "hour", label: "Hour of day" },
] as const;

const lastMonth = () => addDays(`${todayIst().slice(0, 7)}-01`, -1).slice(0, 7);

/** Retailer reports (M9). Every table downloads as CSV. */
export default function Reports() {
  const { can } = useAuth();
  const tabs = TABS.filter((t) => can("reports.read") && can(t.needs));
  const [params, setParams] = useSearchParams();
  const tab = tabs.find((t) => t.id === params.get("r")) ?? tabs[0];
  const [period, setPeriod] = useState<Period>(defaultPeriod);
  const [month, setMonth] = useState(lastMonth);
  const [storeId, setStoreId] = useState("");
  const [by, setBy] = useState<(typeof SALES_BY)[number]["id"]>("day");
  const [sort, setSort] = useState<"value" | "qty" | "margin">("value");
  const [within, setWithin] = useState(30);
  const stores = useStores(tabs.length > 0);

  const query: Record<string, string | number | undefined> = { storeId: storeId || undefined };
  if (tab?.period === "range") Object.assign(query, period);
  if (tab?.period === "month") query.month = month;
  if (tab?.id === "sales") query.by = by;
  if (tab?.id === "best-sellers") Object.assign(query, { sort, limit: 50 });
  if (tab?.id === "expiry") query.withinDays = within;
  const path = `/reports/${tab?.id ?? "sales"}`;
  const report = useReport(path, query, !!tab);

  if (!tab) {
    return (
      <>
        <PageHeader eyebrow="Reports" title="Reports" />
        <Empty icon={BarChart3} title="No reports for your role">Reports are for owners, store managers and inventory managers.</Empty>
      </>
    );
  }

  return (
    <>
      <PageHeader eyebrow="Reports" title={tab.label}>
        {(stores.data?.length ?? 0) > 1 && (
          <select className="input h-9 w-auto" aria-label="Store" value={storeId} onChange={(e) => setStoreId(e.target.value)}>
            <option value="">{report.data && report.data.stores.length < (stores.data?.length ?? 0) ? "My stores" : "All stores"}</option>
            {stores.data?.filter((s) => !report.data || report.data.stores.some((x) => x.id === s.id)).map((s) => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}
          </select>
        )}
      </PageHeader>

      <div className="mb-4 flex gap-1 overflow-x-auto no-scrollbar border-b border-ink-200" role="tablist" aria-label="Report">
        {tabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab.id === t.id} onClick={() => setParams({ r: t.id }, { replace: true })}
            className={`-mb-px whitespace-nowrap border-b-2 px-4 py-2 text-sm font-semibold ${tab.id === t.id ? "border-brand-600 text-brand-800" : "border-transparent text-ink-500 hover:text-ink-900"}`}>
            {t.label}
          </button>
        ))}
      </div>

      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-500 max-w-2xl">{tab.blurb}</p>
        <div className="flex flex-wrap items-center gap-2">
          {tab.id === "sales" && (
            <select className="input h-9 w-auto" aria-label="Group by" value={by} onChange={(e) => setBy(e.target.value as typeof by)}>
              {SALES_BY.map((b) => <option key={b.id} value={b.id}>By {b.label.toLowerCase()}</option>)}
            </select>
          )}
          {tab.id === "best-sellers" && (
            <select className="input h-9 w-auto" aria-label="Rank by" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
              <option value="value">Rank by sales</option><option value="qty">Rank by quantity</option><option value="margin">Rank by margin</option>
            </select>
          )}
          {tab.id === "expiry" && (
            <select className="input h-9 w-auto" aria-label="Expiring within" value={within} onChange={(e) => setWithin(Number(e.target.value))}>
              {[7, 15, 30, 60, 90].map((d) => <option key={d} value={d}>Expired or within {d} days</option>)}
            </select>
          )}
          {tab.period === "range" && <PeriodPicker value={period} onChange={setPeriod} />}
          {tab.period === "month" && (
            <label className="flex items-center gap-2 text-sm text-ink-700">Tax period
              <input type="month" className="input h-9 w-auto" value={month} max={todayIst().slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} />
            </label>
          )}
        </div>
      </div>

      <ReportBody report={report.data} loading={report.isFetching} error={report.error} onDownload={(section) => downloadReport(path, query, section)} />
    </>
  );
}
