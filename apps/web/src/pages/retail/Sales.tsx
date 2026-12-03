import { useState } from "react";
import { Link } from "react-router";
import { CircleCheck, CloudOff, MonitorSmartphone, Printer, Receipt, Send, Undo2, Users } from "lucide-react";
import { PAYMENT_LABEL, SYNC_ISSUE_LABEL, formatINR, type SyncIssueCode } from "@smartexpiry/shared";
import { Badge, PageHeader, Panel, Skeleton } from "@/components/ui";
import { Dialog, Empty, ErrorNote, Field, fmtDateTime, fmtDay } from "@/components/forms";
import { InvoicePaper, PrintLayer, printDocument, type PaperSize } from "@/components/Invoice";
import { ReturnDialog } from "@/components/ReturnDialog";
import { CreditNoteDialog } from "@/pages/Pos";
import { useAuth } from "@/auth/AuthContext";
import { useStores } from "@/lib/queries";
import {
  useCustomers, useEbill, useResolveIssue, useSale, useSales, useShift, useShifts, useSyncIssues, useTerminals, useUpdateTerminal,
  type InvoiceDoc, type SyncIssueRow,
} from "@/lib/pos";

type Tab = "invoices" | "shifts" | "issues" | "terminals";
const TABS: { id: Tab; label: string; perm?: "terminals.manage" }[] = [
  { id: "invoices", label: "Invoices" }, { id: "shifts", label: "Shifts" }, { id: "issues", label: "Sync issues" }, { id: "terminals", label: "Tills", perm: "terminals.manage" },
];

function StorePicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const stores = useStores();
  if ((stores.data?.length ?? 0) < 2) return null;
  return (
    <select className="input h-9 w-auto" aria-label="Store" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">All stores</option>
      {stores.data?.map((s) => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}
    </select>
  );
}

