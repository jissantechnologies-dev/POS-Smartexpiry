import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle, ArrowLeft, Banknote, Building2, CircleCheck, CloudOff, CreditCard, History, KeyRound, Lock, LogOut, Menu, Minus,
  PauseCircle, Percent, Plus, Printer, QrCode, RefreshCw, ScanBarcode, Send, Smartphone, Trash2, Undo2, UserRound, Wifi, WifiOff, X,
} from "lucide-react";
import {
  PAYMENT_LABEL, checkPayments, formatINR, isValidGstin, normalizeIndianMobile, pinProblem, type PaymentInput, type PaymentMethod,
} from "@smartexpiry/shared";
import { ExpiryPill, Logo } from "@/components/ui";
import { Dialog, ErrorNote, Field, SelectField, fieldErr, fmtDateTime } from "@/components/forms";
import { InvoicePaper, PrintLayer, printDocument, type PaperSize } from "@/components/Invoice";
import { ReturnDialog } from "@/components/ReturnDialog";
import { TillConsent } from "@/components/TillConsent";
import { useAuth } from "@/auth/AuthContext";
import { ApiError, get, post } from "@/lib/api";
import { useStores } from "@/lib/queries";
import {
  consumeInvoiceNo, isExpired, isNetworkError, loadTill, lookupCustomer, nextInvoiceNo, numbersLeft, pinSignIn, priceCart, readPairing, resolveScan,
  savePairing, sellable, stockOf, syncQueue, takeLocally, till, tillStaff, useCloseShift, useCreateTerminal, useEbill, usePairTerminal, useSetPin, useShift,
  useTerminals, type CartLine, type FailedSale, type HeldBill, type InvoiceDoc, type SaleBody, type SaleResult, type SnapItem, type Snapshot,
  type TillPairing, type TillSession,
} from "@/lib/pos";

function Splash() {
  return <div className="grid min-h-screen place-items-center" aria-busy="true"><Logo className="animate-pulse" /></div>;
}

/**
 * The till (FR-POS-01..08, UC-03/UC-04). A browser becomes a till when a manager pairs it with a
 * terminal; after that, cashiers sign in with a PIN. Billing works from a local copy of the
 * store's catalogue and keeps going without the network, using invoice numbers reserved for
 * this till.
 */
export default function Pos() {
  const { status, me, can, acceptSession } = useAuth();
  const [pairing, setPairing] = useState<TillPairing | null>(readPairing);
  const pair = (p: TillPairing | null) => { savePairing(p); setPairing(p); };

  if (status === "loading") return <Splash />;
  if (status !== "signed-in" || !me) {
    return pairing ? <LockScreen pairing={pairing} onUnpair={() => pair(null)} onSignedIn={acceptSession} /> : <Navigate to="/login" replace />;
  }
  if (me.kind !== "staff" || me.home === "/pending" || !can("pos.bill")) return <Navigate to={me.home} replace />;
  if (!pairing) return <TillSetup onPaired={pair} />;
  return <Till key={`${pairing.terminalId}:${me.user.id}`} pairing={pairing} onUnpair={() => pair(null)} />;
}

/* ================================================================ setup and lock */

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-brand-900 p-4 sm:p-8">
      <div className="mx-auto max-w-2xl"><Logo light /><div className="mt-6 rounded-2xl bg-white p-6 shadow-2xl">{children}</div></div>
    </div>
  );
}

function TillSetup({ onPaired }: { onPaired: (p: TillPairing) => void }) {
  const { can, signOut, user } = useAuth();
  const stores = useStores();
  const [storeId, setStoreId] = useState("");
  const store = storeId || stores.data?.[0]?.id || "";
  const terminals = useTerminals(store || undefined);
  const create = useCreateTerminal();
  const pair = usePairTerminal();
  const [name, setName] = useState("");
  const done = (r: { terminal: { id: string; code: string; name: string; store: { id: string; code: string } }; deviceToken: string }) =>
    onPaired({ terminalId: r.terminal.id, deviceToken: r.deviceToken, storeId: r.terminal.store.id, storeCode: r.terminal.store.code, code: r.terminal.code, name: r.terminal.name });

  if (!can("terminals.manage")) {
    return (
      <Shell>
        <h1 className="text-xl font-bold">This browser isn't a till yet</h1>
        <p className="mt-2 text-ink-700">Ask your store manager to sign in here once and set it up as a billing counter. After that you sign in with your PIN.</p>
        <div className="mt-6 flex gap-2"><button className="btn-outline" onClick={() => void signOut()}><LogOut size={16} /> Sign out</button></div>
      </Shell>
    );
  }
  return (
    <Shell>
      <h1 className="text-xl font-bold">Set up this browser as a till</h1>
      <p className="mt-1 text-sm text-ink-500">Signed in as {user?.name}. Each till gets its own invoice series, so bills made offline never share a number.</p>
      <SelectField label="Store" className="mt-5" value={store} onChange={(e) => setStoreId(e.target.value)}>
        {stores.data?.filter((s) => s.isActive).map((s) => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}
      </SelectField>
      <ErrorNote error={terminals.error ?? create.error ?? pair.error} className="mt-3" />
      {!!terminals.data?.length && (
        <ul className="mt-4 divide-y divide-ink-200 rounded-lg border border-ink-200">
          {terminals.data.filter((t) => t.isActive).map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-3 px-4 py-3">
              <span><b className="font-mono">{t.code}</b> · {t.name}<span className="block text-xs text-ink-500">{t.paired ? `In use on another browser${t.lastSeenAt ? `, last seen ${fmtDateTime(t.lastSeenAt)}` : ""}` : "Not paired"}</span></span>
              <button className="btn-outline h-9" disabled={pair.isPending} onClick={() => pair.mutate(t.id, { onSuccess: done })}>{t.paired ? "Move here" : "Use this browser"}</button>
            </li>
          ))}
        </ul>
      )}
      <form className="mt-4 flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); create.mutate({ storeId: store, name }, { onSuccess: done }); }}>
        <Field label="Or add a new counter" className="flex-1" placeholder="Counter 3" value={name} onChange={(e) => setName(e.target.value)} error={fieldErr(create.error, "name")} />
        <button className="btn-primary" disabled={!store || name.trim().length < 2 || create.isPending}>Add and use</button>
      </form>
      <div className="mt-6 flex justify-between text-sm">
        <Link to="/retail" className="btn-ghost"><ArrowLeft size={16} /> Back to the portal</Link>
      </div>
    </Shell>
  );
}

