import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import {
  AlertTriangle, ArrowLeft, Banknote, CircleCheck, CreditCard, Minus, PauseCircle, Plus, ScanBarcode,
  Smartphone, Trash2, UserRound, Wifi, WifiOff, X, QrCode,
} from "lucide-react";
import { computeBillTotals, computeGstLine, formatINR, planReminders, sortFefo, parseLocalDate, type GstLineResult } from "@smartexpiry/shared";
import { ExpiryPill, Logo, fmtDate } from "@/components/ui";
import { useProducts } from "@/lib/queries";
import { useAuth } from "@/auth/AuthContext";
import type { Product } from "@/mocks/data";

const STORE_STATE = "29"; // Karnataka
const KNOWN_CUSTOMERS: Record<string, { name: string; consent: boolean }> = {
  "9845012345": { name: "Priya Menon", consent: true },
  "9886011223": { name: "Suresh Babu", consent: false },
};

interface CartLine {
  key: string;
  product: Product;
  batchId: string;
  qty: number;
}

type PayMode = "CASH" | "UPI" | "CARD";

export default function Pos() {
  const { user } = useAuth();
  const { data: products = [] } = useProducts();
  const [query, setQuery] = useState("");
  const [cart, setCart] = useState<CartLine[]>([]);
  const [mobile, setMobile] = useState("");
  const [online, setOnline] = useState(true);
  const [queued, setQueued] = useState(0);
  const [pay, setPay] = useState<PayMode | null>(null);
  const [receipt, setReceipt] = useState<null | { invoiceNo: string; lines: CartLine[]; totals: ReturnType<typeof computeBillTotals>; mode: PayMode; tendered: number; customer?: string; reminders: number; offline: boolean }>(null);
  const [invoiceSeq, setInvoiceSeq] = useState(483);
  const [flash, setFlash] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [now, setNow] = useState(new Date());

  useEffect(() => { const t = setInterval(() => setNow(new Date()), 30_000); return () => clearInterval(t); }, []);

  const customer = KNOWN_CUSTOMERS[mobile.replace(/\D/g, "").slice(-10)];

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return products.filter((p) => p.gtin === q || p.name.toLowerCase().includes(q) || p.brand.toLowerCase().includes(q)).slice(0, 6);
  }, [query, products]);

  const lineTax = (l: CartLine): GstLineResult =>
    computeGstLine({ unitPrice: l.product.price, qty: l.qty, gstPct: l.product.gstPct, taxInclusive: true, sellerState: STORE_STATE, supplyState: STORE_STATE });
  const totals = computeBillTotals(cart.map(lineTax));

  function add(p: Product) {
    const fefo = sortFefo(p.batches);
    if (!fefo.length) {
      setFlash(`${p.name}: no sellable batch. All stock is expired or sold out.`);
      return;
    }
    const batch = fefo[0]!;
    setCart((c) => {
      const existing = c.find((l) => l.product.id === p.id && l.batchId === batch.id);
      if (existing) return c.map((l) => (l === existing ? { ...l, qty: l.qty + 1 } : l));
      return [...c, { key: crypto.randomUUID(), product: p, batchId: batch.id, qty: p.uom === "KG" ? 0.5 : 1 }];
    });
    setQuery("");
    setFlash(null);
    searchRef.current?.focus();
  }

  function onSearchKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" && matches[0]) {
      e.preventDefault();
      add(matches[0]);
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F2") { e.preventDefault(); searchRef.current?.focus(); }
      if (e.key === "F8" && cart.length && !pay && !receipt) { e.preventDefault(); setPay("CASH"); }
      if (e.key === "Escape") { setPay(null); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cart.length, pay, receipt]);

  function complete(mode: PayMode, tendered: number) {
    const invoiceNo = `KRM-T2-${String(invoiceSeq).padStart(6, "0")}`;
    let reminders = 0;
    if (customer?.consent) {
      const purchased = new Date();
      for (const l of cart) {
        const b = l.product.batches.find((x) => x.id === l.batchId);
        if (b?.expiryDate) {
          const exp = parseLocalDate(b.expiryDate);
          exp.setHours(23, 59, 0, 0);
          reminders += planReminders(l.key, purchased, exp).length;
        }
      }
    }
    setReceipt({ invoiceNo, lines: cart, totals, mode, tendered, customer: customer?.consent ? customer.name : undefined, reminders, offline: !online });
    if (!online) setQueued((q) => q + 1);
    setInvoiceSeq((s) => s + 1);
    setPay(null);
  }

  function newBill() {
    setReceipt(null);
    setCart([]);
    setMobile("");
    setTimeout(() => searchRef.current?.focus(), 0);
  }

  const quickPicks = products.filter((p) => ["p1", "p7", "p14", "p16", "p17", "p5", "p3", "p6"].includes(p.id));

  return (
    <div className="h-screen flex flex-col bg-ink-100">
      {/* top bar */}
      <header className="flex items-center gap-3 sm:gap-5 bg-brand-900 text-white px-3 sm:px-5 h-14 shrink-0">
        <Link to={user?.role === "CASHIER" ? "/login" : "/retail"} className="text-brand-200 hover:text-white" aria-label="Leave POS"><ArrowLeft size={20} /></Link>
        <Logo light className="hidden sm:inline-flex" />
        <div className="text-sm leading-tight">
          <div className="font-semibold">Koramangala · Terminal 2</div>
          <div className="text-brand-200 text-xs">{user?.name} · shift since 08:00</div>
        </div>
        <div className="flex-1" />
        <button
          onClick={() => { setOnline((o) => !o); if (!online) setQueued(0); }}
          className={`flex items-center gap-2 rounded-full px-3 py-1 text-xs font-semibold ${online ? "bg-brand-700 text-brand-50" : "bg-[#f0a54a] text-[#3a2a14]"}`}
          title="Simulate a network drop"
        >
          {online ? <Wifi size={14} /> : <WifiOff size={14} />}
          {online ? "Online · synced" : `Offline · ${queued} bill${queued === 1 ? "" : "s"} queued`}
        </button>
        <div className="hidden md:block text-sm tabular text-brand-100">{now.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}</div>
      </header>

      <div className="flex-1 min-h-0 grid lg:grid-cols-[minmax(0,1fr)_380px]">
        {/* left: scan + cart */}
        <section className="flex flex-col min-h-0 p-3 sm:p-4 gap-3">
          <div className="relative">
            <ScanBarcode className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-400" size={22} />
            <input
              ref={searchRef}
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onSearchKey}
              className="w-full h-14 rounded-xl border-2 border-brand-500 bg-white pl-12 pr-24 text-lg outline-none focus:ring-4 focus:ring-brand-100"
              placeholder="Scan barcode or type product name"
              aria-label="Scan or search products"
            />
            <kbd className="absolute right-3 top-1/2 -translate-y-1/2 rounded border border-ink-200 bg-ink-50 px-1.5 text-xs text-ink-500">F2</kbd>
            {matches.length > 0 && (
              <ul className="absolute z-20 mt-1 w-full card shadow-xl overflow-hidden">
                {matches.map((p, i) => {
                  const fefo = sortFefo(p.batches)[0];
                  return (
                    <li key={p.id}>
                      <button onClick={() => add(p)} className={`w-full flex items-center justify-between gap-3 px-4 py-2.5 text-left hover:bg-brand-50 ${i === 0 ? "bg-brand-50/60" : ""}`}>
                        <span className="min-w-0">
                          <span className="block font-medium truncate">{p.name}</span>
                          <span className="text-xs text-ink-500 font-mono">{p.gtin} · GST {p.gstPct}%</span>
                        </span>
                        <span className="flex items-center gap-3 shrink-0">
                          {fefo ? <ExpiryPill date={fefo.expiryDate} /> : <span className="text-xs text-expired font-semibold">No stock</span>}
                          <span className="font-semibold tabular">{formatINR(p.price)}{p.uom === "KG" && <span className="text-xs text-ink-500">/kg</span>}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {flash && (
            <div className="flex items-center gap-2 rounded-lg bg-expired-bg text-expired px-3 py-2 text-sm font-medium">
              <AlertTriangle size={16} /> {flash}
              <button className="ml-auto" onClick={() => setFlash(null)} aria-label="Dismiss"><X size={16} /></button>
            </div>
          )}

          <div className="flex-1 min-h-0 card overflow-auto">
            {cart.length === 0 ? (
              <div className="h-full grid place-items-center p-6 text-center">
                <div>
                  <ScanBarcode size={40} className="mx-auto text-ink-300" />
                  <p className="mt-3 font-semibold">Scan the first item to start a bill</p>
                  <p className="text-sm text-ink-500">Or tap a quick pick below. The earliest-expiring batch is picked automatically.</p>
                </div>
              </div>
            ) : (
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-ink-50 text-xs text-ink-500 text-left">
                  <tr>
                    <th className="px-3 py-2 font-semibold w-8">#</th>
                    <th className="px-3 py-2 font-semibold">Item · batch (FEFO)</th>
                    <th className="px-3 py-2 font-semibold text-center">Qty</th>
                    <th className="px-3 py-2 font-semibold text-right hidden sm:table-cell">Rate</th>
                    <th className="px-3 py-2 font-semibold text-right">Amount</th>
                    <th className="w-10" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-200">
                  {cart.map((l, i) => {
                    const sellable = sortFefo(l.product.batches);
                    const batch = l.product.batches.find((b) => b.id === l.batchId);
                    const notFefo = sellable[0] && sellable[0].id !== l.batchId;
                    const step = l.product.uom === "KG" ? 0.25 : 1;
                    return (
                      <tr key={l.key} className="align-top">
                        <td className="px-3 py-2.5 text-ink-500 tabular">{i + 1}</td>
                        <td className="px-3 py-2.5 min-w-0">
                          <div className="font-medium">{l.product.name}</div>
                          <div className="mt-1 flex flex-wrap items-center gap-2">
                            <select
                              className="rounded-md border border-ink-200 bg-white px-1.5 py-0.5 text-xs font-mono"
                              value={l.batchId}
                              onChange={(e) => setCart((c) => c.map((x) => (x.key === l.key ? { ...x, batchId: e.target.value } : x)))}
                              aria-label={`Batch for ${l.product.name}`}
                            >
                              {sellable.map((b) => <option key={b.id} value={b.id}>{b.batchNo} · exp {b.expiryDate ? fmtDate(b.expiryDate) : "n/a"} · {b.availableQty} left</option>)}
                            </select>
                            {batch && <ExpiryPill date={batch.expiryDate} />}
                            <span className="text-xs text-ink-500">GST {l.product.gstPct}%</span>
                          </div>
                          {notFefo && <div className="mt-1 text-xs text-soon font-medium flex items-center gap-1"><AlertTriangle size={12} /> Older batch {sellable[0]!.batchNo} should go first. Override will be logged.</div>}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex items-center justify-center gap-1">
                            <button className="h-7 w-7 grid place-items-center rounded-md border border-ink-200 hover:bg-ink-50" aria-label="Decrease" onClick={() => setCart((c) => c.map((x) => (x.key === l.key ? { ...x, qty: Math.max(step, +(x.qty - step).toFixed(3)) } : x)))}><Minus size={14} /></button>
                            <span className="w-14 text-center font-semibold tabular">{l.product.uom === "KG" ? `${l.qty.toFixed(2)} kg` : l.qty}</span>
                            <button className="h-7 w-7 grid place-items-center rounded-md border border-ink-200 hover:bg-ink-50" aria-label="Increase" onClick={() => setCart((c) => c.map((x) => (x.key === l.key ? { ...x, qty: +(x.qty + step).toFixed(3) } : x)))}><Plus size={14} /></button>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular hidden sm:table-cell">{formatINR(l.product.price)}</td>
                        <td className="px-3 py-2.5 text-right font-semibold tabular whitespace-nowrap">{formatINR(lineTax(l).total)}</td>
                        <td className="px-2 py-2.5">
                          <button className="h-7 w-7 grid place-items-center rounded-md text-ink-400 hover:text-expired hover:bg-expired-bg" aria-label={`Remove ${l.product.name}`} onClick={() => setCart((c) => c.filter((x) => x.key !== l.key))}><Trash2 size={15} /></button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {quickPicks.map((p) => (
              <button key={p.id} onClick={() => add(p)} className="card px-3 py-2 text-left hover:border-brand-400 hover:bg-brand-50">
                <span className="block text-sm font-medium truncate">{p.name.replace(/ \(loose\)/, "")}</span>
                <span className="text-xs text-ink-500 tabular">{formatINR(p.price)}{p.uom === "KG" ? "/kg" : ""}</span>
              </button>
            ))}
          </div>
        </section>

        {/* right: customer + totals */}
        <aside className="flex flex-col gap-3 p-3 sm:p-4 lg:pl-0 min-h-0">
          <div className="card p-4">
            <label className="label flex items-center gap-1.5" htmlFor="mobile"><UserRound size={15} /> Customer mobile</label>
            <input id="mobile" className="input" inputMode="tel" placeholder="Try 98450 12345" value={mobile} onChange={(e) => setMobile(e.target.value)} />
            {customer && (
              <div className={`mt-2 rounded-lg px-3 py-2 text-sm ${customer.consent ? "bg-brand-50 text-brand-800" : "bg-ink-100 text-ink-700"}`}>
                <div className="font-semibold">{customer.name}</div>
                <div className="text-xs flex items-center gap-1">
                  <Smartphone size={12} />
                  {customer.consent ? "On SmartExpiry. Items and reminders go to their app." : "Hasn't agreed to link purchases. Bill won't be shared."}
                </div>
              </div>
            )}
          </div>

          <div className="card p-4 flex-1 flex flex-col">
            <dl className="grid gap-1.5 text-sm tabular">
              <Row k={`Items (${cart.length})`} v={formatINR(totals.total)} />
              <Row k="Taxable value" v={formatINR(totals.taxable)} muted />
              <Row k="CGST" v={formatINR(totals.cgst)} muted />
              <Row k="SGST" v={formatINR(totals.sgst)} muted />
              <Row k="Round off" v={`${totals.roundOff >= 0 ? "+" : "−"}${formatINR(Math.abs(totals.roundOff))}`} muted />
            </dl>
            <div className="mt-3 border-t border-ink-200 pt-3 flex items-baseline justify-between">
              <span className="font-semibold">Payable</span>
              <span className="font-display text-4xl font-bold tabular">{formatINR(totals.payable)}</span>
            </div>
            <div className="flex-1" />
            <div className="mt-4 grid grid-cols-3 gap-2">
              <PayButton icon={Banknote} label="Cash" hint="F8" disabled={!cart.length} onClick={() => setPay("CASH")} />
              <PayButton icon={QrCode} label="UPI" disabled={!cart.length} onClick={() => setPay("UPI")} />
              <PayButton icon={CreditCard} label="Card" disabled={!cart.length} onClick={() => setPay("CARD")} />
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <button className="btn-outline" disabled={!cart.length}><PauseCircle size={16} /> Hold</button>
              <button className="btn-outline text-expired" disabled={!cart.length} onClick={newBill}><X size={16} /> Void</button>
            </div>
          </div>
        </aside>
      </div>

      {pay && <PaymentDialog mode={pay} amount={totals.payable} onClose={() => setPay(null)} onDone={complete} onMode={setPay} />}
      {receipt && <ReceiptDialog r={receipt} onNew={newBill} />}
    </div>
  );
}

function Row({ k, v, muted }: { k: string; v: string; muted?: boolean }) {
  return <div className={`flex justify-between ${muted ? "text-ink-500" : ""}`}><dt>{k}</dt><dd>{v}</dd></div>;
}

function PayButton({ icon: Icon, label, hint, ...rest }: { icon: typeof Banknote; label: string; hint?: string } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button className="flex flex-col items-center justify-center gap-1 h-20 rounded-xl bg-brand-600 text-white font-semibold hover:bg-brand-700 disabled:opacity-40 disabled:pointer-events-none" {...rest}>
      <Icon size={22} />
      <span className="text-sm">{label} {hint && <span className="text-[10px] text-brand-200">{hint}</span>}</span>
    </button>
  );
}

function PaymentDialog({ mode, amount, onClose, onDone, onMode }: { mode: PayMode; amount: number; onClose: () => void; onDone: (m: PayMode, tendered: number) => void; onMode: (m: PayMode) => void }) {
  const [tendered, setTendered] = useState(String(Math.ceil(amount / 10000) * 100));
  const [ref, setRef] = useState("");
  const t = Math.round(parseFloat(tendered || "0") * 100);
  const ok = mode === "CASH" ? t >= amount : mode === "UPI" ? ref.length >= 6 : /^\d{4}$/.test(ref);

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-ink-900/50 p-4" role="dialog" aria-modal="true" aria-labelledby="pay-title">
      <form className="card w-full max-w-md p-6 shadow-2xl" onSubmit={(e) => { e.preventDefault(); if (ok) onDone(mode, mode === "CASH" ? t : amount); }}>
        <div className="flex items-center justify-between">
          <h2 id="pay-title" className="text-xl font-bold">Collect {formatINR(amount)}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="btn-ghost px-2"><X size={18} /></button>
        </div>
        <div className="mt-4 grid grid-cols-3 gap-1 rounded-lg bg-ink-100 p-1 text-sm font-semibold">
          {(["CASH", "UPI", "CARD"] as PayMode[]).map((m) => (
            <button type="button" key={m} onClick={() => { onMode(m); setRef(""); }} className={`rounded-md py-1.5 ${m === mode ? "bg-white shadow text-ink-900" : "text-ink-500"}`}>{m === "CASH" ? "Cash" : m === "UPI" ? "UPI" : "Card"}</button>
          ))}
        </div>
        <div className="mt-5 grid gap-3">
          {mode === "CASH" && (
            <>
              <label className="label" htmlFor="tendered">Cash received (₹)</label>
              <input id="tendered" autoFocus className="input h-12 text-2xl font-semibold tabular" inputMode="decimal" value={tendered} onChange={(e) => setTendered(e.target.value)} />
              <div className="flex gap-2">
                {[amount / 100, Math.ceil(amount / 10000) * 100, Math.ceil(amount / 50000) * 500, 2000].filter((v, i, a) => a.indexOf(v) === i && v >= amount / 100).slice(0, 4).map((v) => (
                  <button type="button" key={v} className="btn-outline h-9 flex-1 tabular" onClick={() => setTendered(String(v))}>₹{v.toLocaleString("en-IN")}</button>
                ))}
              </div>
              <div className="flex justify-between rounded-lg bg-brand-50 px-4 py-3 text-brand-800">
                <span className="font-semibold">Change to return</span>
                <span className="font-display text-xl font-bold tabular">{t >= amount ? formatINR(t - amount) : "–"}</span>
              </div>
            </>
          )}
          {mode === "UPI" && (
            <>
              <div className="flex items-center gap-4 rounded-lg bg-ink-50 p-4">
                <QrCode size={64} className="text-ink-700 shrink-0" />
                <p className="text-sm text-ink-700">Customer scans the store QR on the counter display. Enter the UPI reference (UTR) shown on their phone to record the payment.</p>
              </div>
              <label className="label" htmlFor="upiref">UPI reference / UTR</label>
              <input id="upiref" autoFocus className="input font-mono" value={ref} onChange={(e) => setRef(e.target.value.replace(/\s/g, ""))} placeholder="433512908877" />
            </>
          )}
          {mode === "CARD" && (
            <>
              <p className="text-sm text-ink-700">Charge {formatINR(amount)} on the card machine, then record it here.</p>
              <label className="label" htmlFor="last4">Card last 4 digits</label>
              <input id="last4" autoFocus className="input font-mono tabular" inputMode="numeric" maxLength={4} value={ref} onChange={(e) => setRef(e.target.value.replace(/\D/g, ""))} placeholder="4821" />
            </>
          )}
        </div>
        <button className="btn-primary w-full h-12 mt-6 text-base" disabled={!ok} type="submit"><CircleCheck size={18} /> Complete bill</button>
      </form>
    </div>
  );
}

function ReceiptDialog({ r, onNew }: { r: { invoiceNo: string; lines: CartLine[]; totals: ReturnType<typeof computeBillTotals>; mode: PayMode; tendered: number; customer?: string; reminders: number; offline: boolean }; onNew: () => void }) {
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-ink-900/50 p-4 overflow-auto" role="dialog" aria-modal="true" aria-labelledby="rc-title">
      <div className="w-full max-w-3xl grid md:grid-cols-[minmax(0,1fr)_300px] gap-4">
        <div className="bg-white rounded-xl shadow-2xl p-6 font-mono text-[12.5px] leading-relaxed text-ink-900">
          <div className="text-center">
            <div className="font-sans font-bold text-base">FreshMart Stores Pvt Ltd</div>
            <div>80 Feet Road, Koramangala 4th Block, Bengaluru 560034</div>
            <div>GSTIN 29AAGCF4512K1ZH · State 29 Karnataka</div>
            <div className="mt-1 font-sans font-semibold">TAX INVOICE</div>
          </div>
          <div className="mt-3 flex justify-between border-y border-dashed border-ink-300 py-1.5">
            <span>{r.invoiceNo}</span><span>{new Date().toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" })}</span>
          </div>
          <table className="w-full mt-2">
            <thead><tr className="text-left"><th className="font-semibold">Item</th><th className="text-right font-semibold pl-2">Qty</th><th className="text-right font-semibold pl-3">GST</th><th className="text-right font-semibold pl-3">Amt</th></tr></thead>
            <tbody>
              {r.lines.map((l) => {
                const b = l.product.batches.find((x) => x.id === l.batchId);
                return (
                  <tr key={l.key} className="align-top">
                    <td className="pr-2">{l.product.name}<div className="text-ink-500">HSN {l.product.hsn} · B {b?.batchNo} · Exp {b?.expiryDate ? fmtDate(b.expiryDate) : "-"}</div></td>
                    <td className="text-right tabular pl-2">{l.product.uom === "KG" ? l.qty.toFixed(2) : l.qty}</td>
                    <td className="text-right tabular pl-3">{l.product.gstPct}%</td>
                    <td className="text-right tabular pl-3">{(Math.round(l.product.price * l.qty) / 100).toFixed(2)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="mt-2 border-t border-dashed border-ink-300 pt-1.5 grid gap-0.5 tabular">
            <div className="flex justify-between"><span>Taxable</span><span>{(r.totals.taxable / 100).toFixed(2)}</span></div>
            <div className="flex justify-between"><span>CGST</span><span>{(r.totals.cgst / 100).toFixed(2)}</span></div>
            <div className="flex justify-between"><span>SGST</span><span>{(r.totals.sgst / 100).toFixed(2)}</span></div>
            <div className="flex justify-between"><span>Round off</span><span>{(r.totals.roundOff / 100).toFixed(2)}</span></div>
            <div className="flex justify-between font-bold text-sm"><span>TOTAL</span><span>₹{(r.totals.payable / 100).toFixed(2)}</span></div>
            <div className="flex justify-between"><span>Paid by {r.mode}</span><span>{(r.tendered / 100).toFixed(2)}</span></div>
            {r.mode === "CASH" && <div className="flex justify-between"><span>Change</span><span>{((r.tendered - r.totals.payable) / 100).toFixed(2)}</span></div>}
          </div>
          <div className="mt-3 text-center text-ink-500">Thank you. Track expiry dates in the SmartExpiry app.</div>
        </div>
        <div className="card p-5 h-fit shadow-2xl">
          <CircleCheck size={32} className="text-brand-600" />
          <h2 id="rc-title" className="mt-2 text-xl font-bold">Bill saved</h2>
          <p className="text-sm text-ink-500">{r.invoiceNo}{r.offline ? " · saved offline, will sync when the network returns" : " · synced"}</p>
          {r.customer ? (
            <div className="mt-4 rounded-lg bg-brand-50 p-3 text-sm text-brand-800">
              <div className="font-semibold flex items-center gap-1.5"><Smartphone size={15} /> Sent to {r.customer}'s app</div>
              <div className="mt-0.5">{r.lines.length} items added with verified batch expiry · {r.reminders} reminders scheduled</div>
            </div>
          ) : (
            <div className="mt-4 rounded-lg bg-ink-100 p-3 text-sm text-ink-700">No linked customer. Ask for a mobile number next time to send reminders.</div>
          )}
          <div className="mt-5 grid gap-2">
            <button className="btn-primary h-11" onClick={onNew} autoFocus>New bill</button>
            <button className="btn-outline">Print (80 mm)</button>
            <button className="btn-outline">Send e-bill by SMS</button>
          </div>
        </div>
      </div>
    </div>
  );
}
