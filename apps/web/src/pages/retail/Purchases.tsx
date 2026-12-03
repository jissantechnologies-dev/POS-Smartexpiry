import { useState, type FormEvent } from "react";
import { ClipboardList, PackageCheck, Plus, ScanBarcode, Trash2, Truck } from "lucide-react";
import { GST_STATES, PO_STATUS_LABEL, formatINR, type PoStatus } from "@smartexpiry/shared";
import { Badge, PageHeader, Panel, Skeleton, fmtDate } from "@/components/ui";
import { Dialog, Empty, ErrorNote, Field, SelectField, fieldErr, fmtDateTime } from "@/components/forms";
import { useAuth } from "@/auth/AuthContext";
import { useStores } from "@/lib/queries";
import { ApiError } from "@/lib/api";
import { fmtQty, lookupCode, paiseToRupees, rupeesToPaise, useCatalogue, useStockLocations, type CatalogueRow, type Uom } from "@/lib/catalogue";
import {
  useCreatePo, useGoodsReceipts, usePoAction, usePurchaseOrder, usePurchaseOrders, useReceive, useSaveSupplier, useSuppliers,
  type LineWarning, type PoDetail, type Supplier,
} from "@/lib/inventory";

const STATUS_TONE: Record<PoStatus, "neutral" | "good" | "warn" | "bad" | "info"> = {
  DRAFT: "neutral", PENDING_APPROVAL: "warn", APPROVED: "info", PARTIALLY_RECEIVED: "info", RECEIVED: "good", CANCELLED: "bad",
};
const today = () => new Date().toISOString().slice(0, 10);
type Tab = "orders" | "receipts" | "suppliers";

