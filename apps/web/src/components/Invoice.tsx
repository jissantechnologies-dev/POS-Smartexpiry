import { createPortal } from "react-dom";
import { GST_STATES, PAYMENT_LABEL } from "@smartexpiry/shared";
import type { InvoiceDoc } from "@/lib/pos";

export type PaperSize = "80mm" | "A4";

const rs = (p: number) => (p / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qtyText = (q: number, uom: string) => (uom === "PCS" ? String(q) : `${q.toFixed(3).replace(/0+$/, "").replace(/\.$/, "")} ${uom.toLowerCase()}`);
const stateName = (c: string) => `${GST_STATES.find(([k]) => k === c)?.[1] ?? ""} (${c})`;
const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });

/** Tax summary by rate, which GST invoices show beneath the items. */
function byRate(lines: { gstPct: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number }[]) {
  const m = new Map<number, { taxable: number; cgst: number; sgst: number; igst: number }>();
  for (const l of lines) {
    const r = m.get(l.gstPct) ?? { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    r.taxable += l.taxablePaise; r.cgst += l.cgstPaise; r.sgst += l.sgstPaise; r.igst += l.igstPaise;
    m.set(l.gstPct, r);
  }
  return [...m.entries()].sort((a, b) => a[0] - b[0]);
}

/**
 * A GST tax invoice (rule 46) or credit note (rule 53): supplier name, address and GSTIN, serial
 * number and date, recipient details for B2B, place of supply, HSN, quantity, taxable value,
 * rate and amount of each tax. 80 mm for thermal printers, A4 for B2B.
 */
export function InvoicePaper({ doc, size, creditNote }: { doc: InvoiceDoc; size: PaperSize; creditNote?: InvoiceDoc["returns"][number] }) {
  const narrow = size === "80mm";
  const interState = doc.supplyState !== doc.seller.stateCode;
  const lines = creditNote
    ? creditNote.lines.map((r) => { const l = doc.lines.find((x) => x.id === r.saleLineId)!; return { ...l, qty: r.qty, taxablePaise: r.taxablePaise, cgstPaise: r.cgstPaise, sgstPaise: r.sgstPaise, igstPaise: r.igstPaise, totalPaise: r.totalPaise, discountPaise: 0 }; })
    : doc.lines;
  const t = creditNote
    ? { taxablePaise: creditNote.taxablePaise, cgstPaise: creditNote.cgstPaise, sgstPaise: creditNote.sgstPaise, igstPaise: creditNote.igstPaise, roundOffPaise: creditNote.roundOffPaise, totalPaise: creditNote.totalPaise, discountPaise: 0, grossPaise: 0 }
    : doc.totals;
  const title = creditNote ? "CREDIT NOTE" : doc.kind === "B2B" ? "TAX INVOICE" : "TAX INVOICE (B2C)";

  return (
    <div className={`invoice-paper bg-white text-black ${narrow ? "w-[72mm] text-[11px] leading-snug font-mono" : "w-[190mm] text-[12px] leading-normal font-sans"}`}>
      <div className="text-center">
        <div className={`font-bold ${narrow ? "text-[13px]" : "text-lg"}`}>{doc.seller.legalName}</div>
        <div>{doc.seller.storeName}</div>
        <div>{[doc.seller.address, doc.seller.city, doc.seller.pincode].filter(Boolean).join(", ")}</div>
        <div>GSTIN {doc.seller.gstin ?? "—"} · State {stateName(doc.seller.stateCode)}</div>
        <div className="mt-1 font-bold tracking-wide">{title}</div>
      </div>

      <div className={`mt-2 border-y border-dashed border-black py-1 ${narrow ? "" : "grid grid-cols-2 gap-x-6"}`}>
        {creditNote ? (
          <>
            <div>Credit note <b>{creditNote.number}</b></div>
            <div>Date {when(creditNote.createdAt)}</div>
            <div>Against invoice {doc.invoiceNo} of {when(doc.billedAt)}</div>
            <div>Reason: {creditNote.reason}</div>
          </>
        ) : (
          <>
            <div>Invoice <b>{doc.invoiceNo}</b></div>
            <div>Date {when(doc.billedAt)}</div>
            <div>{doc.terminal ? `Till ${doc.terminal}${doc.cashier ? ` · ${doc.cashier}` : ""}` : "Imported from your POS"}</div>
            {doc.buyer.mobile && <div>Customer {doc.buyer.mobile}</div>}
          </>
        )}
        {doc.kind === "B2B" && (
          <div className={narrow ? "" : "col-span-2"}>Bill to <b>{doc.buyer.name}</b>, GSTIN {doc.buyer.gstin}</div>
        )}
        <div className={narrow ? "" : "col-span-2"}>Place of supply {stateName(doc.supplyState)}{interState ? " · inter-state (IGST)" : ""}</div>
      </div>

      <table className="mt-1 w-full">
        <thead>
          <tr className="text-left">
            <th className="font-semibold">{narrow ? "Item" : "#  Item · HSN · batch"}</th>
            <th className="pl-1 text-right font-semibold">Qty</th>
            {!narrow && <th className="pl-2 text-right font-semibold">Rate</th>}
            {!narrow && <th className="pl-2 text-right font-semibold">Disc</th>}
            <th className="pl-1 text-right font-semibold">GST</th>
            <th className="pl-1 text-right font-semibold">Amount</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.id} className="align-top">
              <td className="pr-1">
                {!narrow && <span>{l.lineNo}. </span>}{l.name}
                <div className="text-[0.9em] text-neutral-600">
                  HSN {l.hsnCode ?? "—"}{l.batches.length ? ` · B ${l.batches.map((b) => b.batchNo).join(",")}` : ""}
                  {l.batches[0]?.expiryDate ? ` · Exp ${l.batches[0].expiryDate}` : ""}
                  {narrow ? ` · @${rs(l.unitPaise)}` : ""}{narrow && l.discountPaise ? ` −${rs(l.discountPaise)}` : ""}
                </div>
              </td>
              <td className="pl-1 text-right tabular-nums">{qtyText(l.qty, l.uom)}</td>
              {!narrow && <td className="pl-2 text-right tabular-nums">{rs(l.unitPaise)}</td>}
              {!narrow && <td className="pl-2 text-right tabular-nums">{l.discountPaise ? rs(l.discountPaise) : ""}</td>}
              <td className="pl-1 text-right tabular-nums">{l.gstPct}%</td>
              <td className="pl-1 text-right tabular-nums">{rs(l.totalPaise)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="mt-1 border-t border-dashed border-black pt-1">
        <table className="w-full tabular-nums">
          <thead><tr className="text-left"><th className="font-semibold">GST</th><th className="text-right font-semibold">Taxable</th>{interState ? <th className="text-right font-semibold">IGST</th> : <><th className="text-right font-semibold">CGST</th><th className="text-right font-semibold">SGST</th></>}</tr></thead>
          <tbody>
            {byRate(lines).map(([rate, r]) => (
              <tr key={rate}><td>{rate}%</td><td className="text-right">{rs(r.taxable)}</td>{interState ? <td className="text-right">{rs(r.igst)}</td> : <><td className="text-right">{rs(r.cgst)}</td><td className="text-right">{rs(r.sgst)}</td></>}</tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="mt-1 grid gap-0.5 border-t border-dashed border-black pt-1 tabular-nums">
        {!creditNote && t.discountPaise > 0 && <Row k="Discount" v={`−${rs(t.discountPaise)}`} />}
        <Row k="Taxable value" v={rs(t.taxablePaise)} />
        {interState ? <Row k="IGST" v={rs(t.igstPaise)} /> : <><Row k="CGST" v={rs(t.cgstPaise)} /><Row k="SGST" v={rs(t.sgstPaise)} /></>}
        {t.roundOffPaise !== 0 && <Row k="Round off" v={rs(t.roundOffPaise)} />}
        <div className={`flex justify-between font-bold ${narrow ? "text-[13px]" : "text-base"}`}><span>{creditNote ? "REFUND" : "TOTAL"}</span><span>₹{rs(t.totalPaise)}</span></div>
        {!creditNote && doc.payments.map((p, i) => <Row key={i} k={`Paid by ${PAYMENT_LABEL[p.method]}${p.reference ? ` (${p.reference})` : ""}`} v={rs(p.tenderedPaise ?? p.amountPaise)} />)}
        {!creditNote && doc.changePaise > 0 && <Row k="Change" v={rs(doc.changePaise)} />}
        {creditNote && creditNote.refund.map((p, i) => <Row key={i} k={`Refunded by ${PAYMENT_LABEL[p.method]}`} v={rs(p.amountPaise)} />)}
      </div>
      <div className="mt-2 text-center text-[0.9em]">
        {creditNote ? "Tax on this credit note reduces the tax on the original invoice." : "Prices include GST. Thank you for shopping with us."}
        {doc.pending && <div>Billed offline · will sync</div>}
        <div className="mt-1">Computer-generated {creditNote ? "credit note" : "invoice"}; no signature required.</div>
      </div>
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return <div className="flex justify-between gap-2"><span>{k}</span><span>{v}</span></div>;
}

/**
 * Renders the paper into a print-only layer and opens the browser's print dialog. The
 * @page size follows the paper, so a thermal printer gets a narrow, continuous receipt.
 */
export function printDocument(size: PaperSize) {
  const style = document.createElement("style");
  style.textContent = `@page { size: ${size === "80mm" ? "80mm auto" : "A4"}; margin: ${size === "80mm" ? "2mm" : "12mm"}; }`;
  document.head.appendChild(style);
  const done = () => { style.remove(); window.removeEventListener("afterprint", done); };
  window.addEventListener("afterprint", done);
  window.print();
}

/** The print layer: hidden on screen, the only thing visible when printing. */
export function PrintLayer({ doc, size, creditNote }: { doc: InvoiceDoc | null; size: PaperSize; creditNote?: InvoiceDoc["returns"][number] }) {
  if (!doc) return null;
  return createPortal(<div id="print-layer"><InvoicePaper doc={doc} size={size} creditNote={creditNote} /></div>, document.body);
}