function LockScreen({ pairing, onUnpair, onSignedIn }: { pairing: TillPairing; onUnpair: () => void; onSignedIn: (s: never) => unknown }) {
  const staff = useQuery({ queryKey: ["till-staff", pairing.terminalId], queryFn: () => tillStaff(pairing), retry: false });
  const [who, setWho] = useState<{ id: string; name: string } | null>(null);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (value = pin) => {
    if (!who || value.length < 4) return;
    setBusy(true); setError(null);
    try { onSignedIn((await pinSignIn(pairing, who.id, value)) as never); }
    catch (e) { setError(e); setPin(""); }
    finally { setBusy(false); }
  };
  const notPaired = staff.error instanceof ApiError && staff.error.code === "TERMINAL_NOT_PAIRED";
  const press = (d: string) => { const v = (pin + d).slice(0, 6); setPin(v); if (v.length === 6) void submit(v); };

  return (
    <Shell>
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold"><Lock size={18} className="inline -mt-1" /> {pairing.storeCode} · {pairing.name} ({pairing.code})</h1>
        <Link to="/login" className="text-sm text-brand-700 hover:underline">Sign in with password</Link>
      </div>
      {staff.isLoading && <p className="mt-6 text-ink-500">Loading…</p>}
      {notPaired && (
        <div className="mt-6">
          <p className="text-ink-700">{(staff.error as ApiError).message}</p>
          <button className="btn-outline mt-4" onClick={onUnpair}>Forget this till</button>
        </div>
      )}
      {staff.error && !notPaired && <p className="mt-6 text-ink-700"><CloudOff size={16} className="inline" /> Can't reach the server. PIN sign-in needs the network; the last cashier's session keeps working offline.</p>}
      {staff.data && !who && (
        <>
          <p className="mt-4 text-sm text-ink-500">Who's billing?</p>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {staff.data.staff.map((s) => (
              <button key={s.id} className="card flex flex-col items-center gap-1 p-4 hover:border-brand-400 hover:bg-brand-50" onClick={() => { setWho(s); setPin(""); setError(null); }}>
                <span className="grid h-10 w-10 place-items-center rounded-full bg-brand-100 font-bold text-brand-800">{s.name.split(" ").map((p) => p[0]).join("").slice(0, 2)}</span>
                <span className="text-sm font-semibold">{s.name}</span>
              </button>
            ))}
          </div>
          {!staff.data.staff.length && <p className="mt-3 text-sm text-ink-700">Nobody here has a till PIN yet. Sign in with your password, then set a PIN from the till menu.</p>}
        </>
      )}
      {who && (
        <form className="mx-auto mt-6 max-w-xs text-center" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <p className="font-semibold">{who.name}</p>
          <div className="mt-3 flex justify-center gap-2" aria-label={`${pin.length} digits entered`}>
            {Array.from({ length: 6 }, (_, i) => <span key={i} className={`h-3 w-3 rounded-full ${i < pin.length ? "bg-brand-700" : "bg-ink-200"}`} />)}
          </div>
          <input className="sr-only" autoFocus inputMode="numeric" aria-label="PIN" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))} />
          <div className="mt-4 grid grid-cols-3 gap-2">
            {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => <button type="button" key={d} className="btn-outline h-12 text-lg" onClick={() => press(d)}>{d}</button>)}
            <button type="button" className="btn-ghost h-12" onClick={() => { setWho(null); setPin(""); }}>Back</button>
            <button type="button" className="btn-outline h-12 text-lg" onClick={() => press("0")}>0</button>
            <button className="btn-primary h-12" disabled={pin.length < 4 || busy}>OK</button>
          </div>
          <ErrorNote error={error} className="mt-3" />
        </form>
      )}
    </Shell>
  );
}

/* ================================================================ the till */

interface Customer { mobile: string; linked: boolean; name: string | null; visits: number }
interface B2b { on: boolean; gstin: string; name: string }