export default function Purchases() {
  const { can } = useAuth();
  const [tab, setTab] = useState<Tab>(can("purchases.create") ? "orders" : "receipts");
  const [newPo, setNewPo] = useState(false);
  const [direct, setDirect] = useState(false);
  const tabs: [Tab, string, boolean][] = [["orders", "Purchase orders", can("purchases.create")], ["receipts", "Goods received", can("goods.receive")], ["suppliers", "Suppliers", can("suppliers.read")]];
  return (
    <>
      <PageHeader eyebrow="Stock" title="Purchases">
        {can("goods.receive") && <button className="btn-outline" onClick={() => setDirect(true)}><PackageCheck size={16} /> Receive without order</button>}
        {can("purchases.create") && <button className="btn-primary" onClick={() => setNewPo(true)}><Plus size={16} /> New purchase order</button>}
      </PageHeader>
      <div className="mb-4 flex gap-1 border-b border-ink-200" role="tablist">
        {tabs.filter(([, , ok]) => ok).map(([t, label]) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-semibold ${tab === t ? "border-brand-600 text-brand-700" : "border-transparent text-ink-500 hover:text-ink-900"}`}>{label}</button>
        ))}
      </div>
      {tab === "orders" && <Orders />}
      {tab === "receipts" && <Receipts />}
      {tab === "suppliers" && <Suppliers />}
      {newPo && <NewPoDialog onClose={() => setNewPo(false)} />}
      {direct && <ReceiveDialog onClose={() => setDirect(false)} />}
    </>
  );
}

/* ================================================================ orders */

function Orders() {
  const [status, setStatus] = useState("");
  const list = usePurchaseOrders(status);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Panel title="Purchase orders" action={
      <select className="input h-9 w-auto" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
        <option value="">All</option>
        {Object.entries(PO_STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
    }>
      <ErrorNote error={list.error} className="mx-4 mb-3" />
      {list.isLoading && <Skeleton className="mx-4 mb-4 h-40" />}
      {list.data?.length === 0 && <Empty icon={ClipboardList} title="No purchase orders" />}
      {!!list.data?.length && (
        <div className="overflow-x-auto border-t border-ink-200">
          <table className="w-full text-sm">
            <thead className="bg-ink-50 text-left text-xs text-ink-500"><tr><th className="px-4 py-2">Order</th><th className="px-3 py-2">Supplier</th><th className="px-3 py-2">Store</th><th className="px-3 py-2">Expected</th><th className="px-3 py-2 text-right">Total</th><th className="px-3 py-2">Status</th></tr></thead>
            <tbody className="divide-y divide-ink-200">
              {list.data.map((p) => (
                <tr key={p.id} className="cursor-pointer hover:bg-ink-50" onClick={() => setOpen(p.id)}>
                  <td className="px-4 py-2.5"><button className="font-mono font-semibold hover:underline">{p.number}</button><div className="text-xs text-ink-500">{p.lines} item{p.lines === 1 ? "" : "s"} · {fmtDateTime(p.createdAt)}</div></td>
                  <td className="px-3 py-2.5">{p.supplier.name}</td>
                  <td className="px-3 py-2.5 font-mono text-xs">{p.store.code}</td>
                  <td className="px-3 py-2.5 text-xs">{p.expectedDate ? fmtDate(p.expectedDate) : "—"}</td>
                  <td className="px-3 py-2.5 text-right tabular font-semibold">{formatINR(p.totalPaise)}</td>
                  <td className="px-3 py-2.5"><Badge tone={STATUS_TONE[p.status]}>{PO_STATUS_LABEL[p.status]}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <PoDialog id={open} onClose={() => setOpen(null)} />}
    </Panel>
  );
}

/** Pick catalogue items by name, barcode or SKU. */
function ProductPicker({ onPick, exclude = [] }: { onPick: (r: CatalogueRow) => void; exclude?: string[] }) {
  const [q, setQ] = useState("");
  const list = useCatalogue(q);
  const hits = q.trim().length >= 2 ? (list.data ?? []).filter((r) => r.isActive && !exclude.includes(r.id)).slice(0, 8) : [];
  return (
    <div className="relative">
      <Field label="Add a product" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, barcode or SKU" autoComplete="off" />
      {hits.length > 0 && (
        <ul className="absolute z-10 mt-1 w-full divide-y divide-ink-200 rounded-lg border border-ink-200 bg-white shadow-lg">
          {hits.map((r) => (
            <li key={r.id}><button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-ink-50" onClick={() => { onPick(r); setQ(""); }}>
              <b>{r.product.name}</b> <span className="text-xs text-ink-500">· stock {fmtQty(r.stock, r.product.uom)}{r.costPaise ? ` · cost ${formatINR(r.costPaise)}` : ""}</span>
            </button></li>
          ))}
        </ul>
      )}
    </div>
  );
}

function NewPoDialog({ onClose }: { onClose: () => void }) {
  const stores = useStores();
  const suppliers = useSuppliers();
  const create = useCreatePo();
  const [storeId, setStoreId] = useState("");
  const [supplierId, setSupplierId] = useState("");
  const [expected, setExpected] = useState("");
  const [lines, setLines] = useState<{ row: CatalogueRow; qty: string; cost: string }[]>([]);
  const store = storeId || stores.data?.[0]?.id || "";
  const total = lines.reduce((a, l) => a + (Number(l.qty) || 0) * (rupeesToPaise(l.cost) || 0) * (1 + (l.row.gst?.ratePct ?? 0) / 100), 0);
  const save = (submit: boolean) => (e: FormEvent) => {
    e.preventDefault();
    create.mutate({
      storeId: store, supplierId, expectedDate: expected || undefined, submit,
      lines: lines.map((l) => ({ tenantProductId: l.row.id, qty: Number(l.qty), unitCostPaise: rupeesToPaise(l.cost) })),
    }, { onSuccess: onClose });
  };
  const ready = store && supplierId && lines.length > 0 && lines.every((l) => Number(l.qty) > 0);
  return (
    <Dialog open onClose={onClose} title="New purchase order" wide footer={<>
      <button className="btn-ghost" onClick={onClose}>Cancel</button>
      <button className="btn-outline" onClick={save(false)} disabled={!ready || create.isPending}>Save draft</button>
      <button className="btn-primary" onClick={save(true)} disabled={!ready || create.isPending}>Send for approval</button>
    </>}>
      <div className="grid gap-3 sm:grid-cols-3">
        <SelectField label="Deliver to" value={store} onChange={(e) => setStoreId(e.target.value)}>
          {stores.data?.filter((s) => s.isActive).map((s) => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}
        </SelectField>
        <SelectField label="Supplier" value={supplierId} onChange={(e) => setSupplierId(e.target.value)} error={fieldErr(create.error, "supplierId")}>
          <option value="">Choose…</option>
          {suppliers.data?.filter((s) => s.isActive).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </SelectField>
        <Field label="Expected on" type="date" min={today()} value={expected} onChange={(e) => setExpected(e.target.value)} />
        <div className="sm:col-span-3"><ProductPicker exclude={lines.map((l) => l.row.id)} onPick={(row) => setLines([...lines, { row, qty: "", cost: paiseToRupees(row.costPaise) }])} /></div>
      </div>
      {lines.length > 0 && (
        <table className="mt-4 w-full text-sm">
          <thead className="text-left text-xs text-ink-500"><tr><th className="py-1">Product</th><th className="w-24">Qty</th><th className="w-28">Cost (₹)</th><th className="w-16 text-right">GST</th><th className="w-8" /></tr></thead>
          <tbody className="divide-y divide-ink-200">
            {lines.map((l, i) => (
              <tr key={l.row.id}>
                <td className="py-1.5 pr-2">{l.row.product.name}<div className="text-xs text-ink-500">In stock {fmtQty(l.row.stock, l.row.product.uom)}{l.row.reorderLevel != null ? ` · reorder at ${l.row.reorderLevel}` : ""}</div></td>
                <td className="pr-2"><input className="input h-9" inputMode="decimal" aria-label="Quantity" value={l.qty} onChange={(e) => setLines(lines.map((x, j) => j === i ? { ...x, qty: e.target.value } : x))} /></td>
                <td className="pr-2"><input className="input h-9" inputMode="decimal" aria-label="Cost" value={l.cost} onChange={(e) => setLines(lines.map((x, j) => j === i ? { ...x, cost: e.target.value } : x))} /></td>
                <td className="text-right tabular">{l.row.gst?.ratePct ?? 0}%</td>
                <td className="text-right"><button className="btn-ghost h-8 px-2" aria-label="Remove" onClick={() => setLines(lines.filter((_, j) => j !== i))}><Trash2 size={14} /></button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {lines.length > 0 && <p className="mt-3 text-right text-sm">Approx. total incl. GST <b className="tabular">{formatINR(Math.round(total))}</b></p>}
      <ErrorNote error={create.error instanceof ApiError && create.error.errors.some((e) => e.field === "supplierId") ? null : create.error} className="mt-3" />
    </Dialog>
  );
}

function PoDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { can } = useAuth();
  const po = usePurchaseOrder(id);
  const act = usePoAction();
  const [reasonFor, setReasonFor] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [receiving, setReceiving] = useState(false);
  const d = po.data;
  const allowed = (a: string) => d?.actions.includes(a) && (a === "approve" || a === "reject" ? can("purchases.approve") : a === "receive" ? can("goods.receive") : true);
  const run = (action: string) => {
    if (["reject", "cancel", "close"].includes(action) && reasonFor !== action) { setReasonFor(action); return; }
    act.mutate({ id, action, reason: reason || undefined }, { onSuccess: () => { setReasonFor(null); setReason(""); } });
  };
  const LABEL: Record<string, string> = { submit: "Send for approval", approve: "Approve", reject: "Send back", cancel: "Cancel order", close: "Close short" };
  return (
    <Dialog open onClose={onClose} title={d ? `${d.number}` : "Purchase order"} wide footer={d && <>
      {(["cancel", "close", "reject", "submit", "approve"] as const).filter(allowed).map((a) => (
        <button key={a} className={a === "approve" || a === "submit" ? "btn-primary" : "btn-outline"} disabled={act.isPending} onClick={() => run(a)}>{LABEL[a]}</button>
      ))}
      {allowed("receive") && <button className="btn-primary" onClick={() => setReceiving(true)}><PackageCheck size={16} /> Receive goods</button>}
    </>}>
      <ErrorNote error={po.error ?? act.error} className="mb-3" />
      {!d && <Skeleton className="h-40" />}
      {d && (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            <Badge tone={STATUS_TONE[d.status]}>{PO_STATUS_LABEL[d.status]}</Badge>
            <span>{d.supplier.name}{d.supplier.gstin ? ` · ${d.supplier.gstin}` : ""}</span>
            <span>to {d.store.code} · {d.store.name}</span>
            {d.expectedDate && <span>expected {fmtDate(d.expectedDate)}</span>}
          </div>
          {d.closedReason && <p className="mt-2 text-sm text-ink-700">Note: {d.closedReason}</p>}
          {d.status === "PENDING_APPROVAL" && !can("purchases.approve") && <p className="mt-2 text-sm text-soon">Waiting for a store manager or admin to approve.</p>}
          <table className="mt-4 w-full text-sm">
            <thead className="text-left text-xs text-ink-500"><tr><th className="py-1">Product</th><th className="text-right">Ordered</th><th className="text-right">Received</th><th className="text-right">Cost</th><th className="text-right">GST</th></tr></thead>
            <tbody className="divide-y divide-ink-200">
              {d.lines.map((l) => (
                <tr key={l.id}>
                  <td className="py-1.5">{l.product.name}</td>
                  <td className="text-right tabular">{fmtQty(l.qty, l.product.uom)}</td>
                  <td className={`text-right tabular ${l.receivedQty >= l.qty ? "text-brand-700" : ""}`}>{fmtQty(l.receivedQty, l.product.uom)}</td>
                  <td className="text-right tabular">{formatINR(l.unitCostPaise)}</td>
                  <td className="text-right tabular">{l.gstPct}%</td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="mt-3 ml-auto grid w-64 grid-cols-2 gap-y-1 text-sm">
            <dt className="text-ink-500">Taxable</dt><dd className="text-right tabular">{formatINR(d.taxablePaise)}</dd>
            <dt className="text-ink-500">GST {d.supplier.stateCode && d.supplier.stateCode !== d.store.stateCode ? "(IGST)" : "(CGST+SGST)"}</dt><dd className="text-right tabular">{formatINR(d.taxPaise)}</dd>
            <dt className="font-semibold">Total</dt><dd className="text-right tabular font-semibold">{formatINR(d.totalPaise)}</dd>
          </dl>
          {d.receipts.length > 0 && <p className="mt-3 text-xs text-ink-500">Received on {d.receipts.map((r) => `${r.number} (${fmtDateTime(r.createdAt)})`).join(", ")}</p>}
          {reasonFor && (
            <div className="mt-4 flex items-end gap-2">
              <Field label={`Reason to ${LABEL[reasonFor]!.toLowerCase()}`} className="flex-1" autoFocus value={reason} onChange={(e) => setReason(e.target.value)} error={fieldErr(act.error, "reason")} />
              <button className="btn-primary" disabled={reason.trim().length < 3 || act.isPending} onClick={() => run(reasonFor)}>Confirm</button>
            </div>
          )}
        </>
      )}
      {receiving && d && <ReceiveDialog po={d} onClose={() => setReceiving(false)} />}
    </Dialog>
  );
}

/* ================================================================ receiving */

interface ReceiveRow { key: number; listingId: string; name: string; uom: Uom; poLineId?: string; batchNo: string; mfgDate: string; expiryDate: string; qty: string; cost: string }

/** Goods receipt against an order (prefilled with what's still open) or direct. */
function ReceiveDialog({ po, onClose }: { po?: PoDetail; onClose: () => void }) {
  const suppliers = useSuppliers();
  const locations = useStockLocations();
  const receive = useReceive();
  let seq = 0;
  const [rows, setRows] = useState<ReceiveRow[]>(() => (po?.lines ?? []).filter((l) => l.receivedQty < l.qty).map((l) => ({
    key: seq++, listingId: l.tenantProductId, name: l.product.name, uom: l.product.uom, poLineId: l.id, batchNo: "", mfgDate: "", expiryDate: "",
    qty: String(l.qty - l.receivedQty), cost: paiseToRupees(l.unitCostPaise),
  })));
  const [supplierId, setSupplierId] = useState(po?.supplier.id ?? "");
  const [locationId, setLocationId] = useState("");
  const [invoice, setInvoice] = useState({ no: "", date: "" });
  const [warnings, setWarnings] = useState<LineWarning[]>([]);
  const [scan, setScan] = useState("");
  const [scanNote, setScanNote] = useState<string | null>(null);
  const options = (locations.data ?? []).filter((l) => !po || l.storeId === po.store.id);
  const loc = locationId || options.find((l) => l.kind === "BACK_STORE")?.id || options[0]?.id || "";
  const set = (key: number, patchRow: Partial<ReceiveRow>) => { setRows(rows.map((r) => r.key === key ? { ...r, ...patchRow } : r)); setWarnings([]); };
  const nextKey = () => Math.max(0, ...rows.map((r) => r.key)) + 1;

  /** GS1 labels fill batch and dates into the first matching empty row (or a new row). */
  const onScan = async (e: FormEvent) => {
    e.preventDefault();
    setScanNote(null);
    const r = await lookupCode(scan.trim()).catch(() => null);
    setScan("");
    if (!r?.listingId || !r.product) { setScanNote("That code isn't in your catalogue."); return; }
    const gs1 = r.code.kind === "gs1" ? { batchNo: r.code.batch ?? "", expiryDate: r.code.expiry ?? "", mfgDate: r.code.mfgDate ?? "" } : {};
    const target = rows.find((x) => x.listingId === r.listingId && !x.batchNo);
    if (target) set(target.key, gs1);
    else if (po) {
      const base = rows.find((x) => x.listingId === r.listingId);
      if (!base) { setScanNote(`${r.product.name} isn't on this order.`); return; }
      setRows([...rows, { ...base, key: nextKey(), batchNo: "", mfgDate: "", expiryDate: "", qty: "", ...gs1 }]);
    } else setRows([...rows, { key: nextKey(), listingId: r.listingId, name: r.product.name, uom: r.product.uom, batchNo: "", mfgDate: "", expiryDate: "", qty: "", cost: "", ...gs1 }]);
  };

  const submit = async (acknowledge = false) => {
    try {
      await receive.mutateAsync({
        supplierId, locationId: loc, poId: po?.id, supplierInvoiceNo: invoice.no || undefined, invoiceDate: invoice.date || undefined, acknowledgeWarnings: acknowledge || undefined,
        lines: rows.map((r) => ({ tenantProductId: r.listingId, poLineId: r.poLineId, batchNo: r.batchNo, mfgDate: r.mfgDate || undefined, expiryDate: r.expiryDate || undefined, qty: Number(r.qty), unitCostPaise: rupeesToPaise(r.cost) })),
      });
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.code === "DATE_WARNINGS") setWarnings(err.body.warnings as LineWarning[]);
    }
  };
  const err = receive.error instanceof ApiError && receive.error.code === "DATE_WARNINGS" ? null : receive.error;
  const ready = supplierId && loc && rows.length > 0 && rows.every((r) => r.batchNo && Number(r.qty) > 0);

  return (
    <Dialog open onClose={onClose} title={po ? `Receive ${po.number}` : "Receive goods"} wide footer={<>
      <button className="btn-ghost" onClick={onClose}>Cancel</button>
      <button className="btn-primary" disabled={!ready || receive.isPending} onClick={() => submit()}>{receive.isPending ? "Saving…" : "Book in stock"}</button>
    </>}>
      <div className="grid gap-3 sm:grid-cols-4">
        <SelectField label="Supplier" value={supplierId} disabled={!!po} onChange={(e) => setSupplierId(e.target.value)} className="sm:col-span-2">
          <option value="">Choose…</option>
          {suppliers.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </SelectField>
        <SelectField label="Put away at" value={loc} onChange={(e) => setLocationId(e.target.value)} className="sm:col-span-2">
          {options.map((l) => <option key={l.id} value={l.id}>{l.store.code} · {l.name}</option>)}
        </SelectField>
        <Field label="Supplier invoice no." value={invoice.no} onChange={(e) => setInvoice({ ...invoice, no: e.target.value })} className="sm:col-span-2" />
        <Field label="Invoice date" type="date" max={today()} value={invoice.date} onChange={(e) => setInvoice({ ...invoice, date: e.target.value })} className="sm:col-span-2" />
      </div>
      <form onSubmit={onScan} className="mt-4 flex items-end gap-2">
        <label className="flex-1"><span className="label">Scan a GS1 label to fill batch and expiry</span>
          <span className="relative block"><ScanBarcode size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" aria-hidden="true" />
            <input className="input pl-9 font-mono" value={scan} onChange={(e) => setScan(e.target.value)} placeholder="(01)…(17)…(10)…" /></span>
        </label>
        <button className="btn-outline" disabled={!scan.trim()}>Fill</button>
      </form>
      {scanNote && <p className="mt-1 text-sm text-ink-700" role="status">{scanNote}</p>}
      {!po && <div className="mt-3"><ProductPicker onPick={(r) => setRows([...rows, { key: nextKey(), listingId: r.id, name: r.product.name, uom: r.product.uom, batchNo: "", mfgDate: "", expiryDate: "", qty: "", cost: paiseToRupees(r.costPaise) }])} /></div>}
      {rows.length > 0 && (
        <table className="mt-4 w-full text-sm">
          <thead className="text-left text-xs text-ink-500"><tr><th className="py-1">Product</th><th>Batch</th><th>Mfd</th><th>Expiry</th><th className="w-20">Qty</th><th className="w-24">Cost ₹</th><th className="w-8" /></tr></thead>
          <tbody className="divide-y divide-ink-200">
            {rows.map((r, i) => (
              <tr key={r.key} className={warnings.some((w) => w.line === i) ? "bg-soon-bg/50" : ""}>
                <td className="py-1.5 pr-2">{r.name}</td>
                <td className="pr-1"><input className="input h-9 font-mono" aria-label="Batch" value={r.batchNo} onChange={(e) => set(r.key, { batchNo: e.target.value })} /></td>
                <td className="pr-1"><input className="input h-9" type="date" aria-label="Manufactured" value={r.mfgDate} onChange={(e) => set(r.key, { mfgDate: e.target.value })} /></td>
                <td className="pr-1"><input className="input h-9" type="date" aria-label="Expiry" value={r.expiryDate} onChange={(e) => set(r.key, { expiryDate: e.target.value })} /></td>
                <td className="pr-1"><input className="input h-9" inputMode="decimal" aria-label="Quantity" value={r.qty} onChange={(e) => set(r.key, { qty: e.target.value })} /></td>
                <td className="pr-1"><input className="input h-9" inputMode="decimal" aria-label="Cost" value={r.cost} onChange={(e) => set(r.key, { cost: e.target.value })} /></td>
                <td>
                  {po && <button className="btn-ghost h-8 px-1 text-xs" title="Another batch of this product" onClick={() => setRows([...rows.slice(0, i + 1), { ...r, key: nextKey(), batchNo: "", mfgDate: "", expiryDate: "", qty: "" }, ...rows.slice(i + 1)])}>+ batch</button>}
                  <button className="btn-ghost h-8 px-2" aria-label="Remove" onClick={() => setRows(rows.filter((x) => x.key !== r.key))}><Trash2 size={14} /></button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {warnings.length > 0 && (
        <div role="alert" className="mt-3 rounded-lg border border-soon/30 bg-soon-bg px-3 py-2.5 text-sm text-soon">
          <p className="font-semibold">Please check these dates</p>
          <ul className="mt-1 list-disc pl-5">{warnings.map((w, k) => <li key={k}>{rows[w.line]?.name}: {w.message}</li>)}</ul>
          <button className="btn-outline mt-2 h-8" onClick={() => submit(true)}>Dates are right, book in anyway</button>
        </div>
      )}
      <ErrorNote error={err} className="mt-3" />
    </Dialog>
  );
}

function Receipts() {
  const list = useGoodsReceipts();
  return (
    <Panel title="Goods received">
      <ErrorNote error={list.error} className="mx-4 mb-3" />
      {list.isLoading && <Skeleton className="mx-4 mb-4 h-40" />}
      {list.data?.length === 0 && <Empty icon={Truck} title="Nothing received yet" />}
      {!!list.data?.length && (
        <div className="overflow-x-auto border-t border-ink-200">
          <table className="w-full text-sm">
            <thead className="bg-ink-50 text-left text-xs text-ink-500"><tr><th className="px-4 py-2">Receipt</th><th className="px-3 py-2">Supplier</th><th className="px-3 py-2">Invoice</th><th className="px-3 py-2">Order</th><th className="px-3 py-2 text-right">Total</th></tr></thead>
            <tbody className="divide-y divide-ink-200">
              {list.data.map((g) => (
                <tr key={g.id}>
                  <td className="px-4 py-2.5"><span className="font-mono font-semibold">{g.number}</span><div className="text-xs text-ink-500">{fmtDateTime(g.createdAt)} · {g.lines} line{g.lines === 1 ? "" : "s"}</div></td>
                  <td className="px-3 py-2.5">{g.supplier.name}</td>
                  <td className="px-3 py-2.5 text-xs">{g.supplierInvoiceNo ?? "—"}</td>
                  <td className="px-3 py-2.5 font-mono text-xs">{g.poNumber ?? "Direct"}</td>
                  <td className="px-3 py-2.5 text-right tabular font-semibold">{formatINR(g.totalPaise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

/* ================================================================ suppliers */

function Suppliers() {
  const { can } = useAuth();
  const list = useSuppliers();
  const [edit, setEdit] = useState<Supplier | "new" | null>(null);
  const state = (c: string | null) => GST_STATES.find(([k]) => k === c)?.[1] ?? "—";
  return (
    <Panel title="Suppliers" action={can("suppliers.manage") && <button className="btn-outline h-9" onClick={() => setEdit("new")}><Plus size={16} /> Add supplier</button>}>
      <ErrorNote error={list.error} className="mx-4 mb-3" />
      {list.isLoading && <Skeleton className="mx-4 mb-4 h-40" />}
      {!!list.data?.length && (
        <ul className="divide-y divide-ink-200 border-t border-ink-200">
          {list.data.map((s) => (
            <li key={s.id} className="flex items-start justify-between gap-3 px-4 py-3">
              <div>
                <div className="font-semibold">{s.name} {!s.isActive && <Badge>Inactive</Badge>}</div>
                <div className="text-xs text-ink-500">{[s.gstin ?? "No GSTIN", state(s.stateCode), s.paymentTermsDays ? `${s.paymentTermsDays}-day terms` : "Pay on delivery"].join(" · ")}</div>
                <div className="text-xs text-ink-500">{[s.contactName, s.phone, s.email].filter(Boolean).join(" · ")}</div>
              </div>
              {can("suppliers.manage") && <button className="btn-ghost h-8 px-2 text-sm" onClick={() => setEdit(s)}>Edit</button>}
            </li>
          ))}
        </ul>
      )}
      {edit && <SupplierDialog s={edit === "new" ? null : edit} onClose={() => setEdit(null)} />}
    </Panel>
  );
}

function SupplierDialog({ s, onClose }: { s: Supplier | null; onClose: () => void }) {
  const save = useSaveSupplier();
  const [f, setF] = useState({
    name: s?.name ?? "", gstin: s?.gstin ?? "", stateCode: s?.stateCode ?? "", contactName: s?.contactName ?? "", phone: s?.phone ?? "",
    email: s?.email ?? "", paymentTermsDays: String(s?.paymentTermsDays ?? 0), isActive: s?.isActive ?? true,
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate({
      id: s?.id, name: f.name, gstin: f.gstin.trim().toUpperCase() || undefined, stateCode: f.stateCode || undefined, contactName: f.contactName || undefined,
      phone: f.phone || undefined, email: f.email || undefined, paymentTermsDays: Number(f.paymentTermsDays) || 0, ...(s ? { isActive: f.isActive } : {}),
    }, { onSuccess: onClose });
  };
  const err = save.error;
  return (
    <Dialog open onClose={onClose} title={s ? "Edit supplier" : "Add supplier"}
      footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" form="supplier" disabled={save.isPending || !f.name}>Save</button></>}>
      <form id="supplier" onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" required value={f.name} onChange={set("name")} className="sm:col-span-2" error={fieldErr(err, "name")} />
        <Field label="GSTIN" value={f.gstin} onChange={set("gstin")} error={fieldErr(err, "gstin")} hint="Sets the state automatically" />
        <SelectField label="State" value={f.stateCode} onChange={set("stateCode")} error={fieldErr(err, "stateCode")}>
          <option value="">—</option>
          {GST_STATES.map(([c, n]) => <option key={c} value={c}>{n} ({c})</option>)}
        </SelectField>
        <Field label="Contact person" value={f.contactName} onChange={set("contactName")} />
        <Field label="Phone" value={f.phone} onChange={set("phone")} error={fieldErr(err, "phone")} />
        <Field label="Email" type="email" value={f.email} onChange={set("email")} error={fieldErr(err, "email")} />
        <Field label="Payment terms (days)" inputMode="numeric" value={f.paymentTermsDays} onChange={set("paymentTermsDays")} error={fieldErr(err, "paymentTermsDays")} />
        {s && <label className="sm:col-span-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Active supplier</label>}
        <ErrorNote error={err instanceof ApiError && err.errors.length ? null : err} className="sm:col-span-2" />
      </form>
    </Dialog>
  );
}
