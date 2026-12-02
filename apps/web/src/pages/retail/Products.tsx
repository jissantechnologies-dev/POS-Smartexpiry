import { useState, type FormEvent } from "react";
import { History, PackagePlus, PackageSearch, Pencil, Plus, ScanBarcode, Search } from "lucide-react";
import { formatINR } from "@smartexpiry/shared";
import { Badge, ExpiryPill, PageHeader, Panel, Skeleton, fmtDate } from "@/components/ui";
import { Dialog, Empty, ErrorNote, Field, SelectField, fieldErr, fmtDateTime } from "@/components/forms";
import { useAuth } from "@/auth/AuthContext";
import { useStores } from "@/lib/queries";
import { ApiError } from "@/lib/api";
import {
  fmtQty, lookupCode, paiseToRupees, rupeesToPaise, useAddBatch, useAddListing, useCatalogue, useCatalogueItem, useCorrectExpiry,
  useMovements, useProductSearch, useProposeProduct, useStockLocations, useUpdateListing,
  type BatchRow, type CatalogueRow, type DateWarning, type MasterProduct, type Uom,
} from "@/lib/catalogue";

type Filter = "all" | "low" | "soon" | "expired";
const FILTERS: [Filter, string][] = [["all", "All"], ["soon", "Expiring in 30 days"], ["expired", "Expired on hand"], ["low", "Low stock"]];

/** Opens the right next step for a scanned or typed code. */
type Next =
  | { kind: "item"; listingId: string; batch?: { batchNo?: string; expiryDate?: string; mfgDate?: string } }
  | { kind: "list"; product?: MasterProduct }
  | { kind: "propose"; gtin?: string };