/** Invoices, shifts, offline-sync issues and tills for managers (FR-POS-04..07). */
export default function Sales() {
  const { can } = useAuth();
  const [tab, setTab] = useState<Tab>("invoices");
  const [storeId, setStoreId] = useState("");
  const issues = useSyncIssues("open");
  return (
    <>
      <PageHeader eyebrow="Sales" title="Invoices and tills">
        <StorePicker value={storeId} onChange={setStoreId} />
        <Link to="/pos" className="btn-primary">Open POS</Link>
      </PageHeader>
      <div className="mb-4 flex gap-1 border-b border-ink-200" role="tablist">
        {TABS.filter((t) => !t.perm || can(t.perm)).map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-semibold ${tab === t.id ? "border-brand-600 text-brand-800" : "border-transparent text-ink-500 hover:text-ink-900"}`}>
            {t.label}{t.id === "issues" && !!issues.data?.length && <span className="ml-1.5 rounded-full bg-soon-bg px-1.5 text-xs text-soon">{issues.data.length}</span>}
          </button>
        ))}
      </div>
      {tab === "invoices" && <Invoices storeId={storeId} />}
      {tab === "shifts" && <Shifts storeId={storeId} />}
      {tab === "issues" && <Issues />}
      {tab === "terminals" && <Terminals storeId={storeId} />}
    </>
  );
}

/* ---------------------------------------------------------------- invoices */

function Invoices({ storeId }: { storeId: string }) {
  const [q, setQ] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const sales = useSales({ storeId: storeId || undefined, q: q.trim() || undefined, from: from || undefined, to: to || undefined });
  const total = sales.data?.reduce((a, s) => a + s.totalPaise, 0) ?? 0;
  return (
    <Panel title={sales.data ? `${sales.data.length} bills · ${formatINR(total)}` : "Bills"} action={
      <div className="flex flex-wrap gap-2">
        <input className="input h-9 w-48" placeholder="Invoice no. or mobile" aria-label="Search bills" value={q} onChange={(e) => setQ(e.target.value)} />
        <input className="input h-9 w-auto" type="date" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} />
        <input className="input h-9 w-auto" type="date" aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
    }>
      <ErrorNote error={sales.error} className="mx-4 mb-3" />
      {sales.isLoading && <Skeleton className="mx-4 mb-4 h-48" />}
      {sales.data?.length === 0 && <Empty icon={Receipt} title="No bills match">Bills appear here as soon as a till saves them, or when an offline till syncs.</Empty>}
      {!!sales.data?.length && (
        <div className="overflow-x-auto border-t border-ink-200">
          <table className="w-full text-sm">
            <thead className="bg-ink-50 text-left text-xs text-ink-500">
              <tr><th className="px-4 py-2">Invoice</th><th className="px-4 py-2">When</th><th className="px-4 py-2">Till · cashier</th><th className="px-4 py-2">Customer</th><th className="px-4 py-2">Paid by</th><th className="px-4 py-2 text-right">Total</th></tr>
            </thead>
            <tbody className="divide-y divide-ink-200">
              {sales.data.map((s) => (
                <tr key={s.id} className="cursor-pointer hover:bg-ink-50" onClick={() => setOpen(s.id)}>
                  <td className="px-4 py-2.5">
                    <span className="font-mono font-semibold">{s.invoiceNo}</span>
                    <span className="ml-2 inline-flex gap-1">
                      {s.b2b && <Badge tone="info">B2B</Badge>}
                      {s.offline && <Badge>Offline</Badge>}
                      {s.source === "IMPORT" && <Badge tone="info">Imported</Badge>}
                      {s.returns > 0 && <Badge tone="warn">Returned</Badge>}
                      {s.openIssues > 0 && <Badge tone="bad">Check</Badge>}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-ink-700">{fmtDateTime(s.billedAt)}</td>
                  <td className="px-4 py-2.5">{s.store.code} {s.terminal ?? ""}<span className="block text-xs text-ink-500">{s.terminal ? s.cashier ?? "—" : "From your POS"}</span></td>
                  <td className="px-4 py-2.5 font-mono text-xs">{s.customerMobile ?? ""}</td>
                  <td className="px-4 py-2.5 text-xs">{s.methods.map((m) => PAYMENT_LABEL[m]).join(" + ")}</td>
                  <td className="px-4 py-2.5 text-right font-semibold tabular">{formatINR(s.totalPaise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <InvoiceDetail id={open} onClose={() => setOpen(null)} />}
    </Panel>
  );
}

function InvoiceDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const { can } = useAuth();
  const sale = useSale(id);
  const ebill = useEbill();
  const [size, setSize] = useState<PaperSize>("80mm");
  const [mobile, setMobile] = useState("");
  const [returning, setReturning] = useState(false);
  const [note, setNote] = useState<{ doc: InvoiceDoc; cn: InvoiceDoc["returns"][number] } | null>(null);
  const doc = sale.data;
  const print = (s: PaperSize) => { setSize(s); setTimeout(() => printDocument(s), 50); };
  const canReturn = doc && doc.source !== "IMPORT" && can("sales.refund") && doc.lines.some((l) => l.qty > l.returnedQty);

  if (note) return <CreditNoteDialog doc={note.doc} cn={note.cn} onClose={() => setNote(null)} />;
  if (returning && doc) {
    return <ReturnDialog doc={doc} canRefund onClose={() => setReturning(false)}
      onDone={async (r) => { setReturning(false); const fresh = (await sale.refetch()).data; if (fresh) setNote({ doc: fresh, cn: fresh.returns.find((x) => x.id === r.id)! }); }} />;
  }
  return (
    <Dialog open onClose={onClose} wide title={doc ? `Invoice ${doc.invoiceNo}` : "Invoice"} footer={<>
      {canReturn && <button className="btn-outline mr-auto" onClick={() => setReturning(true)}><Undo2 size={16} /> Return items</button>}
      <button className="btn-outline" disabled={!doc} onClick={() => print("80mm")}><Printer size={16} /> 80 mm</button>
      <button className="btn-outline" disabled={!doc} onClick={() => print("A4")}><Printer size={16} /> A4</button>
      <button className="btn-primary" onClick={onClose}>Close</button>
    </>}>
      <ErrorNote error={sale.error} />
      {sale.isLoading && <Skeleton className="h-64" />}
      {doc && (
        <div className="grid gap-4 md:grid-cols-[auto_minmax(0,1fr)]">
          <div className="max-h-[60vh] overflow-auto rounded-lg border border-ink-200 p-3"><InvoicePaper doc={doc} size="80mm" /></div>
          <div className="grid h-fit gap-4 text-sm">
            {doc.issues.length > 0 && (
              <div>
                <h3 className="font-semibold">Sync issues</h3>
                <ul className="mt-1 grid gap-1">{doc.issues.map((i) => <li key={i.id} className={i.resolvedAt ? "text-ink-500" : "text-soon"}>{i.message}{i.resolution ? ` · resolved: ${i.resolution}` : ""}</li>)}</ul>
              </div>
            )}
            {doc.returns.length > 0 && (
              <div>
                <h3 className="font-semibold">Credit notes</h3>
                <ul className="mt-1 divide-y divide-ink-200">
                  {doc.returns.map((r) => (
                    <li key={r.id} className="flex items-center justify-between gap-2 py-1.5">
                      <span><span className="font-mono">{r.number}</span><span className="block text-xs text-ink-500">{fmtDateTime(r.createdAt)} · {r.reason}</span></span>
                      <button className="btn-ghost h-8" onClick={() => setNote({ doc, cn: r })}>{formatINR(r.totalPaise)} <Printer size={14} /></button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <form onSubmit={(e) => { e.preventDefault(); ebill.mutate({ id: doc.id, mobile: mobile || undefined }); }}>
              <h3 className="font-semibold">Send the e-bill by SMS</h3>
              <div className="mt-1 flex gap-2">
                <input className="input" inputMode="tel" aria-label="Mobile number" placeholder={doc.buyer.mobile ? `To ${doc.buyer.mobile}` : "Customer mobile"} value={mobile} onChange={(e) => setMobile(e.target.value)} />
                <button className="btn-outline shrink-0" disabled={ebill.isPending || (!mobile && !doc.buyer.mobile)}><Send size={16} /> Send</button>
              </div>
              {ebill.data && <p className="mt-1 text-brand-700" role="status">Sent to {ebill.data.to}. <a className="underline" href={ebill.data.link} target="_blank" rel="noreferrer">Open the link</a></p>}
              <ErrorNote error={ebill.error} className="mt-2" />
            </form>
          </div>
        </div>
      )}
      <PrintLayer doc={doc ?? null} size={size} />
    </Dialog>
  );
}

/* ---------------------------------------------------------------- shifts */

function Shifts({ storeId }: { storeId: string }) {
  const [status, setStatus] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const shifts = useShifts({ storeId: storeId || undefined, status: status || undefined });
  return (
    <Panel title="Shifts" action={
      <select className="input h-9 w-auto" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
        <option value="">Open and closed</option><option value="OPEN">Open now</option><option value="CLOSED">Closed</option>
      </select>
    }>
      <ErrorNote error={shifts.error} className="mx-4 mb-3" />
      {shifts.isLoading && <Skeleton className="mx-4 mb-4 h-40" />}
      {shifts.data?.length === 0 && <Empty icon={MonitorSmartphone} title="No shifts yet">A cashier opens a shift at the till with the cash in the drawer.</Empty>}
      {!!shifts.data?.length && (
        <div className="overflow-x-auto border-t border-ink-200">
          <table className="w-full text-sm">
            <thead className="bg-ink-50 text-left text-xs text-ink-500"><tr><th className="px-4 py-2">Till</th><th className="px-4 py-2">Cashier</th><th className="px-4 py-2">Opened</th><th className="px-4 py-2">Closed</th><th className="px-4 py-2 text-right">Bills</th><th className="px-4 py-2 text-right">Sales</th><th className="px-4 py-2 text-right">Cash variance</th></tr></thead>
            <tbody className="divide-y divide-ink-200">
              {shifts.data.map((s) => (
                <tr key={s.id} className="cursor-pointer hover:bg-ink-50" onClick={() => setOpen(s.id)}>
                  <td className="px-4 py-2.5 font-mono">{s.store.code} {s.terminal}</td>
                  <td className="px-4 py-2.5">{s.cashier ?? "—"}</td>
                  <td className="px-4 py-2.5">{fmtDateTime(s.openedAt)}</td>
                  <td className="px-4 py-2.5">{s.closedAt ? fmtDateTime(s.closedAt) : <Badge tone="good">Open</Badge>}</td>
                  <td className="px-4 py-2.5 text-right tabular">{s.bills}</td>
                  <td className="px-4 py-2.5 text-right tabular">{formatINR(s.salesPaise)}</td>
                  <td className={`px-4 py-2.5 text-right font-semibold tabular ${s.variancePaise && s.variancePaise < 0 ? "text-expired" : s.variancePaise ? "text-soon" : ""}`}>
                    {s.variancePaise == null ? "" : s.variancePaise === 0 ? "None" : `${s.variancePaise > 0 ? "+" : "−"}${formatINR(Math.abs(s.variancePaise))}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <ShiftDetail id={open} onClose={() => setOpen(null)} />}
    </Panel>
  );
}

function ShiftDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const r = useShift(id);
  const d = r.data;
  const row = (k: string, v: string, strong = false) => <div className={`contents ${strong ? "font-semibold" : ""}`}><dt className={strong ? "" : "text-ink-500"}>{k}</dt><dd className="text-right">{v}</dd></div>;
  return (
    <Dialog open onClose={onClose} title={d ? `Shift · ${d.store.code} ${d.terminal.name}` : "Shift"} footer={<button className="btn-primary" onClick={onClose}>Close</button>}>
      <ErrorNote error={r.error} />
      {d && (
        <dl className="grid grid-cols-2 gap-y-1 text-sm tabular">
          {row("Cashier", d.cashier ?? "—")}
          {row("Opened", fmtDateTime(d.openedAt))}
          {row("Closed", d.closedAt ? `${fmtDateTime(d.closedAt)}${d.closedBy && d.closedBy !== d.cashier ? ` by ${d.closedBy}` : ""}` : "Still open")}
          {row("Bills", `${d.bills}${d.offlineBills ? ` (${d.offlineBills} offline)` : ""}`)}
          {row("Sales", formatINR(d.salesPaise))}
          {row("Discounts given", formatINR(d.discountPaise))}
          {row("Returns", `${d.returns} · ${formatINR(d.refundsPaise)}`)}
          {d.tenders.map((t) => row(PAYMENT_LABEL[t.method], `${formatINR(t.takenPaise)}${t.refundedPaise ? ` − ${formatINR(t.refundedPaise)}` : ""}`))}
          {row("Opening cash", formatINR(d.openingFloatPaise))}
          {row("Cash expected", formatINR(d.expectedCashPaise), true)}
          {d.countedCashPaise != null && row("Cash counted", formatINR(d.countedCashPaise))}
          {d.variancePaise != null && row("Variance", d.variancePaise === 0 ? "None" : `${d.variancePaise > 0 ? "+" : "−"}${formatINR(Math.abs(d.variancePaise))}`, true)}
          {d.note && <p className="col-span-2 mt-2 text-ink-700">“{d.note}”</p>}
        </dl>
      )}
    </Dialog>
  );
}

