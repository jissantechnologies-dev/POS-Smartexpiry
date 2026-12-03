import { useState } from "react";
import { Undo2 } from "lucide-react";
import { PAYMENT_LABEL, PAYMENT_METHODS, formatINR, returnAmounts, type PaymentMethod } from "@smartexpiry/shared";
import { Dialog, ErrorNote, Field, SelectField, fieldErr } from "./forms";
import { useReturn, type InvoiceDoc, type ReturnResult } from "@/lib/pos";

/**
 * Return items against an invoice (FR-POS-05). Each line goes back on the shelf or is written off
 * as damaged. Cashiers need a manager to enter their PIN; the refund leaves from the open shift.
 */
export function ReturnDialog({ doc, shiftId, canRefund, approvers, onClose, onDone }: {
  doc: InvoiceDoc; shiftId?: string; canRefund: boolean; approvers?: { id: string; name: string }[];
  onClose: () => void; onDone: (r: ReturnResult) => void;
}) {
  const ret = useReturn();
  const [qty, setQty] = useState<Record<string, string>>({});
  const [restock, setRestock] = useState<Record<string, boolean>>({});
  const [reason, setReason] = useState("");
  const [method, setMethod] = useState<PaymentMethod>(doc.payments[0]?.method ?? "CASH");
  const [reference, setReference] = useState("");
  const [approver, setApprover] = useState({ userId: "", pin: "" });

  const picked = doc.lines
    .map((l, i) => ({ l, i, q: Number(qty[l.id] || 0) }))
    .filter((x) => x.q > 0);
  const estimate = picked.reduce((a, { l, q }) => {
    const left = l.qty - l.returnedQty;
    if (q > left) return a;
    const before = doc.returns.flatMap((r) => r.lines).filter((r) => r.saleLineId === l.id);
    const sum = (k: "taxablePaise" | "cgstPaise" | "sgstPaise" | "igstPaise" | "totalPaise") => before.reduce((s, r) => s + r[k], 0);
    const amt = returnAmounts(
      { qty: l.qty, taxable: l.taxablePaise, cgst: l.cgstPaise, sgst: l.sgstPaise, igst: l.igstPaise, total: l.totalPaise },
      { qty: l.returnedQty, taxable: sum("taxablePaise"), cgst: sum("cgstPaise"), sgst: sum("sgstPaise"), igst: sum("igstPaise"), total: sum("totalPaise") }, q,
    );
    return a + amt.total;
  }, 0);
  const valid = picked.length > 0 && picked.every(({ l, q }) => q <= l.qty - l.returnedQty && (l.uom !== "PCS" || Number.isInteger(q)))
    && reason.trim().length >= 3 && (method === "CASH" ? !!shiftId : reference.trim().length >= 4) && (canRefund || (approver.userId && approver.pin.length >= 4));

  const submit = () => ret.mutate({
    saleId: doc.id, reason, refundMethod: method, refundReference: method === "CASH" ? undefined : reference, shiftId,
    lines: picked.map(({ l, q }) => ({ saleLineId: l.id, qty: q, restock: restock[l.id] ?? true })),
    ...(canRefund ? {} : { approver }),
  }, { onSuccess: onDone });

  return (
    <Dialog open onClose={onClose} wide title={`Return against ${doc.invoiceNo}`} footer={<>
      <button className="btn-ghost" onClick={onClose}>Cancel</button>
      <button className="btn-primary" disabled={!valid || ret.isPending} onClick={submit}><Undo2 size={16} /> Issue credit note</button>
    </>}>
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-ink-500"><tr><th className="py-1">Item</th><th className="text-right">Bought</th><th className="text-right">Returned</th><th className="w-24 pl-2">Return</th><th className="pl-2">Goes</th></tr></thead>
        <tbody className="divide-y divide-ink-200">
          {doc.lines.map((l, i) => {
            const left = Math.round((l.qty - l.returnedQty) * 1000) / 1000;
            return (
              <tr key={l.id}>
                <td className="py-1.5">{l.name}<div className="text-xs text-ink-500">{formatINR(l.totalPaise)} · GST {l.gstPct}%</div></td>
                <td className="text-right tabular">{l.qty}</td>
                <td className="text-right tabular">{l.returnedQty || ""}</td>
                <td className="pl-2">{left > 0
                  ? <input className="input h-9" inputMode="decimal" aria-label={`Return ${l.name}`} placeholder={`max ${left}`} value={qty[l.id] ?? ""} onChange={(e) => setQty({ ...qty, [l.id]: e.target.value })} />
                  : <span className="text-xs text-ink-500">All returned</span>}
                  {fieldErr(ret.error, `lines.${picked.findIndex((p) => p.i === i)}.qty`) && <p className="text-xs text-expired">{fieldErr(ret.error, `lines.${picked.findIndex((p) => p.i === i)}.qty`)}</p>}
                </td>
                <td className="pl-2">
                  {left > 0 && (
                    <select className="input h-9 w-auto" aria-label="Where it goes" value={(restock[l.id] ?? true) ? "shelf" : "waste"} onChange={(e) => setRestock({ ...restock, [l.id]: e.target.value === "shelf" })}>
                      <option value="shelf">Back on shelf</option>
                      <option value="waste">Damaged: write off</option>
                    </select>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <Field label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Pack damaged" error={fieldErr(ret.error, "reason")} className="sm:col-span-2" />
        <SelectField label="Refund by" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
          {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{PAYMENT_LABEL[m]}</option>)}
        </SelectField>
        {method === "CASH"
          ? <p className="self-end text-sm text-ink-500">{shiftId ? "Paid out of this till's drawer." : "Cash refunds are made at a till with a shift open."}</p>
          : <Field label={method === "UPI" ? "UPI refund reference" : "Card refund reference"} value={reference} onChange={(e) => setReference(e.target.value.trim())} error={fieldErr(ret.error, "refundReference")} />}
        {!canRefund && (
          <>
            <SelectField label="Manager approving" value={approver.userId} onChange={(e) => setApprover({ ...approver, userId: e.target.value })}>
              <option value="">Choose…</option>
              {approvers?.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </SelectField>
            <Field label="Manager's PIN" type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={approver.pin} onChange={(e) => setApprover({ ...approver, pin: e.target.value.replace(/\D/g, "") })} />
          </>
        )}
      </div>
      {picked.length > 0 && <p className="mt-3 text-right text-sm">Refund about <b className="tabular">{formatINR(Math.round(estimate / 100) * 100)}</b></p>}
      <ErrorNote error={ret.error} className="mt-3" />
    </Dialog>
  );
}