export default function Products() {
  const { can } = useAuth();
  const stores = useStores();
  const [q, setQ] = useState("");
  const [storeId, setStoreId] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const list = useCatalogue(q, storeId || undefined);
  const [next, setNext] = useState<Next | null>(null);

  const rows = (list.data ?? []).filter((r) =>
    filter === "low" ? r.lowStock
      : filter === "soon" ? ["7d", "15d", "30d"].includes(r.nearestBucket)
      : filter === "expired" ? r.expiredQty > 0
      : true);

  return (
    <>
      <PageHeader eyebrow="Stock" title="Products">
        {can("catalogue.manage") && <button className="btn-primary" onClick={() => setNext({ kind: "list" })}><Plus size={16} /> Add to catalogue</button>}
      </PageHeader>

      <ScanBox onResult={setNext} />

      <Panel title={list.data ? `Catalogue (${rows.length}${rows.length !== list.data.length ? ` of ${list.data.length}` : ""})` : "Catalogue"}
        action={stores.data && stores.data.length > 1 && (
          <select className="input h-9 w-auto" value={storeId} onChange={(e) => setStoreId(e.target.value)} aria-label="Stock for store">
            <option value="">All my stores</option>
            {stores.data.map((s) => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}
          </select>
        )}>
        <div className="flex flex-wrap items-center gap-2 px-4 pb-3">
          <label className="relative flex-1 min-w-[220px]">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" aria-hidden="true" />
            <input className="input pl-9" placeholder="Name, brand, barcode, SKU or PLU" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search catalogue" />
          </label>
          <div className="flex flex-wrap gap-1" role="group" aria-label="Filter">
            {FILTERS.map(([f, label]) => (
              <button key={f} className={`btn h-9 px-3 ${filter === f ? "bg-brand-600 text-white" : "btn-outline"}`} aria-pressed={filter === f} onClick={() => setFilter(f)}>{label}</button>
            ))}
          </div>
        </div>
        <ErrorNote error={list.error} className="mx-4 mb-3" />
        {list.isLoading && <Skeleton className="mx-4 mb-4 h-64" />}
        {list.data && rows.length === 0 && <Empty icon={PackageSearch} title="Nothing here">Try another search or filter.</Empty>}
        {rows.length > 0 && (
          <div className="overflow-x-auto border-t border-ink-200">
            <table className="w-full text-sm">
              <thead className="bg-ink-50 text-left text-xs text-ink-500">
                <tr>
                  <th className="px-4 py-2 font-semibold">Product</th>
                  <th className="px-3 py-2 font-semibold">Code</th>
                  <th className="px-3 py-2 font-semibold text-right">Price</th>
                  <th className="px-3 py-2 font-semibold text-right">GST</th>
                  <th className="px-3 py-2 font-semibold text-right">Sellable stock</th>
                  <th className="px-4 py-2 font-semibold">Next expiry</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-200">
                {rows.map((r) => <Row key={r.id} r={r} onOpen={() => setNext({ kind: "item", listingId: r.id })} />)}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {next?.kind === "item" && <ItemDialog listingId={next.listingId} prefill={next.batch} onClose={() => setNext(null)} />}
      {next?.kind === "list" && <ListingDialog preset={next.product} onClose={() => setNext(null)} onPropose={(gtin) => setNext({ kind: "propose", gtin })}
        onDone={(id) => setNext({ kind: "item", listingId: id })} />}
      {next?.kind === "propose" && <ProposeDialog gtin={next.gtin} onClose={() => setNext(null)} onUse={(p) => setNext({ kind: "list", product: p })} />}
    </>
  );
}

function Row({ r, onOpen }: { r: CatalogueRow; onOpen: () => void }) {
  return (
    <tr className="hover:bg-ink-50 cursor-pointer" onClick={onOpen}>
      <td className="px-4 py-2.5">
        <button className="text-left font-semibold hover:underline" onClick={(e) => { e.stopPropagation(); onOpen(); }}>{r.product.name}</button>
        <div className="text-xs text-ink-500">
          {[r.product.brand, r.product.category].filter(Boolean).join(" · ")}
          {!r.product.isVerified && <span className="ml-1.5"><Badge tone="info">Awaiting verification</Badge></span>}
          {!r.isActive && <span className="ml-1.5"><Badge>Inactive</Badge></span>}
        </div>
      </td>
      <td className="px-3 py-2.5 font-mono text-xs text-ink-700">
        {r.product.gtin ?? (r.plu ? `PLU ${r.plu}` : "—")}
        {r.sku && <div className="text-ink-500">{r.sku}</div>}
      </td>
      <td className="px-3 py-2.5 text-right tabular">
        <div className="font-semibold">{formatINR(r.sellPaise)}{r.product.uom !== "PCS" && <span className="text-xs text-ink-500">/{r.product.uom === "KG" ? "kg" : "L"}</span>}</div>
        {r.mrpPaise && r.mrpPaise > r.sellPaise && <div className="text-xs text-ink-500 line-through">MRP {formatINR(r.mrpPaise)}</div>}
      </td>
      <td className="px-3 py-2.5 text-right tabular">{r.gst ? `${r.gst.ratePct}%` : <Badge tone="warn">No rate</Badge>}</td>
      <td className="px-3 py-2.5 text-right tabular">
        <span className={r.lowStock ? "font-semibold text-soon" : ""}>{fmtQty(r.stock, r.product.uom)}</span>
        {r.lowStock && <div className="text-xs text-soon">At or below reorder level</div>}
        {r.expiredQty > 0 && <div className="text-xs text-expired">+ {fmtQty(r.expiredQty, r.product.uom)} expired</div>}
      </td>
      <td className="px-4 py-2.5">{r.batches === 0 ? <span className="text-xs text-ink-500">No stock</span> : r.nearestExpiry ? <ExpiryPill date={r.nearestExpiry} /> : <Badge>No expiry</Badge>}</td>
    </tr>
  );
}

/* ================================================================ scanning */

function ScanBox({ onResult }: { onResult: (n: Next) => void }) {
  const { can } = useAuth();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!code.trim()) return;
    setBusy(true); setNote(null); setError(null);
    try {
      const r = await lookupCode(code.trim());
      if (r.listingId) {
        const gs1 = r.code.kind === "gs1" ? { batchNo: r.code.batch, expiryDate: r.code.expiry, mfgDate: r.code.mfgDate } : undefined;
        onResult({ kind: "item", listingId: r.listingId, batch: gs1 });
        setCode("");
      } else if (r.product) {
        if (can("catalogue.manage")) { onResult({ kind: "list", product: r.product }); setCode(""); }
        else setNote(`${r.product.name} isn't in your catalogue yet. Ask an inventory manager to add it.`);
      } else if (r.code.kind === "gtin" || (r.code.kind === "gs1" && r.code.gtin)) {
        if (can("products.propose")) { onResult({ kind: "propose", gtin: r.code.gtin ?? undefined }); setCode(""); }
        else setNote("This barcode isn't in the product master yet.");
      } else if (r.code.kind === "scale") {
        setNote(`Scale label for PLU ${r.code.label?.plu}, but no catalogue item uses that PLU.`);
      } else {
        setNote("Nothing matches that code. Check the digits, or search by name below.");
      }
    } catch (err) { setError(err); } finally { setBusy(false); }
  };

  return (
    <form onSubmit={submit} className="card mb-6 p-4">
      <label htmlFor="scan" className="label">Scan or type a barcode</label>
      <div className="flex gap-2">
        <div className="relative flex-1">
          <ScanBarcode size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" aria-hidden="true" />
          <input id="scan" className="input pl-10 font-mono" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)}
            placeholder="EAN-13, GS1 with batch and expiry, scale label or SKU" />
        </div>
        <button className="btn-primary" disabled={busy || !code.trim()}>{busy ? "Looking up…" : "Find"}</button>
      </div>
      <p className="mt-1.5 text-xs text-ink-500">USB and Bluetooth scanners type into this box. GS1 codes fill in the batch and expiry for you.</p>
      {note && <p className="mt-2 text-sm text-ink-700" role="status">{note}</p>}
      <ErrorNote error={error} className="mt-2" />
    </form>
  );
}