/* ---------------------------------------------------------------- sync issues */

function Issues() {
  const { can } = useAuth();
  const [status, setStatus] = useState<"open" | "all">("open");
  const [resolving, setResolving] = useState<SyncIssueRow | null>(null);
  const [sale, setSale] = useState<string | null>(null);
  const issues = useSyncIssues(status);
  return (
    <Panel title="Problems found when offline bills synced" action={
      <select className="input h-9 w-auto" aria-label="Show" value={status} onChange={(e) => setStatus(e.target.value as "open" | "all")}>
        <option value="open">Needs a look</option><option value="all">Include resolved</option>
      </select>
    }>
      <p className="mx-4 mb-3 text-sm text-ink-500">A till that's offline keeps billing. When it reconnects the bill is always kept, because the customer has already paid. Anything that didn't add up is listed here.</p>
      <ErrorNote error={issues.error} className="mx-4 mb-3" />
      {issues.data?.length === 0 && <Empty icon={CircleCheck} title="Nothing to check">Every offline bill synced cleanly.</Empty>}
      {!!issues.data?.length && (
        <ul className="divide-y divide-ink-200 border-t border-ink-200">
          {issues.data.map((i) => (
            <li key={i.id} className={`flex flex-wrap items-start gap-3 px-4 py-3 ${i.resolvedAt ? "opacity-60" : ""}`}>
              <CloudOff size={18} className="mt-0.5 shrink-0 text-soon" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <div className="font-medium">{SYNC_ISSUE_LABEL[i.code as SyncIssueCode] ?? i.code}: {i.message}</div>
                <div className="text-xs text-ink-500">
                  <button className="font-mono text-brand-700 hover:underline" onClick={() => setSale(i.sale.id)}>{i.sale.invoiceNo}</button> · {i.sale.store} · billed {fmtDateTime(i.sale.billedAt)} · found {fmtDateTime(i.createdAt)}
                  {i.resolution && <> · resolved: {i.resolution}</>}
                </div>
              </div>
              {!i.resolvedAt && can("sales.refund") && <button className="btn-outline h-9" onClick={() => setResolving(i)}>Resolve</button>}
            </li>
          ))}
        </ul>
      )}
      {resolving && <ResolveDialog issue={resolving} onClose={() => setResolving(null)} />}
      {sale && <InvoiceDetail id={sale} onClose={() => setSale(null)} />}
    </Panel>
  );
}

