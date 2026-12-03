import { useState } from "react";
import { ArrowRightLeft, Boxes, ClipboardCheck, History, MinusCircle, Search } from "lucide-react";
import { ADJUSTMENT_REASONS, ADJUSTMENT_REASON_LABEL, WASTAGE_REASONS, formatINR, reasonAllows, type AdjustmentReason } from "@smartexpiry/shared";
import { Badge, ExpiryPill, PageHeader, Panel, Skeleton } from "@/components/ui";
import { Dialog, Empty, ErrorNote, Field, SelectField, fieldErr, fmtDateTime } from "@/components/forms";
import { useAuth } from "@/auth/AuthContext";
import { useStores } from "@/lib/queries";
import { fmtQty, useStockLocations } from "@/lib/catalogue";
import {
  useAdjust, useAdjustments, useCount, useCountAction, useCounts, useDispatch, useOnHand, useReceiveTransfer, useRecordCount, useStartCount, useTransfers,
  type OnHand, type TransferRow,
} from "@/lib/inventory";

type Tab = "stock" | "transfers" | "counts" | "history";

export default function Inventory() {
  const { can } = useAuth();
  const [tab, setTab] = useState<Tab>("stock");
  const tabs: [Tab, string, boolean][] = [
    ["stock", "Stock on hand", true], ["transfers", "Transfers", can("transfers.manage")],
    ["counts", "Stock counts", can("counts.manage")], ["history", "Adjustments & wastage", true],
  ];
  return (
    <>
      <PageHeader eyebrow="Stock" title="Inventory" />
      <div className="mb-4 flex gap-1 overflow-x-auto border-b border-ink-200" role="tablist">
        {tabs.filter(([, , ok]) => ok).map(([t, label]) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
            className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-semibold ${tab === t ? "border-brand-600 text-brand-700" : "border-transparent text-ink-500 hover:text-ink-900"}`}>{label}</button>
        ))}
      </div>
      {tab === "stock" && <OnHandTab />}
      {tab === "transfers" && <Transfers />}
      {tab === "counts" && <Counts />}
      {tab === "history" && <History_ />}
    </>
  );
}

/* ================================================================ stock on hand */

function OnHandTab() {
  const { can } = useAuth();
  const stores = useStores();
  const [storeId, setStoreId] = useState("");
  const [q, setQ] = useState("");
  const list = useOnHand(storeId, q.trim().length >= 2 ? q.trim() : "");
  const [adjust, setAdjust] = useState<OnHand | null>(null);
  const [move, setMove] = useState<OnHand | null>(null);
  const value = (list.data ?? []).reduce((a, r) => a + r.qty * r.unitCostPaise, 0);
  return (
    <Panel title="Stock on hand" action={<span className="text-sm text-ink-500">Value at cost <b className="tabular text-ink-900">{formatINR(Math.round(value))}</b></span>}>
      <div className="flex flex-wrap gap-2 px-4 pb-3">
        <label className="relative min-w-56 flex-1">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" aria-hidden="true" />
          <input className="input pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Product, batch or barcode" aria-label="Search stock" />
        </label>
        {stores.data && stores.data.length > 1 && (
          <select className="input w-auto" value={storeId} onChange={(e) => setStoreId(e.target.value)} aria-label="Store">
            <option value="">All my stores</option>
            {stores.data.map((s) => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}
          </select>
        )}
      </div>
      <ErrorNote error={list.error} className="mx-4 mb-3" />
      {list.isLoading && <Skeleton className="mx-4 mb-4 h-48" />}
      {list.data?.length === 0 && <Empty icon={Boxes} title="No stock found" />}
      {!!list.data?.length && (
        <div className="overflow-x-auto border-t border-ink-200">
          <table className="w-full text-sm">
            <thead className="bg-ink-50 text-left text-xs text-ink-500"><tr><th className="px-4 py-2">Product</th><th className="px-3 py-2">Batch</th><th className="px-3 py-2">Expiry</th><th className="px-3 py-2">Where</th><th className="px-3 py-2 text-right">Qty</th><th className="px-3 py-2 text-right">Value</th><th className="px-3 py-2" /></tr></thead>
            <tbody className="divide-y divide-ink-200">
              {list.data.map((r) => (
                <tr key={`${r.batchId}:${r.locationId}`}>
                  <td className="px-4 py-2.5 font-medium">{r.product}</td>
                  <td className="px-3 py-2.5 font-mono text-xs">{r.batchNo}</td>
                  <td className="px-3 py-2.5"><ExpiryPill date={r.expiryDate} compact /></td>
                  <td className="px-3 py-2.5 text-xs"><span className="font-mono">{r.store.code}</span> · {r.location.name}</td>
                  <td className="px-3 py-2.5 text-right tabular font-semibold">{fmtQty(r.qty, r.uom)}</td>
                  <td className="px-3 py-2.5 text-right tabular">{formatINR(Math.round(r.qty * r.unitCostPaise))}</td>
                  <td className="px-3 py-2.5 whitespace-nowrap text-right">
                    {can("stock.adjust") && <button className="btn-ghost h-8 px-2 text-xs" onClick={() => setAdjust(r)}><MinusCircle size={14} /> Adjust</button>}
                    {can("transfers.manage") && <button className="btn-ghost h-8 px-2 text-xs" onClick={() => setMove(r)}><ArrowRightLeft size={14} /> Move</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {adjust && <AdjustDialog row={adjust} onClose={() => setAdjust(null)} />}
      {move && <MoveDialog row={move} onClose={() => setMove(null)} />}
    </Panel>
  );
}

function AdjustDialog({ row, onClose }: { row: OnHand; onClose: () => void }) {
  const adjust = useAdjust();
  const expired = !!row.expiryDate && row.expiryDate < new Date().toISOString().slice(0, 10);
  const [reason, setReason] = useState<AdjustmentReason>(expired ? "EXPIRED" : "DAMAGED");
  const [qty, setQty] = useState(expired ? String(row.qty) : "");
  const [note, setNote] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const n = Number(qty);
  // Wastage-type reasons and losses take stock off; "found" adds it.
  const signed = reason === "FOUND" || reason === "OTHER" ? n : -n;
  const ok = Number.isFinite(n) && reasonAllows(reason, signed) && (signed > 0 || -signed <= row.qty);
  const submit = () => adjust.mutate({ reason, note: note || undefined, lines: [{ batchId: row.batchId, locationId: row.locationId, qty: signed }] }, {
    onSuccess: (r) => setDone(`${r.number} posted · ${formatINR(Math.abs(r.valuePaise))} at cost`),
  });
  return (
    <Dialog open onClose={onClose} title={`Adjust ${row.product}`} footer={done ? <button className="btn-primary" onClick={onClose}>Done</button> : <>
      <button className="btn-ghost" onClick={onClose}>Cancel</button>
      <button className="btn-primary" disabled={!ok || adjust.isPending} onClick={submit}>{WASTAGE_REASONS.includes(reason as never) ? "Write off" : "Post adjustment"}</button>
    </>}>
      <p className="text-sm text-ink-500">Batch <span className="font-mono">{row.batchNo}</span> · {row.store.code} {row.location.name} · on hand {fmtQty(row.qty, row.uom)}</p>
      {done ? <p className="mt-4 rounded-lg bg-brand-50 px-3 py-2.5 text-sm text-brand-800" role="status">{done}</p> : (
        <div className="mt-4 grid gap-3">
          <SelectField label="Reason" value={reason} onChange={(e) => setReason(e.target.value as AdjustmentReason)}>
            {ADJUSTMENT_REASONS.filter((r) => r !== "COUNT_VARIANCE").map((r) => <option key={r} value={r}>{ADJUSTMENT_REASON_LABEL[r]}</option>)}
          </SelectField>
          <Field label={reason === "FOUND" ? "Quantity found" : reason === "OTHER" ? "Change (+ adds, − removes)" : "Quantity to remove"} inputMode="decimal"
            value={qty} onChange={(e) => setQty(e.target.value)} error={fieldErr(adjust.error, "lines.0.qty")}
            hint={ok ? `Value ${formatINR(Math.round(Math.abs(signed) * row.unitCostPaise))} at cost` : undefined} />
          {reason === "OTHER" && <p className="-mt-2 text-xs text-ink-500">For "Other", enter a negative number to remove stock.</p>}
          <Field label="Note" value={note} onChange={(e) => setNote(e.target.value)} />
          <ErrorNote error={adjust.error} />
        </div>
      )}
    </Dialog>
  );
}

function MoveDialog({ row, onClose }: { row: OnHand; onClose: () => void }) {
  const locations = useStockLocations();
  const dispatch = useDispatch();
  const [to, setTo] = useState("");
  const [qty, setQty] = useState(String(row.qty));
  const [note, setNote] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const dest = (locations.data ?? []).filter((l) => l.id !== row.locationId);
  const target = dest.find((l) => l.id === to);
  const n = Number(qty);
  const submit = () => dispatch.mutate({ fromLocationId: row.locationId, toLocationId: to, note: note || undefined, lines: [{ batchId: row.batchId, qty: n }] }, {
    onSuccess: (r) => setDone(r.status === "RECEIVED" ? `${r.number}: moved.` : `${r.number} dispatched. The receiving store confirms what arrives.`),
  });
  return (
    <Dialog open onClose={onClose} title={`Move ${row.product}`} footer={done ? <button className="btn-primary" onClick={onClose}>Done</button> : <>
      <button className="btn-ghost" onClick={onClose}>Cancel</button>
      <button className="btn-primary" disabled={!to || !(n > 0 && n <= row.qty) || dispatch.isPending} onClick={submit}>{target && target.storeId !== row.store.id ? "Dispatch" : "Move"}</button>
    </>}>
      <p className="text-sm text-ink-500">Batch <span className="font-mono">{row.batchNo}</span> · from {row.store.code} {row.location.name} · on hand {fmtQty(row.qty, row.uom)}</p>
      {done ? <p className="mt-4 rounded-lg bg-brand-50 px-3 py-2.5 text-sm text-brand-800" role="status">{done}</p> : (
        <div className="mt-4 grid gap-3">
          <SelectField label="To" value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Choose…</option>
            {dest.map((l) => <option key={l.id} value={l.id}>{l.store.code} · {l.name}{l.storeId !== row.store.id ? " (another store)" : ""}</option>)}
          </SelectField>
          <Field label="Quantity" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} error={fieldErr(dispatch.error, "lines.0.qty")} />
          <Field label="Note" value={note} onChange={(e) => setNote(e.target.value)} />
          <ErrorNote error={dispatch.error} />
        </div>
      )}
    </Dialog>
  );
}

/* ================================================================ transfers */

function Transfers() {
  const list = useTransfers();
  const [receive, setReceive] = useState<TransferRow | null>(null);
  return (
    <Panel title="Transfers">
      <p className="px-4 pb-3 text-sm text-ink-500">Start a transfer with <b>Move</b> on the stock tab. Moves between stores wait here until the receiving store confirms them.</p>
      <ErrorNote error={list.error} className="mx-4 mb-3" />
      {list.isLoading && <Skeleton className="mx-4 mb-4 h-40" />}
      {list.data?.length === 0 && <Empty icon={ArrowRightLeft} title="No transfers yet" />}
      {!!list.data?.length && (
        <ul className="divide-y divide-ink-200 border-t border-ink-200">
          {list.data.map((t) => (
            <li key={t.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2"><span className="font-mono font-semibold">{t.number}</span>
                  <Badge tone={t.status === "RECEIVED" ? "good" : "warn"}>{t.status === "RECEIVED" ? "Received" : "In transit"}</Badge></div>
                <div className="text-sm">{t.from.store.code} {t.from.location} → {t.to.store.code} {t.to.location}</div>
                <div className="text-xs text-ink-500">
                  {t.lines.map((l) => `${l.product} ${fmtQty(l.qty, l.uom)}${l.receivedQty != null && l.receivedQty !== l.qty ? ` (received ${fmtQty(l.receivedQty, l.uom)})` : ""}`).join(" · ")}
                </div>
                <div className="text-xs text-ink-500">Sent {fmtDateTime(t.dispatchedAt)}{t.receivedAt ? ` · received ${fmtDateTime(t.receivedAt)}` : ""}{t.note ? ` · ${t.note}` : ""}</div>
              </div>
              {t.canReceive && <button className="btn-primary h-9" onClick={() => setReceive(t)}>Receive</button>}
            </li>
          ))}
        </ul>
      )}
      {receive && <ReceiveTransferDialog t={receive} onClose={() => setReceive(null)} />}
    </Panel>
  );
}

function ReceiveTransferDialog({ t, onClose }: { t: TransferRow; onClose: () => void }) {
  const rx = useReceiveTransfer();
  const [got, setGot] = useState<Record<string, string>>(() => Object.fromEntries(t.lines.map((l) => [l.batchId, String(l.qty)])));
  const valid = t.lines.every((l) => { const n = Number(got[l.batchId]); return got[l.batchId] !== "" && n >= 0 && n <= l.qty; });
  const submit = () => rx.mutate({ id: t.id, lines: t.lines.map((l) => ({ batchId: l.batchId, receivedQty: Number(got[l.batchId]) })) }, { onSuccess: onClose });
  return (
    <Dialog open onClose={onClose} title={`Receive ${t.number}`} footer={<>
      <button className="btn-ghost" onClick={onClose}>Cancel</button>
      <button className="btn-primary" disabled={!valid || rx.isPending} onClick={submit}>Confirm receipt</button>
    </>}>
      <p className="text-sm text-ink-500">From {t.from.store.code} {t.from.location} into {t.to.location}. Enter what actually arrived; any shortage is recorded on the transfer.</p>
      <table className="mt-3 w-full text-sm">
        <thead className="text-left text-xs text-ink-500"><tr><th className="py-1">Product</th><th className="text-right">Sent</th><th className="w-28 pl-2">Arrived</th></tr></thead>
        <tbody className="divide-y divide-ink-200">
          {t.lines.map((l) => (
            <tr key={l.batchId}>
              <td className="py-1.5">{l.product}<div className="font-mono text-xs text-ink-500">{l.batchNo}</div></td>
              <td className="text-right tabular">{fmtQty(l.qty, l.uom)}</td>
              <td className="pl-2"><input className="input h-9" inputMode="decimal" aria-label={`Arrived ${l.product}`} value={got[l.batchId]} onChange={(e) => setGot({ ...got, [l.batchId]: e.target.value })} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <ErrorNote error={rx.error} className="mt-3" />
    </Dialog>
  );
}

/* ================================================================ counts */

function Counts() {
  const list = useCounts();
  const locations = useStockLocations();
  const start = useStartCount();
  const [loc, setLoc] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Panel title="Stock counts">
      <div className="flex flex-wrap items-end gap-2 px-4 pb-3">
        <SelectField label="Count a location" value={loc} onChange={(e) => setLoc(e.target.value)} className="min-w-64">
          <option value="">Choose…</option>
          {locations.data?.map((l) => <option key={l.id} value={l.id}>{l.store.code} · {l.name}</option>)}
        </SelectField>
        <button className="btn-primary" disabled={!loc || start.isPending} onClick={() => start.mutate({ locationId: loc }, { onSuccess: (r) => { setLoc(""); setOpen(r.id); } })}>
          <ClipboardCheck size={16} /> Start count
        </button>
      </div>
      <ErrorNote error={start.error ?? list.error} className="mx-4 mb-3" />
      {list.isLoading && <Skeleton className="mx-4 mb-4 h-32" />}
      {list.data?.length === 0 && <Empty icon={ClipboardCheck} title="No counts yet" />}
      {!!list.data?.length && (
        <ul className="divide-y divide-ink-200 border-t border-ink-200">
          {list.data.map((c) => (
            <li key={c.id}>
              <button className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-ink-50" onClick={() => setOpen(c.id)}>
                <span>
                  <span className="font-mono font-semibold">{c.number}</span> <span className="text-sm">{c.store.code} · {c.location}</span>
                  <span className="block text-xs text-ink-500">Started {fmtDateTime(c.startedAt)} · {c.counted} of {c.lines} counted</span>
                </span>
                <Badge tone={c.status === "OPEN" ? "warn" : c.status === "POSTED" ? "good" : "neutral"}>{c.status === "OPEN" ? "In progress" : c.status === "POSTED" ? "Posted" : "Cancelled"}</Badge>
              </button>
            </li>
          ))}
        </ul>
      )}
      {open && <CountDialog id={open} onClose={() => setOpen(null)} />}
    </Panel>
  );
}

function CountDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const count = useCount(id);
  const record = useRecordCount();
  const action = useCountAction();
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [result, setResult] = useState<string | null>(null);
  const c = count.data;
  const isOpen = c?.status === "OPEN";
  const value = (batchId: string, saved: number | null) => edits[batchId] ?? (saved == null ? "" : String(saved));
  const dirty = Object.keys(edits).length > 0;
  const save = () => record.mutateAsync({ id, lines: Object.entries(edits).map(([batchId, v]) => ({ batchId, countedQty: v === "" ? null : Number(v) })) }).then(() => setEdits({}));
  const post = async () => {
    if (dirty) await save();
    action.mutate({ id, action: "post" }, { onSuccess: (r) => setResult(r.variances ? `${r.variances} difference${r.variances === 1 ? "" : "s"} posted · ${formatINR(Math.abs(r.valuePaise ?? 0))} at cost` : "No differences. Count closed.") });
  };
  const uncounted = c?.lines.filter((l) => value(l.batchId, l.countedQty) === "").length ?? 0;
  return (
    <Dialog open onClose={onClose} wide title={c ? `${c.number} · ${c.store.code} ${c.location.name}` : "Stock count"} footer={c && isOpen && !result ? <>
      <button className="btn-ghost mr-auto text-bad" disabled={action.isPending} onClick={() => action.mutate({ id, action: "cancel" }, { onSuccess: onClose })}>Cancel count</button>
      <button className="btn-outline" disabled={!dirty || record.isPending} onClick={save}>Save progress</button>
      <button className="btn-primary" disabled={action.isPending || record.isPending} onClick={post}>Post count</button>
    </> : <button className="btn-primary" onClick={onClose}>Close</button>}>
      <ErrorNote error={count.error ?? record.error ?? action.error} className="mb-3" />
      {!c && <Skeleton className="h-48" />}
      {result && <p className="mb-3 rounded-lg bg-brand-50 px-3 py-2.5 text-sm text-brand-800" role="status">{result}</p>}
      {c && (
        <>
          {isOpen && <p className="text-sm text-ink-500">Count what's physically on the shelf. Batches left blank are not changed when you post{uncounted ? ` (${uncounted} blank)` : ""}.</p>}
          <table className="mt-3 w-full text-sm">
            <thead className="text-left text-xs text-ink-500"><tr><th className="py-1">Product</th><th>Batch</th><th>Expiry</th><th className="text-right">Expected</th><th className="w-28 pl-2">Counted</th><th className="text-right">Diff</th></tr></thead>
            <tbody className="divide-y divide-ink-200">
              {c.lines.map((l) => {
                const v = value(l.batchId, l.countedQty);
                const diff = v === "" ? null : Number(v) - l.expectedQty;
                return (
                  <tr key={l.batchId}>
                    <td className="py-1.5">{l.product}</td>
                    <td className="font-mono text-xs">{l.batchNo}</td>
                    <td><ExpiryPill date={l.expiryDate} compact /></td>
                    <td className="text-right tabular">{fmtQty(l.expectedQty, l.uom)}</td>
                    <td className="pl-2">{isOpen
                      ? <input className="input h-9" inputMode="decimal" aria-label={`Counted ${l.product}`} value={v} onChange={(e) => setEdits({ ...edits, [l.batchId]: e.target.value })} />
                      : <span className="tabular">{l.countedQty == null ? "—" : fmtQty(l.countedQty, l.uom)}</span>}</td>
                    <td className={`text-right tabular ${diff ? (diff < 0 ? "text-bad" : "text-brand-700") : "text-ink-400"}`}>{diff == null ? "" : diff === 0 ? "0" : `${diff > 0 ? "+" : ""}${Math.round(diff * 1000) / 1000}`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}
    </Dialog>
  );
}

/* ================================================================ history */

function History_() {
  const list = useAdjustments();
  const KIND: Record<string, ["neutral" | "bad" | "info", string]> = { WASTAGE: ["bad", "Wastage"], ADJUSTMENT: ["neutral", "Adjustment"], COUNT: ["info", "Count"] };
  const wasted = (list.data ?? []).filter((a) => a.kind === "WASTAGE").reduce((s, a) => s + Math.abs(a.valuePaise), 0);
  return (
    <Panel title="Adjustments & wastage" action={<span className="text-sm text-ink-500">Wastage shown <b className="tabular text-bad">{formatINR(wasted)}</b></span>}>
      <ErrorNote error={list.error} className="mx-4 mb-3" />
      {list.isLoading && <Skeleton className="mx-4 mb-4 h-40" />}
      {list.data?.length === 0 && <Empty icon={History} title="No adjustments yet" />}
      {!!list.data?.length && (
        <ul className="divide-y divide-ink-200 border-t border-ink-200">
          {list.data.map((a) => (
            <li key={a.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2"><span className="font-mono font-semibold">{a.number}</span><Badge tone={KIND[a.kind]![0]}>{KIND[a.kind]![1]}</Badge>
                  <span className="text-sm">{ADJUSTMENT_REASON_LABEL[a.reason]}</span></div>
                <div className="text-xs text-ink-500">{a.lines.map((l) => `${l.product} (${l.batchNo}) ${l.qty > 0 ? "+" : ""}${fmtQty(l.qty, l.uom)}`).join(" · ")}</div>
                <div className="text-xs text-ink-500">{a.store.code} · {fmtDateTime(a.createdAt)}{a.by ? ` · ${a.by}` : ""}{a.note ? ` · ${a.note}` : ""}</div>
              </div>
              <span className={`tabular font-semibold ${a.valuePaise < 0 ? "text-bad" : ""}`}>{formatINR(a.valuePaise)}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