/* ================================================================ one item */

export function ItemDialog({ listingId, prefill, onClose }: { listingId: string; prefill?: { batchNo?: string; expiryDate?: string; mfgDate?: string }; onClose: () => void }) {
  const { can } = useAuth();
  const item = useCatalogueItem(listingId);
  const [tab, setTab] = useState<"batches" | "add" | "price" | "ledger">(prefill ? "add" : "batches");
  const [fix, setFix] = useState<BatchRow | null>(null);
  const d = item.data;
  const tabs: [typeof tab, string, boolean][] = [
    ["batches", "Batches", true], ["add", "Add stock", can("batches.manage")], ["price", "Price & codes", can("catalogue.manage")], ["ledger", "Stock ledger", true],
  ];

  return (
    <Dialog open onClose={onClose} title={d?.product.name ?? "Product"} wide>
      <ErrorNote error={item.error} />
      {!d && item.isLoading && <Skeleton className="h-48" />}
      {d && (
        <>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-700">
            {d.product.gtin && <span className="font-mono">{d.product.gtin}</span>}
            {d.plu && <span>PLU <b className="font-mono">{d.plu}</b></span>}
            <span>{formatINR(d.sellPaise)}{d.mrpPaise ? ` · MRP ${formatINR(d.mrpPaise)}` : ""}</span>
            <span>HSN {d.product.hsnCode ?? "—"} · GST {d.gst ? `${d.gst.ratePct}%${d.gst.source === "override" ? " (override)" : ""}` : "not set"}</span>
            {d.product.typicalShelfLifeDays && <span>Usually lasts {d.product.typicalShelfLifeDays} days</span>}
          </div>
          <div className="mt-4 flex gap-1 border-b border-ink-200" role="tablist">
            {tabs.filter(([, , ok]) => ok).map(([t, label]) => (
              <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
                className={`-mb-px border-b-2 px-3 py-2 text-sm font-semibold ${tab === t ? "border-brand-600 text-brand-700" : "border-transparent text-ink-500 hover:text-ink-900"}`}>{label}</button>
            ))}
          </div>
          <div className="pt-4">
            {tab === "batches" && (
              d.batches.length === 0 ? <Empty icon={PackagePlus} title="No batches yet">Add stock to start tracking expiry.</Empty> : (
                <ul className="divide-y divide-ink-200 rounded-lg border border-ink-200">
                  {d.batches.map((b) => (
                    <li key={b.id} className="px-3 py-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-mono font-semibold">{b.batchNo}</span>
                          <span className="ml-2 text-xs text-ink-500">{b.mfgDate ? `Mfd ${fmtDate(b.mfgDate)} · ` : ""}{b.expiryDate ? `Exp ${fmtDate(b.expiryDate)}` : "No expiry"}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          {b.expiryDate && <ExpiryPill date={b.expiryDate} />}
                          {can("batches.manage") && <button className="btn-ghost h-8 px-2 text-xs" onClick={() => setFix(b)}><Pencil size={14} /> Correct date</button>}
                        </div>
                      </div>
                      <div className="mt-1 flex flex-wrap gap-x-4 text-xs text-ink-700">
                        {b.stock.length === 0 && <span className="text-ink-500">No stock at your stores</span>}
                        {b.stock.map((s) => <span key={s.locationId}>{s.store.code} · {s.location}: <b className="tabular">{fmtQty(s.qty, d.product.uom)}</b></span>)}
                      </div>
                    </li>
                  ))}
                </ul>
              )
            )}
            {tab === "add" && <BatchForm listingId={d.id} uom={d.product.uom} prefill={prefill} onDone={() => setTab("batches")} />}
            {tab === "price" && <PriceForm d={d} />}
            {tab === "ledger" && <Ledger listingId={d.id} uom={d.product.uom} batches={d.batches} />}
          </div>
        </>
      )}
      {fix && <ExpiryDialog batch={fix} onClose={() => setFix(null)} />}
    </Dialog>
  );
}

