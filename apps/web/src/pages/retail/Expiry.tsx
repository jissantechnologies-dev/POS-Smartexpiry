import { useState } from "react";
import { CalendarCheck, Pencil } from "lucide-react";
import { formatINR } from "@smartexpiry/shared";
import { ExpiryPill, Kpi, PageHeader, Panel, Skeleton } from "@/components/ui";
import { Empty, ErrorNote } from "@/components/forms";
import { useAuth } from "@/auth/AuthContext";
import { useStores } from "@/lib/queries";
import { BUCKET_LABEL, fmtQty, useExpiring, type Bucket, type ExpiringItem } from "@/lib/catalogue";
import { ExpiryDialog, ItemDialog } from "./Products";

const WINDOWS = [7, 15, 30, 60, 90];

/** Expiry watch (FR-EXP): every stocked batch inside the window, expired stock first. */
export default function Expiry() {
  const { can } = useAuth();
  const stores = useStores();
  const [days, setDays] = useState(30);
  const [storeId, setStoreId] = useState("");
  const [bucket, setBucket] = useState<Bucket | "">("");
  const data = useExpiring(days, storeId || undefined);
  const [open, setOpen] = useState<string | null>(null);
  const [fix, setFix] = useState<ExpiringItem | null>(null);
  const s = data.data;
  const items = (s?.items ?? []).filter((i) => !bucket || i.bucket === bucket);
  const tile = (b: Bucket, tone?: "warn" | "bad") => s && (
    <button className={`text-left rounded-xl ${bucket === b ? "ring-2 ring-brand-500" : ""}`} aria-pressed={bucket === b} onClick={() => setBucket(bucket === b ? "" : b)}>
      <Kpi label={BUCKET_LABEL[b]} value={`${s.summary[b]} batch${s.summary[b] === 1 ? "" : "es"}`} sub={`${formatINR(s.valuePaise[b])} at cost`} tone={s.summary[b] ? tone : undefined} />
    </button>
  );

  return (
    <>
      <PageHeader eyebrow="Stock" title="Expiry watch">
        {stores.data && stores.data.length > 1 && (
          <select className="input h-10 w-auto" value={storeId} onChange={(e) => setStoreId(e.target.value)} aria-label="Store">
            <option value="">All my stores</option>
            {stores.data.map((st) => <option key={st.id} value={st.id}>{st.code} · {st.name}</option>)}
          </select>
        )}
        <select className="input h-10 w-auto" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Window">
          {WINDOWS.map((w) => <option key={w} value={w}>Next {w} days</option>)}
        </select>
      </PageHeader>

      <ErrorNote error={data.error} className="mb-4" />
      {data.isLoading && <Skeleton className="h-24 mb-6" />}
      {s && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
          {tile("expired", "bad")}{tile("7d", "warn")}{tile("15d", "warn")}{tile("30d")}
        </div>
      )}

      <Panel title={bucket ? BUCKET_LABEL[bucket] : `Expiring by ${s ? new Date(s.until).toLocaleDateString("en-IN", { day: "2-digit", month: "short" }) : "…"}`}
        action={bucket && <button className="btn-ghost h-8 text-sm" onClick={() => setBucket("")}>Show all</button>}>
        {s && items.length === 0 && <Empty icon={CalendarCheck} title="Nothing expiring in this window">Good news. Widen the window to plan further ahead.</Empty>}
        {items.length > 0 && (
          <div className="overflow-x-auto border-t border-ink-200">
            <table className="w-full text-sm">
              <thead className="bg-ink-50 text-left text-xs text-ink-500">
                <tr>
                  <th className="px-4 py-2 font-semibold">Product</th><th className="px-3 py-2 font-semibold">Batch</th>
                  <th className="px-3 py-2 font-semibold">Where</th><th className="px-3 py-2 font-semibold text-right">On hand</th>
                  <th className="px-3 py-2 font-semibold text-right">Value</th><th className="px-3 py-2 font-semibold">Expiry</th><th className="px-3 py-2"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-200">
                {items.map((i) => (
                  <tr key={`${i.batchId}-${i.location.id}`} className={i.bucket === "expired" ? "bg-expired-bg/40" : ""}>
                    <td className="px-4 py-2.5">
                      <button className="text-left font-semibold hover:underline" onClick={() => setOpen(i.listingId)}>{i.product.name}</button>
                      <div className="text-xs text-ink-500">{i.product.category}</div>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs">{i.batchNo}</td>
                    <td className="px-3 py-2.5 text-xs">{i.store.code} · {i.location.name}</td>
                    <td className="px-3 py-2.5 text-right tabular font-semibold">{fmtQty(i.qty, i.product.uom)}</td>
                    <td className="px-3 py-2.5 text-right tabular">{formatINR(i.valuePaise)}</td>
                    <td className="px-3 py-2.5"><ExpiryPill date={i.expiryDate} /></td>
                    <td className="px-3 py-2.5 text-right">
                      {can("batches.manage") && <button className="btn-ghost h-8 px-2 text-xs" onClick={() => setFix(i)}><Pencil size={14} /> Correct date</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="px-4 py-3 text-xs text-ink-500 border-t border-ink-200">
          Expired batches are never offered at the till. Markdowns, wastage and returns to supplier arrive with Purchases and inventory (Phase 5).
        </p>
      </Panel>

      {open && <ItemDialog listingId={open} onClose={() => setOpen(null)} />}
      {fix && <ExpiryDialog batch={{ id: fix.batchId, batchNo: fix.batchNo, expiryDate: fix.expiryDate }} onClose={() => setFix(null)} />}
    </>
  );
}