function ResolveDialog({ issue, onClose }: { issue: SyncIssueRow; onClose: () => void }) {
  const resolve = useResolveIssue();
  const [text, setText] = useState("");
  return (
    <Dialog open onClose={onClose} title={`Resolve: ${issue.sale.invoiceNo}`} footer={<>
      <button className="btn-ghost" onClick={onClose}>Cancel</button>
      <button className="btn-primary" disabled={text.trim().length < 3 || resolve.isPending} onClick={() => resolve.mutate({ id: issue.id, resolution: text.trim() }, { onSuccess: onClose })}>Mark resolved</button>
    </>}>
      <p className="mb-3 text-sm">{issue.message}</p>
      <Field label="What was done" autoFocus placeholder="e.g. Counted shelf, stock corrected by adjustment" value={text} onChange={(e) => setText(e.target.value)} />
      <ErrorNote error={resolve.error} className="mt-3" />
    </Dialog>
  );
}

/* ---------------------------------------------------------------- tills */

function Terminals({ storeId }: { storeId: string }) {
  const terminals = useTerminals(storeId || undefined);
  const update = useUpdateTerminal();
  const [rename, setRename] = useState<{ id: string; name: string } | null>(null);
  return (
    <Panel title="Tills">
      <p className="mx-4 mb-3 text-sm text-ink-500">To add a till, sign in on that computer as a manager and open the POS. Turning a till off signs it out and frees its place on your plan.</p>
      <ErrorNote error={terminals.error ?? update.error} className="mx-4 mb-3" />
      {!!terminals.data?.length && (
        <ul className="divide-y divide-ink-200 border-t border-ink-200">
          {terminals.data.map((t) => (
            <li key={t.id} className={`flex flex-wrap items-center gap-3 px-4 py-3 ${t.isActive ? "" : "opacity-60"}`}>
              <MonitorSmartphone size={18} className="text-ink-500" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <div className="font-medium"><span className="font-mono">{t.store.code} {t.code}</span> · {t.name}</div>
                <div className="text-xs text-ink-500">{!t.isActive ? "Turned off" : t.paired ? `Paired${t.pairedAt ? ` ${fmtDay(t.pairedAt)}` : ""}${t.lastSeenAt ? ` · last seen ${fmtDateTime(t.lastSeenAt)}` : ""}` : "Waiting to be set up on a computer"}</div>
              </div>
              <button className="btn-ghost h-9" onClick={() => setRename({ id: t.id, name: t.name })}>Rename</button>
              <button className="btn-outline h-9" disabled={update.isPending} onClick={() => update.mutate({ id: t.id, isActive: !t.isActive })}>{t.isActive ? "Turn off" : "Turn on"}</button>
            </li>
          ))}
        </ul>
      )}
      {rename && (
        <Dialog open onClose={() => setRename(null)} title="Rename till" footer={<>
          <button className="btn-ghost" onClick={() => setRename(null)}>Cancel</button>
          <button className="btn-primary" disabled={rename.name.trim().length < 2} onClick={() => update.mutate({ id: rename.id, name: rename.name.trim() }, { onSuccess: () => setRename(null) })}>Save</button>
        </>}>
          <Field label="Name" autoFocus value={rename.name} onChange={(e) => setRename({ ...rename, name: e.target.value })} />
        </Dialog>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------- customers */

/** Customers seen at the till, by mobile (FR-POS-08). Linking to a household app waits for consent in Phase 8. */
export function Customers() {
  const [storeId, setStoreId] = useState("");
  const [q, setQ] = useState("");
  const customers = useCustomers(storeId || undefined);
  const rows = (customers.data ?? []).filter((c) => !q || c.mobile.includes(q.replace(/\D/g, "")) || c.name?.toLowerCase().includes(q.toLowerCase()));
  return (
    <>
      <PageHeader eyebrow="Sales" title="Customers"><StorePicker value={storeId} onChange={setStoreId} /></PageHeader>
      <Panel title={`${rows.length} customers`} action={<input className="input h-9 w-56" placeholder="Mobile or name" aria-label="Search customers" value={q} onChange={(e) => setQ(e.target.value)} />}>
        <p className="mx-4 mb-3 text-sm text-ink-500">Built from the mobile numbers cashiers enter on bills. Mobiles are masked; the household app links purchases only after the customer agrees.</p>
        <ErrorNote error={customers.error} className="mx-4 mb-3" />
        {customers.isLoading && <Skeleton className="mx-4 mb-4 h-40" />}
        {customers.data && rows.length === 0 && <Empty icon={Users} title="No customers yet">Enter the customer's mobile on a bill to start their history.</Empty>}
        {rows.length > 0 && (
          <div className="overflow-x-auto border-t border-ink-200">
            <table className="w-full text-sm">
              <thead className="bg-ink-50 text-left text-xs text-ink-500"><tr><th className="px-4 py-2">Mobile</th><th className="px-4 py-2">Name</th><th className="px-4 py-2 text-right">Visits</th><th className="px-4 py-2 text-right">Spent</th><th className="px-4 py-2">First visit</th><th className="px-4 py-2">Last visit</th></tr></thead>
              <tbody className="divide-y divide-ink-200">
                {rows.map((c) => (
                  <tr key={c.mobile}>
                    <td className="px-4 py-2.5 font-mono">{c.mobile}</td>
                    <td className="px-4 py-2.5">{c.name ?? <span className="text-ink-500">—</span>} {c.registered && <Badge tone="good">On SmartExpiry</Badge>}</td>
                    <td className="px-4 py-2.5 text-right tabular">{c.visits}</td>
                    <td className="px-4 py-2.5 text-right tabular">{formatINR(c.spentPaise)}</td>
                    <td className="px-4 py-2.5">{fmtDay(c.firstVisit)}</td>
                    <td className="px-4 py-2.5">{fmtDateTime(c.lastVisit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}