function BatchForm({ listingId, uom, prefill, onDone }: { listingId: string; uom: Uom; prefill?: { batchNo?: string; expiryDate?: string; mfgDate?: string }; onDone: () => void }) {
  const locations = useStockLocations();
  const add = useAddBatch();
  const [f, setF] = useState({ batchNo: prefill?.batchNo ?? "", mfgDate: prefill?.mfgDate ?? "", expiryDate: prefill?.expiryDate ?? "", qty: "", cost: "", locationId: "" });
  const [warnings, setWarnings] = useState<DateWarning[]>([]);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => { setF({ ...f, [k]: e.target.value }); setWarnings([]); };
  const locationId = f.locationId || locations.data?.find((l) => l.kind === "SHOP_FLOOR")?.id || "";

  const submit = async (e: FormEvent, acknowledge = false) => {
    e.preventDefault();
    try {
      await add.mutateAsync({
        listingId, batchNo: f.batchNo, mfgDate: f.mfgDate || undefined, expiryDate: f.expiryDate || undefined,
        qty: Number(f.qty), costPaise: rupeesToPaise(f.cost), locationId, acknowledgeWarnings: acknowledge || undefined,
      });
      onDone();
    } catch (err) {
      if (err instanceof ApiError && err.code === "DATE_WARNINGS") setWarnings(err.body.warnings as DateWarning[]);
    }
  };
  const err = add.error instanceof ApiError && add.error.code === "DATE_WARNINGS" ? null : add.error;

  return (
    <form onSubmit={(e) => submit(e)} className="grid gap-3 sm:grid-cols-2">
      <Field label="Batch / lot number" required value={f.batchNo} onChange={set("batchNo")} error={fieldErr(err, "batchNo")} className="sm:col-span-2" />
      <Field label="Manufactured" type="date" value={f.mfgDate} onChange={set("mfgDate")} error={fieldErr(err, "mfgDate")} />
      <Field label="Expiry" type="date" value={f.expiryDate} onChange={set("expiryDate")} error={fieldErr(err, "expiryDate")} hint="Leave blank only for products with no expiry." />
      <Field label={`Quantity (${uom === "PCS" ? "pieces" : uom === "KG" ? "kg" : "litres"})`} required inputMode="decimal" value={f.qty} onChange={set("qty")} error={fieldErr(err, "qty")} />
      <Field label="Cost per unit (₹)" inputMode="decimal" value={f.cost} onChange={set("cost")} hint="Optional. Defaults to the catalogue cost." />
      <SelectField label="Location" value={locationId} onChange={set("locationId")} error={fieldErr(err, "locationId")} className="sm:col-span-2">
        {locations.data?.map((l) => <option key={l.id} value={l.id}>{l.store.code} · {l.store.name} · {l.name}</option>)}
      </SelectField>
      {warnings.length > 0 && (
        <div role="alert" className="sm:col-span-2 rounded-lg border border-soon/30 bg-soon-bg px-3 py-2.5 text-sm text-soon">
          <p className="font-semibold">Please check these dates</p>
          <ul className="mt-1 list-disc pl-5">{warnings.map((w) => <li key={w.code}>{w.message}</li>)}</ul>
          <button type="button" className="btn-outline mt-2 h-8" onClick={(e) => submit(e as unknown as FormEvent, true)}>Dates are right, save anyway</button>
        </div>
      )}
      <ErrorNote error={err && !(err instanceof ApiError && err.errors.length) ? err : null} className="sm:col-span-2" />
      <div className="sm:col-span-2 flex justify-end">
        <button className="btn-primary" disabled={add.isPending || !f.batchNo || !f.qty || !locationId}>{add.isPending ? "Saving…" : "Add stock"}</button>
      </div>
      <p className="sm:col-span-2 text-xs text-ink-500">Opening stock. Goods receipts against purchase orders arrive with Purchases (Phase 5).</p>
    </form>
  );
}