function Till({ pairing, onUnpair }: { pairing: TillPairing; onUnpair: () => void }) {
  const { me, signOut, can, offline: authOffline } = useAuth();
  const [session, setSession] = useState<TillSession | null>(null);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [online, setOnline] = useState(!authOffline && navigator.onLine);
  const [queued, setQueued] = useState(0);
  const [failed, setFailed] = useState<FailedSale[]>([]);
  const [syncing, setSyncing] = useState(false);

  const [cart, setCart] = useState<CartLine[]>([]);
  const [mobile, setMobile] = useState("");
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [b2b, setB2b] = useState<B2b>({ on: false, gstin: "", name: "" });
  const [billDiscount, setBillDiscount] = useState("");
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<SnapItem[]>([]);
  const [flash, setFlash] = useState<{ tone: "bad" | "warn"; text: string } | null>(null);
  const [dialog, setDialog] = useState<null | "pay" | "returns" | "close" | "held" | "pin" | "menu" | "recent" | "failed">(null);
  const [receipt, setReceipt] = useState<{ doc: InvoiceDoc; issues: { code: string; message: string }[] } | null>(null);
  const [payError, setPayError] = useState<unknown>(null);
  const [paying, setPaying] = useState(false);
  const scanRef = useRef<HTMLInputElement>(null);

  const t = pairing.terminalId;
  const focusScan = () => setTimeout(() => scanRef.current?.focus(), 0);

  const refreshCounts = useCallback(async () => {
    setQueued((await till.queue(t)).length);
    setFailed(await till.failed(t));
  }, [t]);

  const load = useCallback(async () => {
    try {
      const r = await loadTill(t, pairing.storeId);
      setSession(r.session); setSnap(r.snapshot); setOnline(r.online); setLoadError(null);
    } catch (e) { setLoadError(e); }
    await refreshCounts();
  }, [t, pairing.storeId, refreshCounts]);

  useEffect(() => { void load(); }, [load]);

  /** Upload queued bills; any success proves the network is back. */
  const sync = useCallback(async (force = false) => {
    if (syncing && !force) return;
    setSyncing(true);
    try {
      let r;
      do { r = await syncQueue(t); } while (r.sent > 0 && r.left > 0);
      setOnline(true);
    } catch (e) {
      if (isNetworkError(e)) setOnline(false);
    } finally {
      setSyncing(false);
      await refreshCounts();
    }
  }, [t, syncing, refreshCounts]);

  useEffect(() => {
    const goOnline = () => { void sync(true); void load(); };
    const goOffline = () => setOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    const timer = setInterval(() => { void (async () => { if ((await till.queue(t)).length || !online) await sync(); })(); }, 30_000);
    return () => { window.removeEventListener("online", goOnline); window.removeEventListener("offline", goOffline); clearInterval(timer); };
  }, [sync, load, t, online]);

  /* ---------------------------------------------------------------- customer */
  useEffect(() => {
    const m = normalizeIndianMobile(mobile);
    setCustomer(null);
    if (!m || !online) return;
    let live = true;
    lookupCustomer(m).then((c) => { if (live) setCustomer(c); }).catch(() => undefined);
    return () => { live = false; };
  }, [mobile, online]);

  /* ---------------------------------------------------------------- cart */
  const add = (item: SnapItem, qty?: number, batchId?: string, note?: string) => {
    const q = qty ?? (item.uom === "PCS" ? 1 : 0.5);
    setCart((c) => {
      const same = c.find((l) => l.item.listingId === item.listingId && l.batchId === batchId && !l.discountPaise && item.uom === "PCS" && qty === undefined);
      if (same) return c.map((l) => (l === same ? { ...l, qty: l.qty + 1 } : l));
      return [...c, { key: crypto.randomUUID(), item, qty: q, discountPaise: 0, batchId }];
    });
    const inCart = cart.filter((l) => l.item.listingId === item.listingId).reduce((a, l) => a + l.qty, 0) + q;
    const stock = stockOf(item);
    if (note) setFlash({ tone: "warn", text: note });
    else if (!sellable(item).length && item.batches.some((b) => isExpired(b))) setFlash({ tone: "warn", text: `${item.name}: all stock on record has expired. Check the pack's date before selling.` });
    else if (inCart > stock) setFlash({ tone: "warn", text: `${item.name}: records show only ${stock} in stock. The bill will go through; a manager will be asked to check.` });
    else setFlash(null);
    setQuery(""); setMatches([]); focusScan();
  };

  const onScan = (e: FormEvent) => {
    e.preventDefault();
    if (!snap) return;
    if (matches.length && !/^\(?\d/.test(query)) { add(matches[0]!); return; }
    const r = resolveScan(snap, query);
    if (r.kind === "add") add(r.item, r.qty, r.batchId, r.note);
    else if (r.kind === "blocked") { setFlash({ tone: "bad", text: r.message }); setQuery(""); }
    else if (r.matches.length === 1) add(r.matches[0]!);
    else if (!r.matches.length) { setFlash({ tone: "bad", text: `Nothing matches "${query}". Check the barcode, or add the product in Products.` }); setQuery(""); }
    else setMatches(r.matches);
  };
  useEffect(() => {
    if (!snap || query.trim().length < 2 || /^\(?\d{6,}/.test(query.trim())) { setMatches([]); return; }
    const r = resolveScan(snap, query);
    setMatches(r.kind === "search" ? r.matches : []);
  }, [query, snap]);

  const setLine = (key: string, patchLine: Partial<CartLine>) => setCart((c) => c.map((l) => (l.key === key ? { ...l, ...patchLine } : l)));
  const gstinOk = b2b.on && isValidGstin(b2b.gstin);
  const discount = Math.max(0, Math.round(Number(billDiscount || 0) * 100));
  const priced = useMemo(() => session ? priceCart(cart, session.store.stateCode, gstinOk ? b2b.gstin.toUpperCase() : undefined, discount) : null, [cart, session, gstinOk, b2b.gstin, discount]);
  const interState = priced && session ? priced.supplyState !== session.store.stateCode : false;
  const clear = () => { setCart([]); setMobile(""); setCustomer(null); setB2b({ on: false, gstin: "", name: "" }); setBillDiscount(""); setFlash(null); focusScan(); };
  const canPay = cart.length > 0 && !!session?.shift && cart.every((l) => l.qty > 0) && (!b2b.on || (gstinOk && b2b.name.trim().length > 1));

  /* ---------------------------------------------------------------- completing a bill */
  const complete = async (payments: PaymentInput[]) => {
    if (!session?.shift || !snap || !priced || !me || me.kind !== "staff") return;
    setPayError(null); setPaying(true);
    try {
      const invoiceNo = await nextInvoiceNo(session, session.store.code);
      if (!invoiceNo) { setPayError(new Error("This till has used all its invoice numbers. Connect it to the internet to reserve more.")); return; }
      const m = normalizeIndianMobile(mobile);
      const body: SaleBody = {
        id: crypto.randomUUID(), terminalId: t, shiftId: session.shift.id, invoiceNo, billedAt: new Date().toISOString(),
        customerMobile: m ?? undefined, buyerGstin: gstinOk ? b2b.gstin.toUpperCase() : undefined, buyerName: gstinOk ? b2b.name.trim() : undefined,
        billDiscountPaise: discount || undefined, clientTotalPaise: priced.totals.payable, payments,
        lines: cart.map((l) => ({ tenantProductId: l.item.listingId, qty: l.qty, unitPaise: l.item.sellPaise, gstPct: l.item.gstPct, discountPaise: l.discountPaise || undefined, batchId: l.batchId })),
      };
      const after = structuredClone(snap);
      const batches = cart.map((l) => takeLocally(after, l));
      const change = checkPayments(priced.totals.payable, payments).changePaise;
      const doc: InvoiceDoc = {
        id: body.id, invoiceNo, billedAt: body.billedAt, offline: false, kind: body.buyerGstin ? "B2B" : "B2C",
        seller: { legalName: session.seller.legalName, storeName: session.store.name, storeCode: session.store.code, address: session.store.address, city: session.store.city, pincode: session.store.pincode, stateCode: session.store.stateCode, gstin: session.store.gstin },
        buyer: { gstin: body.buyerGstin ?? null, name: body.buyerName ?? null, mobile: m ? `******${m.slice(-4)}` : null },
        supplyState: priced.supplyState, terminal: session.terminal.code, cashier: me.user.name,
        lines: cart.map((l, i) => {
          const r = priced.lines[i]!;
          return {
            id: l.key, lineNo: i + 1, name: l.item.name, hsnCode: l.item.hsnCode, uom: l.item.uom, qty: l.qty, returnedQty: 0, mrpPaise: l.item.mrpPaise, unitPaise: l.item.sellPaise,
            discountPaise: r.discount, gstPct: l.item.gstPct, taxablePaise: r.taxable, cgstPaise: r.cgst, sgstPaise: r.sgst, igstPaise: r.igst, totalPaise: r.total, batches: batches[i]!,
          };
        }),
        totals: { grossPaise: priced.totals.gross, discountPaise: priced.totals.discount, taxablePaise: priced.totals.taxable, cgstPaise: priced.totals.cgst, sgstPaise: priced.totals.sgst, igstPaise: priced.totals.igst, roundOffPaise: priced.totals.roundOff, totalPaise: priced.totals.payable },
        payments: payments.map((p) => ({ method: p.method, amountPaise: p.amountPaise, tenderedPaise: p.method === "CASH" ? p.tenderedPaise ?? p.amountPaise : null, reference: p.method === "UPI" ? p.reference ?? null : p.method === "CARD" ? `****${p.cardLast4}` : null })),
        changePaise: change, returns: [], issues: [],
      };

      let issues: SaleResult["issues"] = [];
      let saved: InvoiceDoc;
      try {
        if (!online) throw new TypeError("offline");
        const res = await post<SaleResult>("/pos/sales", body);
        issues = res.issues ?? [];
        saved = { ...doc, pending: false };
      } catch (e) {
        if (!isNetworkError(e)) { setPayError(e); return; }
        // No network: the bill stands. It's queued with its reserved number and synced later.
        await till.enqueue(t, { body, doc: { ...doc, offline: true, pending: true } });
        saved = { ...doc, offline: true, pending: true };
        setOnline(false);
      }
      await consumeInvoiceNo(t, invoiceNo);
      await till.saveSnapshot(t, after);
      await till.remember(t, saved);
      setSnap(after);
      setReceipt({ doc: saved, issues });
      setDialog(null);
      clear();
      await refreshCounts();
      if ((await numbersLeft(session)) < 200 && online) void load();
    } finally {
      setPaying(false);
    }
  };

  /* ---------------------------------------------------------------- holding bills */
  const hold = async () => {
    if (!cart.length) return;
    await till.hold(t, { id: crypto.randomUUID(), heldAt: new Date().toISOString(), label: `${cart.length} item${cart.length === 1 ? "" : "s"} · ${formatINR(priced?.totals.payable ?? 0)}${mobile ? ` · ${mobile}` : ""}`, cart: { cart, mobile, b2b, billDiscount } });
    clear();
    setFlash({ tone: "warn", text: "Bill held. Recall it from Held bills (F4)." });
  };
  const recall = async (h: HeldBill) => {
    const c = h.cart as { cart: CartLine[]; mobile: string; b2b: B2b; billDiscount: string };
    // Prices come from the current catalogue, not the moment the bill was held.
    setCart(c.cart.map((l) => ({ ...l, item: snap?.items.find((i) => i.listingId === l.item.listingId) ?? l.item })));
    setMobile(c.mobile); setB2b(c.b2b); setBillDiscount(c.billDiscount);
    await till.unhold(t, h.id);
    setDialog(null); focusScan();
  };

  /* ---------------------------------------------------------------- keys */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F2") { e.preventDefault(); scanRef.current?.focus(); }
      if (e.key === "F4") { e.preventDefault(); if (cart.length) void hold(); else setDialog("held"); }
      if (e.key === "F8" && canPay && !dialog && !receipt) { e.preventDefault(); setDialog("pay"); }
      if (e.key === "F9" && !dialog) { e.preventDefault(); setDialog("returns"); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /* ---------------------------------------------------------------- render */
  if (loadError) {
    const e = loadError as Error;
    return (
      <Shell>
        <h1 className="text-xl font-bold">This till can't start</h1>
        <p className="mt-2 text-ink-700">{e.message}</p>
        <div className="mt-6 flex flex-wrap gap-2">
          <button className="btn-primary" onClick={() => void load()}><RefreshCw size={16} /> Try again</button>
          <button className="btn-outline" onClick={() => void signOut()}><UserRound size={16} /> Switch cashier</button>
          {can("terminals.manage") && <button className="btn-outline" onClick={onUnpair}>Set up as a different till</button>}
        </div>
      </Shell>
    );
  }
  if (!session || !snap || !priced) return <Splash />;
  if (!session.shift) return <OpenShift session={session} online={online} onOpened={() => void load()} onLock={() => void signOut()} />;

  const tot = priced.totals;
  return (
    <div className="flex h-screen flex-col bg-ink-100">
      <header className="flex h-14 shrink-0 items-center gap-3 bg-brand-900 px-3 text-white sm:gap-5 sm:px-5">
        {can("sales.read") ? <Link to="/retail" className="text-brand-200 hover:text-white" aria-label="Back to the portal"><ArrowLeft size={20} /></Link> : null}
        <Logo light className="hidden sm:inline-flex" />
        <div className="min-w-0 text-sm leading-tight">
          <div className="truncate font-semibold">{session.store.name} · {session.terminal.name} ({session.terminal.code})</div>
          <div className="truncate text-xs text-brand-200">{me?.kind === "staff" ? me.user.name : ""} · shift since {new Date(session.shift.openedAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}{session.shift.cashier && session.shift.cashierId !== session.me.id ? ` (opened by ${session.shift.cashier})` : ""}</div>
        </div>
        <div className="flex-1" />
        {failed.length > 0 && <button className="rounded-full bg-expired px-3 py-1 text-xs font-semibold" onClick={() => setDialog("failed")}>{failed.length} bill{failed.length === 1 ? "" : "s"} refused</button>}
        <button onClick={() => void sync(true)} title="Sync now"
          className={`flex items-center gap-2 rounded-full px-3 py-1 text-xs font-semibold ${online ? "bg-brand-700 text-brand-50" : "bg-[#f0a54a] text-[#3a2a14]"}`}>
          {syncing ? <RefreshCw size={14} className="animate-spin" /> : online ? <Wifi size={14} /> : <WifiOff size={14} />}
          {online ? (queued ? `Online · ${queued} to sync` : "Online") : `Offline · ${queued} bill${queued === 1 ? "" : "s"} queued`}
        </button>
        <button className="btn-ghost px-2 text-white hover:bg-brand-800" aria-label="Till menu" onClick={() => setDialog("menu")}><Menu size={20} /></button>
      </header>

      <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1fr)_380px]">
        <section className="flex min-h-0 flex-col gap-3 p-3 sm:p-4">
          <form className="relative" onSubmit={onScan}>
            <ScanBarcode className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-400" size={22} />
            <input ref={scanRef} autoFocus value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Scan or search products"
              className="h-14 w-full rounded-xl border-2 border-brand-500 bg-white pl-12 pr-24 text-lg outline-none focus:ring-4 focus:ring-brand-100"
              placeholder="Scan a barcode, GS1 or scale label, or type a name" />
            <kbd className="absolute right-3 top-1/2 -translate-y-1/2 rounded border border-ink-200 bg-ink-50 px-1.5 text-xs text-ink-500">F2</kbd>
            {matches.length > 0 && (
              <ul className="card absolute z-20 mt-1 w-full overflow-hidden shadow-xl">
                {matches.map((p, i) => {
                  const first = sellable(p)[0];
                  return (
                    <li key={p.listingId}>
                      <button type="button" onClick={() => add(p)} className={`flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left hover:bg-brand-50 ${i === 0 ? "bg-brand-50/60" : ""}`}>
                        <span className="min-w-0"><span className="block truncate font-medium">{p.name}</span><span className="font-mono text-xs text-ink-500">{p.gtin ?? p.sku} · GST {p.gstPct}% · stock {stockOf(p)}</span></span>
                        <span className="flex shrink-0 items-center gap-3">
                          {first ? <ExpiryPill date={first.expiryDate} /> : <span className="text-xs font-semibold text-expired">No stock</span>}
                          <span className="font-semibold tabular">{formatINR(p.sellPaise)}{p.uom !== "PCS" && <span className="text-xs text-ink-500">/{p.uom.toLowerCase()}</span>}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </form>

          {flash && (
            <div role="alert" className={`flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium ${flash.tone === "bad" ? "bg-expired-bg text-expired" : "bg-soon-bg text-soon"}`}>
              <AlertTriangle size={16} className="shrink-0" /> {flash.text}
              <button className="ml-auto" onClick={() => setFlash(null)} aria-label="Dismiss"><X size={16} /></button>
            </div>
          )}

          <div className="card min-h-0 flex-1 overflow-auto">
            {cart.length === 0 ? (
              <div className="grid h-full place-items-center p-6 text-center">
                <div>
                  <ScanBarcode size={40} className="mx-auto text-ink-300" />
                  <p className="mt-3 font-semibold">Scan the first item to start a bill</p>
                  <p className="text-sm text-ink-500">The earliest-expiring batch goes first. F4 holds or recalls a bill, F8 takes payment, F9 handles a return.</p>
                </div>
              </div>
            ) : (
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-ink-50 text-left text-xs text-ink-500">
                  <tr><th className="w-8 px-3 py-2">#</th><th className="px-3 py-2">Item</th><th className="px-3 py-2 text-center">Qty</th><th className="hidden px-3 py-2 text-right sm:table-cell">Rate</th><th className="px-3 py-2 text-right">Amount</th><th className="w-10" /></tr>
                </thead>
                <tbody className="divide-y divide-ink-200">
                  {cart.map((l, i) => {
                    const first = l.batchId ? l.item.batches.find((b) => b.batchId === l.batchId) : sellable(l.item)[0];
                    const r = priced.lines[i]!;
                    return (
                      <tr key={l.key} className="align-top">
                        <td className="px-3 py-2.5 tabular text-ink-500">{i + 1}</td>
                        <td className="min-w-0 px-3 py-2.5">
                          <div className="font-medium">{l.item.name}</div>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-500">
                            {first && <><span className="font-mono">{first.batchNo}</span><ExpiryPill date={first.expiryDate} compact /></>}
                            <span>GST {l.item.gstPct}%</span>
                            <label className="flex items-center gap-1">Disc ₹<input className="w-16 rounded border border-ink-200 px-1 py-0.5 tabular" inputMode="decimal" aria-label={`Discount on ${l.item.name}`}
                              value={l.discountPaise ? String(l.discountPaise / 100) : ""} onChange={(e) => setLine(l.key, { discountPaise: Math.max(0, Math.round(Number(e.target.value || 0) * 100)) })} /></label>
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          {l.item.uom === "PCS" ? (
                            <div className="flex items-center justify-center gap-1">
                              <button className="grid h-7 w-7 place-items-center rounded-md border border-ink-200 hover:bg-ink-50" aria-label="Decrease" onClick={() => setLine(l.key, { qty: Math.max(1, l.qty - 1) })}><Minus size={14} /></button>
                              <span className="w-10 text-center font-semibold tabular">{l.qty}</span>
                              <button className="grid h-7 w-7 place-items-center rounded-md border border-ink-200 hover:bg-ink-50" aria-label="Increase" onClick={() => setLine(l.key, { qty: l.qty + 1 })}><Plus size={14} /></button>
                            </div>
                          ) : (
                            <label className="flex items-center justify-center gap-1"><input className="w-20 rounded border border-ink-200 px-2 py-1 text-right tabular" inputMode="decimal" aria-label={`Weight of ${l.item.name}`}
                              defaultValue={l.qty} onChange={(e) => setLine(l.key, { qty: Math.round(Number(e.target.value || 0) * 1000) / 1000 })} /><span className="text-xs text-ink-500">{l.item.uom.toLowerCase()}</span></label>
                          )}
                        </td>
                        <td className="hidden px-3 py-2.5 text-right tabular sm:table-cell">{formatINR(l.item.sellPaise)}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right font-semibold tabular">{formatINR(r.total)}{r.discount > 0 && <div className="text-xs font-normal text-brand-700">−{formatINR(r.discount)}</div>}</td>
                        <td className="px-2 py-2.5"><button className="grid h-7 w-7 place-items-center rounded-md text-ink-400 hover:bg-expired-bg hover:text-expired" aria-label={`Remove ${l.item.name}`} onClick={() => setCart((c) => c.filter((x) => x.key !== l.key))}><Trash2 size={15} /></button></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </section>

        <aside className="flex min-h-0 flex-col gap-3 overflow-auto p-3 sm:p-4 lg:pl-0">
          <div className="card p-4">
            <label className="label flex items-center gap-1.5" htmlFor="mobile"><UserRound size={15} /> Customer mobile</label>
            <input id="mobile" className="input" inputMode="tel" placeholder="Optional · e.g. 98450 12345" value={mobile} onChange={(e) => setMobile(e.target.value)} />
            {customer && (
              <div className={`mt-2 rounded-lg px-3 py-2 text-sm ${customer.linked ? "bg-brand-50 text-brand-800" : "bg-ink-100 text-ink-700"}`}>
                <div className="font-semibold">{customer.name ?? "Customer"}{customer.visits ? ` · ${customer.visits} earlier visit${customer.visits === 1 ? "" : "s"}` : " · first visit"}</div>
                {customer.linked
                  ? <div className="flex items-center gap-1 text-xs"><Smartphone size={12} />Linked to SmartExpiry: this bill's items go to their household with the batch expiry.</div>
                  : <TillConsent mobile={customer.mobile} storeId={pairing.storeId} onLinked={(name) => setCustomer({ ...customer, linked: true, name: name ?? customer.name })} />}
              </div>
            )}
            <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={b2b.on} onChange={(e) => setB2b({ ...b2b, on: e.target.checked })} /><Building2 size={15} /> Business purchase (B2B invoice)</label>
            {b2b.on && (
              <div className="mt-2 grid gap-2">
                <input className={`input font-mono uppercase ${b2b.gstin && !gstinOk ? "border-expired" : ""}`} placeholder="Buyer GSTIN" aria-label="Buyer GSTIN" value={b2b.gstin} onChange={(e) => setB2b({ ...b2b, gstin: e.target.value.trim() })} />
                {b2b.gstin.length >= 15 && !gstinOk && <p className="text-xs text-expired">That GSTIN isn't valid.</p>}
                <input className="input" placeholder="Registered name" aria-label="Buyer name" value={b2b.name} onChange={(e) => setB2b({ ...b2b, name: e.target.value })} />
              </div>
            )}
          </div>

          <div className="card flex flex-1 flex-col p-4">
            <dl className="grid gap-1.5 text-sm tabular">
              <Row k={`Items (${cart.length})`} v={formatINR(tot.gross)} />
              <div className="flex items-center justify-between text-ink-500"><dt className="flex items-center gap-1"><Percent size={13} /> Bill discount ₹</dt>
                <dd><input className="w-24 rounded border border-ink-200 px-2 py-0.5 text-right tabular" inputMode="decimal" aria-label="Bill discount in rupees" value={billDiscount} onChange={(e) => setBillDiscount(e.target.value.replace(/[^\d.]/g, ""))} /></dd></div>
              {tot.discount > 0 && <Row k="Discounts" v={`−${formatINR(tot.discount)}`} muted />}
              <Row k="Taxable value" v={formatINR(tot.taxable)} muted />
              {interState ? <Row k="IGST" v={formatINR(tot.igst)} muted /> : <><Row k="CGST" v={formatINR(tot.cgst)} muted /><Row k="SGST" v={formatINR(tot.sgst)} muted /></>}
              <Row k="Round off" v={`${tot.roundOff >= 0 ? "+" : "−"}${formatINR(Math.abs(tot.roundOff))}`} muted />
            </dl>
            <div className="mt-3 flex items-baseline justify-between border-t border-ink-200 pt-3">
              <span className="font-semibold">Payable</span>
              <span className="font-display text-4xl font-bold tabular">{formatINR(tot.payable)}</span>
            </div>
            <div className="flex-1" />
            <button className="mt-4 flex h-16 items-center justify-center gap-2 rounded-xl bg-brand-600 text-lg font-semibold text-white hover:bg-brand-700 disabled:pointer-events-none disabled:opacity-40" disabled={!canPay} onClick={() => setDialog("pay")}>
              <Banknote size={22} /> Take payment <span className="text-xs text-brand-200">F8</span>
            </button>
            <div className="mt-2 grid grid-cols-3 gap-2">
              <button className="btn-outline" onClick={() => (cart.length ? void hold() : setDialog("held"))}><PauseCircle size={16} /> {cart.length ? "Hold" : "Held"}</button>
              <button className="btn-outline" onClick={() => setDialog("returns")}><Undo2 size={16} /> Return</button>
              <button className="btn-outline text-expired" disabled={!cart.length} onClick={clear}><X size={16} /> Void</button>
            </div>
          </div>
        </aside>
      </div>

      {dialog === "pay" && <PaymentDialog amount={tot.payable} busy={paying} error={payError} onClose={() => { setDialog(null); setPayError(null); }} onDone={complete} />}
      {receipt && <ReceiptDialog doc={receipt.doc} issues={receipt.issues} online={online} onClose={() => { setReceipt(null); focusScan(); }} />}
      {dialog === "held" && <HeldDialog terminalId={t} canRecall={!cart.length} onRecall={recall} onClose={() => setDialog(null)} />}
      {dialog === "recent" && <RecentDialog terminalId={t} onPick={(doc) => { setDialog(null); setReceipt({ doc, issues: [] }); }} onClose={() => setDialog(null)} />}
      {dialog === "returns" && <TillReturn session={session} pairing={pairing} online={online} onClose={() => { setDialog(null); focusScan(); }} onReturned={() => void load()} />}
      {dialog === "close" && <CloseShiftDialog shiftId={session.shift.id} queued={queued} online={online} onClose={() => setDialog(null)} onClosed={() => { setDialog(null); void load(); }} />}
      {dialog === "pin" && <SetPinDialog onClose={() => setDialog(null)} onSet={() => setSession({ ...session, me: { ...session.me, hasPin: true } })} />}
      {dialog === "failed" && <FailedDialog terminalId={t} rows={failed} onChange={() => void refreshCounts()} onClose={() => setDialog(null)} />}
      {dialog === "menu" && (
        <Dialog open onClose={() => setDialog(null)} title="Till">
          <div className="grid gap-2">
            <MenuButton icon={History} label="Recent bills · reprint" onClick={() => setDialog("recent")} />
            <MenuButton icon={PauseCircle} label="Held bills" onClick={() => setDialog("held")} />
            <MenuButton icon={Undo2} label="Return against an invoice" onClick={() => setDialog("returns")} />
            <MenuButton icon={RefreshCw} label={online ? "Refresh catalogue and prices" : "Retry the connection"} onClick={() => { setDialog(null); void load(); void sync(true); }} />
            <MenuButton icon={KeyRound} label={session.me.hasPin ? "Change my till PIN" : "Set my till PIN"} disabled={!online} onClick={() => setDialog("pin")} />
            <MenuButton icon={Banknote} label="Close shift and count cash" onClick={() => setDialog("close")} />
            <MenuButton icon={Lock} label="Switch cashier (lock till)" disabled={!online} onClick={() => void signOut()} />
          </div>
          <p className="mt-4 text-xs text-ink-500">Catalogue as of {fmtDateTime(snap.asOf)}. Offline billing allowed for {session.offlineHours} hours.</p>
        </Dialog>
      )}
    </div>
  );
}

function Row({ k, v, muted }: { k: string; v: string; muted?: boolean }) {
  return <div className={`flex justify-between ${muted ? "text-ink-500" : ""}`}><dt>{k}</dt><dd>{v}</dd></div>;
}
function MenuButton({ icon: Icon, label, ...rest }: { icon: typeof Menu; label: string } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button className="btn-outline justify-start" {...rest}><Icon size={16} /> {label}</button>;
}

/* ================================================================ shift */

function OpenShift({ session, online, onOpened, onLock }: { session: TillSession; online: boolean; onOpened: () => void; onLock: () => void }) {
  const [float, setFloat] = useState("2000");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const open = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    try { await post("/pos/shifts", { terminalId: session.terminal.id, openingFloatPaise: Math.round(Number(float || 0) * 100) }); onOpened(); }
    catch (err) { setError(err); } finally { setBusy(false); }
  };
  return (
    <Shell>
      <h1 className="text-xl font-bold">Open a shift on {session.terminal.name}</h1>
      <p className="mt-1 text-sm text-ink-500">{session.store.name} · {session.me.name}. Count the cash in the drawer before the first bill.</p>
      {!online && <p className="mt-4 rounded-lg bg-soon-bg px-3 py-2 text-sm text-soon">Opening a shift needs the network. Once it's open, billing carries on offline.</p>}
      <form className="mt-5 flex items-end gap-2" onSubmit={open}>
        <Field label="Opening cash (₹)" inputMode="decimal" className="flex-1" value={float} onChange={(e) => setFloat(e.target.value.replace(/[^\d.]/g, ""))} error={fieldErr(error, "openingFloatPaise")} />
        <button className="btn-primary" disabled={busy || !online}>Open shift</button>
      </form>
      <ErrorNote error={error} className="mt-3" />
      <div className="mt-6 flex gap-2">
        <button className="btn-ghost" onClick={onLock}><UserRound size={16} /> Switch cashier</button>
      </div>
    </Shell>
  );
}

function CloseShiftDialog({ shiftId, queued, online, onClose, onClosed }: { shiftId: string; queued: number; online: boolean; onClose: () => void; onClosed: () => void }) {
  const report = useShift(shiftId);
  const close = useCloseShift();
  const [counted, setCounted] = useState("");
  const [note, setNote] = useState("");
  const r = close.data ?? report.data;
  const blocked = queued > 0 || !online;
  return (
    <Dialog open onClose={close.data ? onClosed : onClose} title={close.data ? "Shift closed" : "Close shift"} footer={close.data
      ? <button className="btn-primary" onClick={onClosed}>Done</button>
      : <><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={blocked || counted === "" || close.isPending} onClick={() => close.mutate({ id: shiftId, countedCashPaise: Math.round(Number(counted) * 100), note: note || undefined })}>Close shift</button></>}>
      {blocked && !close.data && <p className="mb-3 rounded-lg bg-soon-bg px-3 py-2 text-sm text-soon">{!online ? "Closing needs the network, so every bill is counted." : `${queued} offline bill${queued === 1 ? " is" : "s are"} still uploading. Close once they've synced.`}</p>}
      <ErrorNote error={report.error ?? close.error} className="mb-3" />
      {r && (
        <>
          <dl className="grid grid-cols-2 gap-y-1 text-sm tabular">
            <dt className="text-ink-500">Bills</dt><dd className="text-right">{r.bills}{r.offlineBills ? ` (${r.offlineBills} offline)` : ""}</dd>
            <dt className="text-ink-500">Sales</dt><dd className="text-right">{formatINR(r.salesPaise)}</dd>
            {r.tenders.map((x) => <div key={x.method} className="contents"><dt className="text-ink-500">{PAYMENT_LABEL[x.method]}</dt><dd className="text-right">{formatINR(x.takenPaise)}{x.refundedPaise ? ` − ${formatINR(x.refundedPaise)} refunded` : ""}</dd></div>)}
            <dt className="text-ink-500">Opening cash</dt><dd className="text-right">{formatINR(r.openingFloatPaise)}</dd>
            <dt className="font-semibold">Cash expected</dt><dd className="text-right font-semibold">{formatINR(r.expectedCashPaise)}</dd>
            {r.countedCashPaise != null && <><dt>Cash counted</dt><dd className="text-right">{formatINR(r.countedCashPaise)}</dd></>}
            {r.variancePaise != null && <><dt className="font-semibold">Variance</dt><dd className={`text-right font-semibold ${r.variancePaise < 0 ? "text-expired" : r.variancePaise > 0 ? "text-soon" : "text-brand-700"}`}>{r.variancePaise === 0 ? "None" : `${r.variancePaise > 0 ? "+" : "−"}${formatINR(Math.abs(r.variancePaise))}`}</dd></>}
          </dl>
          {!close.data && (
            <div className="mt-4 grid gap-3">
              <Field label="Cash counted in the drawer (₹)" inputMode="decimal" autoFocus value={counted} onChange={(e) => setCounted(e.target.value.replace(/[^\d.]/g, ""))} />
              <Field label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
          )}
        </>
      )}
    </Dialog>
  );
}

/* ================================================================ payment and receipt */

interface Tender { method: PaymentMethod; amount: string; tendered: string; reference: string; last4: string; approval: string }

function PaymentDialog({ amount, busy, error, onClose, onDone }: { amount: number; busy: boolean; error: unknown; onClose: () => void; onDone: (p: PaymentInput[]) => void }) {
  const blank = (method: PaymentMethod, paise: number): Tender => ({ method, amount: (paise / 100).toFixed(2), tendered: method === "CASH" ? String(Math.ceil(paise / 10_000) * 100) : "", reference: "", last4: "", approval: "" });
  const [tenders, setTenders] = useState<Tender[]>([blank("CASH", amount)]);
  const toPaise = (s: string) => Math.round(Number(s || 0) * 100);
  const payments: PaymentInput[] = tenders.map((t) => ({
    method: t.method, amountPaise: toPaise(t.amount),
    ...(t.method === "CASH" ? { tenderedPaise: toPaise(t.tendered) } : t.method === "UPI" ? { reference: t.reference } : { cardLast4: t.last4, approvalCode: t.approval }),
  }));
  const check = checkPayments(amount, payments);
  const paid = payments.reduce((a, p) => a + p.amountPaise, 0);
  const set = (i: number, p: Partial<Tender>) => setTenders(tenders.map((t, j) => (j === i ? { ...t, ...p } : t)));
  const errFor = (i: number, f: string) => check.errors.find((e) => e.index === i && e.field === f)?.message;
  const showErr = (i: number, f: string, typed: string) => (typed ? errFor(i, f) : undefined);
  const ICON = { CASH: Banknote, UPI: QrCode, CARD: CreditCard };

  return (
    <Dialog open onClose={onClose} title={`Collect ${formatINR(amount)}`} footer={<>
      <button className="btn-ghost" onClick={onClose}>Back</button>
      <button className="btn-primary h-11 px-6" disabled={check.errors.length > 0 || busy} onClick={() => onDone(payments)}><CircleCheck size={18} /> {busy ? "Saving…" : "Complete bill"}</button>
    </>}>
      <div className="grid gap-4">
        {tenders.map((t, i) => {
          const Icon = ICON[t.method];
          return (
            <div key={i} className="rounded-lg border border-ink-200 p-3">
              <div className="flex items-center gap-2">
                <Icon size={18} className="text-ink-500" />
                <div className="grid flex-1 grid-cols-3 gap-1 rounded-lg bg-ink-100 p-1 text-sm font-semibold">
                  {(["CASH", "UPI", "CARD"] as PaymentMethod[]).map((m) => (
                    <button type="button" key={m} disabled={m === "CASH" && tenders.some((x, j) => j !== i && x.method === "CASH")}
                      onClick={() => set(i, { method: m, tendered: m === "CASH" ? t.amount : "" })} className={`rounded-md py-1.5 disabled:opacity-30 ${m === t.method ? "bg-white text-ink-900 shadow" : "text-ink-500"}`}>{PAYMENT_LABEL[m]}</button>
                  ))}
                </div>
                {tenders.length > 1 && <button className="btn-ghost h-8 px-2" aria-label="Remove tender" onClick={() => setTenders(tenders.filter((_, j) => j !== i))}><X size={16} /></button>}
              </div>
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                <Field label="Amount (₹)" inputMode="decimal" value={t.amount} onChange={(e) => set(i, { amount: e.target.value.replace(/[^\d.]/g, "") })} />
                {t.method === "CASH" && <Field label="Cash received (₹)" inputMode="decimal" autoFocus value={t.tendered} onChange={(e) => set(i, { tendered: e.target.value.replace(/[^\d.]/g, "") })} error={showErr(i, "tenderedPaise", t.tendered)} />}
                {t.method === "UPI" && <Field label="UPI reference (UTR)" autoFocus className="font-mono" value={t.reference} onChange={(e) => set(i, { reference: e.target.value.replace(/\s/g, "") })} error={showErr(i, "reference", t.reference)} hint="From the customer's payment screen" />}
                {t.method === "CARD" && (
                  <>
                    <Field label="Card last 4 digits" autoFocus inputMode="numeric" maxLength={4} value={t.last4} onChange={(e) => set(i, { last4: e.target.value.replace(/\D/g, "") })} error={showErr(i, "cardLast4", t.last4)} />
                    <Field label="Approval code" value={t.approval} onChange={(e) => set(i, { approval: e.target.value.trim() })} error={showErr(i, "approvalCode", t.approval)} hint="Printed on the card machine slip" />
                  </>
                )}
              </div>
              {t.method === "CASH" && toPaise(t.tendered) > toPaise(t.amount) && (
                <div className="mt-2 flex justify-between rounded-lg bg-brand-50 px-4 py-2 text-brand-800"><span className="font-semibold">Change to return</span><span className="font-display text-xl font-bold tabular">{formatINR(toPaise(t.tendered) - toPaise(t.amount))}</span></div>
              )}
            </div>
          );
        })}
        <div className="flex items-center justify-between text-sm">
          <button className="btn-ghost h-9" disabled={paid >= amount || tenders.length >= 3} onClick={() => setTenders([...tenders, blank(tenders.some((x) => x.method === "CASH") ? "UPI" : "CASH", amount - paid)])}><Plus size={15} /> Split payment</button>
          <span className={paid === amount ? "text-brand-700" : "text-soon"}>{paid === amount ? "Fully paid" : paid < amount ? `${formatINR(amount - paid)} still to collect` : "More than the bill"}</span>
        </div>
        <ErrorNote error={error} />
      </div>
    </Dialog>
  );
}

function ReceiptDialog({ doc, issues, online, onClose }: { doc: InvoiceDoc; issues: { code: string; message: string }[]; online: boolean; onClose: () => void }) {
  const [size, setSize] = useState<PaperSize>(doc.kind === "B2B" ? "A4" : "80mm");
  const [mobile, setMobile] = useState("");
  const ebill = useEbill();
  const print = (s: PaperSize) => { setSize(s); setTimeout(() => printDocument(s), 50); };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Enter" && (e.target as HTMLElement).tagName !== "INPUT") { e.preventDefault(); onClose(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 grid place-items-center overflow-auto bg-ink-900/50 p-4" role="dialog" aria-modal="true" aria-labelledby="rc-title">
      <div className="grid w-full max-w-3xl gap-4 md:grid-cols-[minmax(0,1fr)_300px]">
        <div className="max-h-[85vh] overflow-auto rounded-xl bg-white p-4 shadow-2xl"><div className="mx-auto w-fit"><InvoicePaper doc={doc} size="80mm" /></div></div>
        <div className="card h-fit p-5 shadow-2xl">
          <CircleCheck size={32} className="text-brand-600" />
          <h2 id="rc-title" className="mt-2 text-xl font-bold">Bill saved · {formatINR(doc.totals.totalPaise)}</h2>
          <p className="text-sm text-ink-500">{doc.invoiceNo}{doc.pending ? " · saved on this till, will sync when the network returns" : " · synced"}</p>
          {doc.changePaise > 0 && <p className="mt-3 rounded-lg bg-brand-50 px-3 py-2 font-semibold text-brand-800">Change: {formatINR(doc.changePaise)}</p>}
          {issues.length > 0 && <ul className="mt-3 list-disc rounded-lg bg-soon-bg py-2 pl-7 pr-3 text-sm text-soon">{issues.map((i) => <li key={i.code}>{i.message}. A manager will review it.</li>)}</ul>}
          <div className="mt-5 grid gap-2">
            <button className="btn-primary h-11" onClick={onClose} autoFocus>New bill <span className="text-xs text-brand-200">Enter</span></button>
            <div className="grid grid-cols-2 gap-2">
              <button className="btn-outline" onClick={() => print("80mm")}><Printer size={16} /> 80 mm</button>
              <button className="btn-outline" onClick={() => print("A4")}><Printer size={16} /> A4</button>
            </div>
            {!doc.pending && online && (
              <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); ebill.mutate({ id: doc.id, mobile: mobile || undefined }); }}>
                <input className="input" inputMode="tel" placeholder={doc.buyer.mobile ? `To ${doc.buyer.mobile}` : "Customer mobile"} aria-label="Send e-bill to" value={mobile} onChange={(e) => setMobile(e.target.value)} />
                <button className="btn-outline shrink-0" disabled={ebill.isPending || (!mobile && !doc.buyer.mobile)}><Send size={16} /> SMS</button>
              </form>
            )}
            {ebill.data && <p className="text-sm text-brand-700" role="status">E-bill sent to {ebill.data.to}. <a className="underline" href={ebill.data.link} target="_blank" rel="noreferrer">Open</a></p>}
            <ErrorNote error={ebill.error} />
          </div>
        </div>
      </div>
      <PrintLayer doc={doc} size={size} />
    </div>
  );
}

/* ================================================================ returns at the till */

function TillReturn({ session, pairing, online, onClose, onReturned }: { session: TillSession; pairing: TillPairing; online: boolean; onClose: () => void; onReturned: () => void }) {
  const [no, setNo] = useState("");
  const [doc, setDoc] = useState<InvoiceDoc | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [note, setNote] = useState<{ doc: InvoiceDoc; cn: InvoiceDoc["returns"][number] } | null>(null);
  const staff = useQuery({ queryKey: ["till-staff", pairing.terminalId], enabled: !session.me.canRefund && online, queryFn: () => tillStaff(pairing) });
  const approvers = staff.data?.staff.filter((s) => (s.role === "STORE_MANAGER" || s.role === "RETAILER_ADMIN") && s.id !== session.me.id);
  const find = async (e: FormEvent) => {
    e.preventDefault(); setError(null);
    try {
      const hits = await get<{ id: string; invoiceNo: string }[]>(`/sales?q=${encodeURIComponent(no.trim())}&storeId=${session.store.id}`);
      const hit = hits.find((h) => h.invoiceNo === no.trim().toUpperCase()) ?? (hits.length === 1 ? hits[0] : undefined);
      if (!hit) { setError(new Error(hits.length ? "Several bills match. Enter the full invoice number." : "No bill with that number at this store.")); return; }
      setDoc(await get<InvoiceDoc>(`/sales/${hit.id}`));
    } catch (err) { setError(err); }
  };

  if (note) return <CreditNoteDialog doc={note.doc} cn={note.cn} onClose={onClose} />;
  if (doc) {
    return <ReturnDialog doc={doc} shiftId={session.shift?.id} canRefund={session.me.canRefund} approvers={approvers} onClose={onClose}
      onDone={async (r) => { onReturned(); const fresh = await get<InvoiceDoc>(`/sales/${doc.id}`); setNote({ doc: fresh, cn: fresh.returns.find((x) => x.id === r.id)! }); }} />;
  }
  return (
    <Dialog open onClose={onClose} title="Return against an invoice">
      {!online ? <p className="text-sm text-ink-700">Returns need the network: the original invoice and the refund are checked at the server.</p> : (
        <form className="flex items-end gap-2" onSubmit={find}>
          <Field label="Invoice number (from the bill)" className="flex-1 font-mono" autoFocus placeholder={`${session.store.code}-${session.terminal.code}-000123`} value={no} onChange={(e) => setNo(e.target.value)} />
          <button className="btn-primary" disabled={no.trim().length < 4}>Find</button>
        </form>
      )}
      <ErrorNote error={error} className="mt-3" />
    </Dialog>
  );
}

export function CreditNoteDialog({ doc, cn, onClose }: { doc: InvoiceDoc; cn: InvoiceDoc["returns"][number]; onClose: () => void }) {
  const [size, setSize] = useState<PaperSize>("80mm");
  return (
    <Dialog open onClose={onClose} title={`Credit note ${cn.number}`} footer={<>
      <button className="btn-outline" onClick={() => { setSize("80mm"); setTimeout(() => printDocument("80mm"), 50); }}><Printer size={16} /> 80 mm</button>
      <button className="btn-outline" onClick={() => { setSize("A4"); setTimeout(() => printDocument("A4"), 50); }}><Printer size={16} /> A4</button>
      <button className="btn-primary" onClick={onClose}>Done</button>
    </>}>
      <p className="mb-3 font-semibold">Refund {formatINR(cn.totalPaise)} by {cn.refund.map((r) => PAYMENT_LABEL[r.method]).join(", ")}</p>
      <div className="max-h-[55vh] overflow-auto rounded-lg border border-ink-200 p-3"><div className="mx-auto w-fit"><InvoicePaper doc={doc} size="80mm" creditNote={cn} /></div></div>
      <PrintLayer doc={doc} size={size} creditNote={cn} />
    </Dialog>
  );
}

/* ================================================================ smaller dialogs */

function HeldDialog({ terminalId, canRecall, onRecall, onClose }: { terminalId: string; canRecall: boolean; onRecall: (h: HeldBill) => void; onClose: () => void }) {
  const held = useQuery({ queryKey: ["held", terminalId], queryFn: () => till.held(terminalId), gcTime: 0 });
  return (
    <Dialog open onClose={onClose} title="Held bills">
      {!canRecall && <p className="mb-3 text-sm text-soon">Finish or hold the current bill before recalling another.</p>}
      {held.data?.length === 0 && <p className="text-sm text-ink-500">No bills on hold.</p>}
      <ul className="divide-y divide-ink-200">
        {held.data?.map((h) => (
          <li key={h.id} className="flex items-center justify-between gap-3 py-2.5">
            <span className="text-sm">{h.label}<span className="block text-xs text-ink-500">Held {fmtDateTime(h.heldAt)}</span></span>
            <button className="btn-outline h-9" disabled={!canRecall} onClick={() => onRecall(h)}>Recall</button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

function RecentDialog({ terminalId, onPick, onClose }: { terminalId: string; onPick: (d: InvoiceDoc) => void; onClose: () => void }) {
  const recent = useQuery({ queryKey: ["recent", terminalId], queryFn: () => till.recent(terminalId), gcTime: 0 });
  return (
    <Dialog open onClose={onClose} title="Recent bills on this till">
      {recent.data?.length === 0 && <p className="text-sm text-ink-500">No bills yet.</p>}
      <ul className="divide-y divide-ink-200">
        {recent.data?.map((d) => (
          <li key={d.id}>
            <button className="flex w-full items-center justify-between gap-3 py-2.5 text-left hover:bg-ink-50" onClick={() => onPick(d)}>
              <span><span className="font-mono font-semibold">{d.invoiceNo}</span><span className="block text-xs text-ink-500">{fmtDateTime(d.billedAt)}{d.pending ? " · not yet synced" : ""}</span></span>
              <span className="tabular font-semibold">{formatINR(d.totals.totalPaise)}</span>
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

function FailedDialog({ terminalId, rows, onChange, onClose }: { terminalId: string; rows: FailedSale[]; onChange: () => void; onClose: () => void }) {
  return (
    <Dialog open onClose={onClose} title="Bills the server refused">
      <p className="text-sm text-ink-700">These bills were made offline and the server couldn't accept them. The customer has paid, so note them down for the manager before removing them from this till.</p>
      <ul className="mt-3 divide-y divide-ink-200">
        {rows.map((r) => (
          <li key={r.body.id} className="flex items-start justify-between gap-3 py-2.5 text-sm">
            <span><span className="font-mono font-semibold">{r.body.invoiceNo}</span> · {formatINR(r.body.clientTotalPaise)}<span className="block text-xs text-expired">{r.code}: {r.detail}</span></span>
            <button className="btn-ghost h-8 text-xs" onClick={async () => { await till.discardFailed(terminalId, r.body.id); onChange(); }}>Remove</button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

function SetPinDialog({ onClose, onSet }: { onClose: () => void; onSet: () => void }) {
  const setPin = useSetPin();
  const [pin, setPinValue] = useState("");
  const [password, setPassword] = useState("");
  const problem = pin ? pinProblem(pin) : null;
  return (
    <Dialog open onClose={onClose} title="Your till PIN" footer={setPin.isSuccess ? <button className="btn-primary" onClick={onClose}>Done</button> : <>
      <button className="btn-ghost" onClick={onClose}>Cancel</button>
      <button className="btn-primary" disabled={!pin || !!problem || !password || setPin.isPending} onClick={() => setPin.mutate({ pin, password }, { onSuccess: onSet })}>Save PIN</button>
    </>}>
      {setPin.isSuccess ? <p className="text-sm text-brand-800">Saved. Use it to sign in on any till at your store.</p> : (
        <div className="grid gap-3">
          <Field label="New PIN (4 to 6 digits)" type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={pin} onChange={(e) => setPinValue(e.target.value.replace(/\D/g, ""))} error={problem ?? fieldErr(setPin.error, "pin")} />
          <Field label="Your password, to confirm" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} error={fieldErr(setPin.error, "password")} />
          <ErrorNote error={setPin.error instanceof ApiError && setPin.error.errors.length ? null : setPin.error} />
        </div>
      )}
    </Dialog>
  );
}