function PriceForm({ d }: { d: NonNullable<ReturnType<typeof useCatalogueItem>["data"]> }) {
  const update = useUpdateListing();
  const [f, setF] = useState({
    sell: paiseToRupees(d.sellPaise), mrp: paiseToRupees(d.mrpPaise), cost: paiseToRupees(d.costPaise), sku: d.sku ?? "", plu: d.plu ?? "",
    aliases: d.aliases.join(", "), reorder: d.reorderLevel?.toString() ?? "", active: d.isActive,
  });
  const [saved, setSaved] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => { setF({ ...f, [k]: e.target.value }); setSaved(false); };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    await update.mutateAsync({
      id: d.id, sellPaise: rupeesToPaise(f.sell), mrpPaise: rupeesToPaise(f.mrp), costPaise: rupeesToPaise(f.cost),
      sku: f.sku || undefined, plu: f.plu || undefined, reorderLevel: f.reorder ? Number(f.reorder) : undefined, isActive: f.active,
      aliases: f.aliases.split(",").map((a) => a.trim()).filter(Boolean),
    }).then(() => setSaved(true)).catch(() => {});
  };
  const err = update.error;
  return (
    <form onSubmit={submit} className="grid gap-3 sm:grid-cols-3">
      <Field label="Selling price (₹)" required inputMode="decimal" value={f.sell} onChange={set("sell")} error={fieldErr(err, "sellPaise")} />
      <Field label="MRP (₹)" inputMode="decimal" value={f.mrp} onChange={set("mrp")} error={fieldErr(err, "mrpPaise")} />
      <Field label="Cost (₹)" inputMode="decimal" value={f.cost} onChange={set("cost")} error={fieldErr(err, "costPaise")} />
      <Field label="SKU" value={f.sku} onChange={set("sku")} error={fieldErr(err, "sku")} />
      <Field label="Scale PLU" inputMode="numeric" value={f.plu} onChange={set("plu")} error={fieldErr(err, "plu")} hint="For items weighed at the counter" />
      <Field label="Reorder at" inputMode="decimal" value={f.reorder} onChange={set("reorder")} error={fieldErr(err, "reorderLevel")} />
      <Field label="Other item codes" value={f.aliases} onChange={set("aliases")} className="sm:col-span-3" hint="Codes from your existing POS, separated by commas" />
      <label className="sm:col-span-3 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Sell this item
      </label>
      <ErrorNote error={err instanceof ApiError && err.errors.length ? null : err} className="sm:col-span-3" />
      <div className="sm:col-span-3 flex items-center justify-end gap-3">
        {saved && <span className="text-sm text-brand-700" role="status">Saved. Price changes are recorded in the audit log.</span>}
        <button className="btn-primary" disabled={update.isPending}>{update.isPending ? "Saving…" : "Save"}</button>
      </div>
    </form>
  );
}

function Ledger({ listingId, uom, batches }: { listingId: string; uom: Uom; batches: BatchRow[] }) {
  const m = useMovements(listingId);
  if (m.isLoading) return <Skeleton className="h-32" />;
  if (!m.data?.length) return <Empty icon={History} title="No stock movements yet" />;
  return (
    <table className="w-full text-sm">
      <thead className="text-left text-xs text-ink-500"><tr><th className="py-1.5">When</th><th>Batch</th><th>Where</th><th>What</th><th className="text-right">Qty</th></tr></thead>
      <tbody className="divide-y divide-ink-200">
        {m.data.map((r) => (
          <tr key={r.id}>
            <td className="py-1.5 text-xs">{fmtDateTime(r.at)}<div className="text-ink-500">{r.actor ?? "System"}</div></td>
            <td className="font-mono text-xs">{batches.find((b) => b.id === r.batchId)?.batchNo ?? "—"}</td>
            <td className="text-xs">{r.location}</td>
            <td className="text-xs">{r.type.toLowerCase().replace("_", " ")} · {r.refType.toLowerCase()}{r.reason ? ` · ${r.reason}` : ""}</td>
            <td className={`text-right tabular font-semibold ${r.qty < 0 ? "text-expired" : "text-brand-700"}`}>{r.qty > 0 ? "+" : ""}{fmtQty(r.qty, uom)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** FR-BAT-05: date corrections need a reason and are audited. */
export function ExpiryDialog({ batch, onClose }: { batch: { id: string; batchNo: string; expiryDate: string | null }; onClose: () => void }) {
  const fix = useCorrectExpiry();
  const [date, setDate] = useState(batch.expiryDate ?? "");
  const [reason, setReason] = useState("");
  const submit = (e: FormEvent) => { e.preventDefault(); fix.mutate({ batchId: batch.id, expiryDate: date, reason }, { onSuccess: onClose }); };
  return (
    <Dialog open onClose={onClose} title={`Correct expiry · ${batch.batchNo}`}
      footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" form="fix-expiry" disabled={fix.isPending || !date || reason.trim().length < 5}>Save correction</button></>}>
      <form id="fix-expiry" onSubmit={submit} className="grid gap-3">
        <p className="text-sm text-ink-700">Currently {batch.expiryDate ? fmtDate(batch.expiryDate) : "no expiry"}. Customers' reminders for this batch will move to the new date.</p>
        <Field label="Correct expiry date" type="date" required value={date} onChange={(e) => setDate(e.target.value)} error={fieldErr(fix.error, "expiryDate")} />
        <Field label="Reason" required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Day and month swapped at receiving" error={fieldErr(fix.error, "reason")} />
        <ErrorNote error={fix.error instanceof ApiError && fix.error.errors.length ? null : fix.error} />
      </form>
    </Dialog>
  );
}

/* ================================================================ adding products */

function ListingDialog({ preset, onClose, onPropose, onDone }: { preset?: MasterProduct; onClose: () => void; onPropose: (gtin?: string) => void; onDone: (listingId: string) => void }) {
  const { can } = useAuth();
  const [product, setProduct] = useState<MasterProduct | null>(preset ?? null);
  const [q, setQ] = useState("");
  const search = useProductSearch(q);
  const add = useAddListing();
  const [f, setF] = useState({ sell: "", mrp: "", cost: "", sku: "", plu: "", reorder: "" });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!product) return;
    add.mutate({
      productId: product.id, sellPaise: rupeesToPaise(f.sell), mrpPaise: rupeesToPaise(f.mrp), costPaise: rupeesToPaise(f.cost),
      sku: f.sku || undefined, plu: f.plu || undefined, reorderLevel: f.reorder ? Number(f.reorder) : undefined,
    }, { onSuccess: (r) => onDone(r.id) });
  };
  return (
    <Dialog open onClose={onClose} title="Add to your catalogue" wide
      footer={product && <><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" form="listing" disabled={add.isPending || !f.sell}>Add to catalogue</button></>}>
      {!product ? (
        <div>
          <Field label="Find the product" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. amul butter, maggi 280" />
          <ul className="mt-3 divide-y divide-ink-200 rounded-lg border border-ink-200">
            {search.data?.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <div><div className="font-semibold">{p.name}</div><div className="text-xs text-ink-500 font-mono">{p.gtin ?? "No barcode"} · {p.category ?? ""}</div></div>
                {p.listingId ? <Badge>Already listed</Badge> : <button className="btn-outline h-8" onClick={() => setProduct(p)}>Choose</button>}
              </li>
            ))}
            {search.data?.length === 0 && <li className="px-3 py-3 text-sm text-ink-500">No match in the product master.</li>}
          </ul>
          {can("products.propose") && <button className="btn-ghost mt-3" onClick={() => onPropose()}><PackagePlus size={16} /> It's not listed, add a new product</button>}
        </div>
      ) : (
        <form id="listing" onSubmit={submit} className="grid gap-3 sm:grid-cols-3">
          <div className="sm:col-span-3 rounded-lg bg-ink-50 px-3 py-2">
            <div className="font-semibold">{product.name}</div>
            <div className="text-xs text-ink-500">{product.gtin ?? "No barcode"} · HSN {product.hsnCode ?? "not set"} · sold by {product.uom === "PCS" ? "piece" : product.uom === "KG" ? "kg" : "litre"}</div>
            {!preset && <button type="button" className="text-xs text-brand-700 underline" onClick={() => setProduct(null)}>Choose another</button>}
          </div>
          <Field label="Selling price (₹)" required inputMode="decimal" value={f.sell} onChange={set("sell")} error={fieldErr(add.error, "sellPaise")} />
          <Field label="MRP (₹)" inputMode="decimal" value={f.mrp} onChange={set("mrp")} error={fieldErr(add.error, "mrpPaise")} />
          <Field label="Cost (₹)" inputMode="decimal" value={f.cost} onChange={set("cost")} />
          <Field label="SKU" value={f.sku} onChange={set("sku")} error={fieldErr(add.error, "sku")} />
          <Field label={product.uom === "PCS" ? "Scale PLU (optional)" : "Scale PLU"} required={product.uom !== "PCS"} inputMode="numeric" value={f.plu} onChange={set("plu")} error={fieldErr(add.error, "plu")} />
          <Field label="Reorder at" inputMode="decimal" value={f.reorder} onChange={set("reorder")} />
          <ErrorNote error={add.error instanceof ApiError && add.error.errors.length ? null : add.error} className="sm:col-span-3" />
        </form>
      )}
    </Dialog>
  );
}

function ProposeDialog({ gtin, onClose, onUse }: { gtin?: string; onClose: () => void; onUse: (p: MasterProduct) => void }) {
  const propose = useProposeProduct();
  const [f, setF] = useState({ gtin: gtin ?? "", name: "", brand: "", category: "", hsnCode: "", netQuantity: "", uom: "PCS", shelf: "" });
  const [candidates, setCandidates] = useState<MasterProduct[]>([]);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => { setF({ ...f, [k]: e.target.value }); setCandidates([]); };
  const submit = async (e: FormEvent, confirmNew = false) => {
    e.preventDefault();
    try {
      const p = await propose.mutateAsync({
        gtin: f.gtin || undefined, name: f.name, brand: f.brand || undefined, category: f.category || undefined, hsnCode: f.hsnCode || undefined,
        netQuantity: f.netQuantity || undefined, uom: f.uom, typicalShelfLifeDays: f.shelf ? Number(f.shelf) : undefined, confirmNew: confirmNew || undefined,
      });
      onUse(p);
    } catch (err) {
      if (err instanceof ApiError && err.code === "POSSIBLE_DUPLICATE") setCandidates(err.body.candidates as MasterProduct[]);
      if (err instanceof ApiError && err.code === "GTIN_EXISTS") setCandidates([err.body.product as MasterProduct]);
    }
  };
  const err = propose.error;
  return (
    <Dialog open onClose={onClose} title="New product" wide
      footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" form="propose" disabled={propose.isPending || !f.name}>Check and add</button></>}>
      <form id="propose" onSubmit={(e) => submit(e)} className="grid gap-3 sm:grid-cols-2">
        <p className="sm:col-span-2 text-sm text-ink-700">You can sell it straight away. SmartExpiry checks new products before other retailers see them.</p>
        <Field label="Barcode" inputMode="numeric" value={f.gtin} onChange={set("gtin")} error={fieldErr(err, "gtin")} hint="Leave blank for loose or unbranded items" />
        <Field label="Name as on the pack" required value={f.name} onChange={set("name")} error={fieldErr(err, "name")} />
        <Field label="Brand" value={f.brand} onChange={set("brand")} />
        <Field label="Pack size" value={f.netQuantity} onChange={set("netQuantity")} placeholder="500 g, 1 L, 6 pcs" />
        <Field label="Category" value={f.category} onChange={set("category")} />
        <Field label="HSN code" inputMode="numeric" value={f.hsnCode} onChange={set("hsnCode")} error={fieldErr(err, "hsnCode")} hint="Decides the GST rate" />
        <SelectField label="Sold by" value={f.uom} onChange={set("uom")}>
          <option value="PCS">Piece</option><option value="KG">Weight (kg)</option><option value="L">Volume (litre)</option>
        </SelectField>
        <Field label="Usual shelf life (days)" inputMode="numeric" value={f.shelf} onChange={set("shelf")} error={fieldErr(err, "typicalShelfLifeDays")} hint="Helps catch mistyped expiry dates" />
        {candidates.length > 0 && (
          <div className="sm:col-span-2 rounded-lg border border-soon/30 bg-soon-bg p-3" role="alert">
            <p className="text-sm font-semibold text-soon">{err instanceof ApiError ? err.message : "Similar products exist"}</p>
            <ul className="mt-2 divide-y divide-soon/20">
              {candidates.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-3 py-1.5 text-sm">
                  <span><b>{c.name}</b> <span className="font-mono text-xs text-ink-500">{c.gtin ?? ""}</span></span>
                  <button type="button" className="btn-outline h-8" onClick={() => onUse(c)}>Use this</button>
                </li>
              ))}
            </ul>
            {err instanceof ApiError && err.code === "POSSIBLE_DUPLICATE" && (
              <button type="button" className="btn-ghost mt-1 h-8 text-sm" onClick={(e) => submit(e as unknown as FormEvent, true)}>None of these, it's a different product</button>
            )}
          </div>
        )}
        <ErrorNote error={err instanceof ApiError && (err.errors.length || candidates.length) ? null : err} className="sm:col-span-2" />
      </form>
    </Dialog>
  );
}
