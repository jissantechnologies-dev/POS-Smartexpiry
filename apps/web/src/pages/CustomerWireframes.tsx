import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import {
  Bell, Camera, Check, ChevronLeft, ChevronRight, Home, Image as ImageIcon, Package, Plus, ScanBarcode,
  Store, Trash2, UserPlus, Users, Zap, LogOut,
} from "lucide-react";
import { daysUntil, expiryStatus, formatINR, parseLocalDate, planReminders, ruleForShelfLife } from "@smartexpiry/shared";
import { ExpiryPill, Logo, fmtDate } from "@/components/ui";
import { useHousehold } from "@/lib/queries";
import { useAuth } from "@/auth/AuthContext";
import type { HouseholdItem } from "@/mocks/data";

/**
 * Customer mobile app wireframes (Phase 2). These are React screens in phone frames
 * so the flows can be clicked through in a browser. The real app is built with
 * Expo / React Native in Phase 8 and reuses the same shared logic.
 */
export default function CustomerWireframes() {
  const { data } = useHousehold();
  const { signOut } = useAuth();
  const navigate = useNavigate();
  const [items, setItems] = useState<HouseholdItem[] | null>(null);
  const [selected, setSelected] = useState<string>("h5");
  const list = items ?? data?.items ?? [];

  const act = (id: string) => setItems(list.filter((i) => i.id !== id));

  return (
    <div className="min-h-screen bg-ink-100">
      <header className="flex items-center gap-4 bg-white border-b border-ink-200 px-4 sm:px-8 h-16">
        <Logo />
        <span className="hidden sm:inline text-sm text-ink-500">Customer app · wireframes</span>
        <div className="flex-1" />
        <button className="btn-ghost" onClick={() => { signOut(); navigate("/login"); }}><LogOut size={16} /> Sign out</button>
      </header>
      <div className="px-4 sm:px-8 py-8 max-w-[1500px] mx-auto">
        <h1 className="text-3xl font-bold">SmartExpiry for households</h1>
        <p className="mt-2 max-w-2xl text-ink-500">
          Four core screens of the Android and iOS app. Tap <b>Used</b> or <b>Discard</b> on the home screen and the item leaves the list and its reminders are cancelled.
          Tap an item to see its reminder schedule.
        </p>

        <div className="mt-8 grid gap-10 sm:grid-cols-2 xl:grid-cols-4 justify-items-center">
          <Phone caption="1 · Home: what to use first">
            <HomeScreen items={list} onAct={act} onOpen={setSelected} />
          </Phone>
          <Phone caption="2 · Scan: barcode, GS1 and date OCR">
            <ScanScreen />
          </Phone>
          <Phone caption="3 · Item: where the date came from, when we'll remind">
            <ItemScreen item={list.find((i) => i.id === selected) ?? list[0]} />
          </Phone>
          <Phone caption="4 · Family and linked stores">
            <FamilyScreen family={data?.family ?? []} />
          </Phone>
        </div>
      </div>
    </div>
  );
}

function Phone({ children, caption }: { children: ReactNode; caption: string }) {
  return (
    <figure className="w-full max-w-[330px]">
      <div className="rounded-[2.4rem] bg-ink-900 p-2.5 shadow-xl">
        <div className="relative h-[640px] overflow-hidden rounded-[1.9rem] bg-ink-50 flex flex-col">
          <div className="flex items-center justify-between px-6 pt-2.5 pb-1 text-[11px] font-semibold text-ink-900">
            <span>9:41</span><span className="h-5 w-20 rounded-full bg-ink-900" /><span>5G ▮▮▮</span>
          </div>
          {children}
        </div>
      </div>
      <figcaption className="mt-3 text-center text-sm font-medium text-ink-700">{caption}</figcaption>
    </figure>
  );
}

function TabBar({ active }: { active: "home" | "scan" | "items" | "family" }) {
  const tabs = [
    { k: "home", icon: Home, l: "Home" },
    { k: "items", icon: Package, l: "Items" },
    { k: "scan", icon: ScanBarcode, l: "Scan" },
    { k: "family", icon: Users, l: "Family" },
  ] as const;
  return (
    <nav className="mt-auto grid grid-cols-4 border-t border-ink-200 bg-white px-2 pt-2 pb-4">
      {tabs.map((t) => (
        <span key={t.k} className={`flex flex-col items-center gap-0.5 text-[10px] font-semibold ${t.k === active ? "text-brand-600" : "text-ink-400"}`}>
          <t.icon size={19} />{t.l}
        </span>
      ))}
    </nav>
  );
}

function HomeScreen({ items, onAct, onOpen }: { items: HouseholdItem[]; onAct: (id: string) => void; onOpen: (id: string) => void }) {
  const sorted = [...items].sort((a, b) => (a.expiryDate ?? "9999").localeCompare(b.expiryDate ?? "9999"));
  const today = items.filter((i) => ["today", "expired"].includes(expiryStatus(i.expiryDate))).length;
  const week = items.filter((i) => expiryStatus(i.expiryDate) === "soon").length;
  const needDate = items.filter((i) => !i.expiryDate).length;
  return (
    <>
      <div className="px-5 pt-3 pb-4 bg-brand-900 text-white">
        <div className="flex items-center justify-between">
          <div><div className="text-xs text-brand-200">Menon household</div><div className="font-display text-xl font-bold">Hi Priya</div></div>
          <Bell size={20} className="text-brand-200" />
        </div>
        <div className="mt-4 grid grid-cols-3 gap-2 text-center">
          <Stat n={today} l="Today" tone="bg-[#f2857c] text-[#3d1c19]" />
          <Stat n={week} l="This week" tone="bg-[#f0a54a] text-[#3a2a14]" />
          <Stat n={items.length} l="In stock" tone="bg-brand-700 text-white" />
        </div>
      </div>
      <div className="flex-1 overflow-y-auto overflow-x-hidden no-scrollbar px-4 py-3 grid gap-2 content-start">
        {needDate > 0 && <div className="rounded-xl bg-sky-50 text-sky-900 px-3 py-2 text-xs font-medium">{needDate} item needs an expiry date. Tap to scan the pack.</div>}
        <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-500 px-1 pt-1">Use first</div>
        {sorted.map((i) => {
          const urgent = i.expiryDate !== null && daysUntil(i.expiryDate) <= 3;
          return (
            <div key={i.id} className="rounded-xl bg-white border border-ink-200 p-3">
              <button className="w-full text-left" onClick={() => onOpen(i.id)}>
                <div className="flex items-start justify-between gap-2">
                  <span className="text-sm font-semibold leading-snug">{i.name}</span>
                  <ChevronRight size={16} className="text-ink-300 shrink-0 mt-0.5" />
                </div>
                <div className="mt-1.5 flex items-center gap-2"><ExpiryPill date={i.expiryDate} /><span className="text-[11px] text-ink-500">{i.area}</span></div>
              </button>
              {urgent && (
                <div className="mt-2.5 grid grid-cols-2 gap-2">
                  <button onClick={() => onAct(i.id)} className="flex items-center justify-center gap-1 rounded-lg bg-brand-600 text-white text-xs font-semibold py-1.5"><Check size={13} /> Used</button>
                  <button onClick={() => onAct(i.id)} className="flex items-center justify-center gap-1 rounded-lg border border-ink-200 text-xs font-semibold py-1.5 text-ink-700"><Trash2 size={13} /> Discard</button>
                </div>
              )}
            </div>
          );
        })}
        {items.length === 0 && <p className="text-center text-sm text-ink-500 py-10">Nothing left to track. Scan your next purchase.</p>}
      </div>
      <TabBar active="home" />
    </>
  );
}

function Stat({ n, l, tone }: { n: number; l: string; tone: string }) {
  return <div className={`rounded-xl py-2 ${tone}`}><div className="font-display text-xl font-bold tabular">{n}</div><div className="text-[10px] font-semibold">{l}</div></div>;
}

function ScanScreen() {
  const [stage, setStage] = useState<"gs1" | "ocr">("gs1");
  return (
    <>
      <div className="relative flex-1 bg-[#1d2420] text-white flex flex-col">
        <div className="flex items-center justify-between px-4 py-3 text-sm">
          <ChevronLeft size={20} /><span className="font-semibold">Add item</span><Zap size={18} className="text-ink-300" />
        </div>
        <div className="mx-auto mt-6 h-44 w-60 rounded-2xl border-2 border-white/80 relative grid place-items-center">
          <div className="absolute inset-x-6 top-1/2 h-0.5 bg-[#f0a54a] shadow-[0_0_12px_#f0a54a]" />
          <span className="absolute bottom-3 text-xs text-white/60">{stage === "gs1" ? "Point at barcode or DataMatrix" : "Point at the printed date"}</span>
        </div>
        <div className="mx-auto mt-4 grid grid-cols-2 gap-1 rounded-full bg-white/10 p-1 text-xs font-semibold">
          <button onClick={() => setStage("gs1")} className={`rounded-full px-3 py-1 ${stage === "gs1" ? "bg-white text-ink-900" : ""}`}>Barcode</button>
          <button onClick={() => setStage("ocr")} className={`rounded-full px-3 py-1 ${stage === "ocr" ? "bg-white text-ink-900" : ""}`}>Expiry date</button>
        </div>
        <div className="flex justify-center gap-10 mt-5 text-white/70"><ImageIcon size={22} /><span className="h-14 w-14 rounded-full border-4 border-white grid place-items-center"><Camera size={20} /></span><Plus size={22} /></div>

        <div className="mt-auto rounded-t-3xl bg-white text-ink-900 p-4">
          {stage === "gs1" ? (
            <>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-brand-600">GS1 DataMatrix read</div>
              <div className="mt-1 font-semibold">Maggi 2-Minute Masala Noodles 280 g</div>
              <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                <span className="text-ink-500">GTIN (01)</span><span className="font-mono">08901058000290</span>
                <span className="text-ink-500">Expiry (17)</span><span className="font-mono">270331 → 31 Mar 2027</span>
                <span className="text-ink-500">Batch (10)</span><span className="font-mono">L4421</span>
              </div>
              <button className="mt-3 w-full rounded-xl bg-brand-600 text-white font-semibold py-2.5 text-sm">Add to Pantry</button>
            </>
          ) : (
            <>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-soon">Date read from the pack · please check</div>
              <div className="mt-1 text-xs text-ink-500">Text found: <span className="font-mono text-ink-900">"BEST BEFORE 6 MONTHS FROM MFG · MFD 09/26"</span></div>
              <div className="mt-2 flex items-center justify-between rounded-lg bg-soon-bg px-3 py-2">
                <span className="text-sm">Calculated expiry</span><span className="font-semibold">31 Mar 2027</span>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <button className="rounded-xl border border-ink-200 font-semibold py-2.5 text-sm">Edit date</button>
                <button className="rounded-xl bg-brand-600 text-white font-semibold py-2.5 text-sm">Confirm</button>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}

function ItemScreen({ item }: { item?: HouseholdItem }) {
  if (!item) return <div className="flex-1 grid place-items-center text-sm text-ink-500">No item selected</div>;
  const exp = item.expiryDate ? parseLocalDate(item.expiryDate) : null;
  if (exp) exp.setHours(20, 0, 0, 0);
  const purchased = parseLocalDate(item.purchasedAt);
  const shelfHrs = exp ? (exp.getTime() - purchased.getTime()) / 3_600_000 : 0;
  const rule = exp ? ruleForShelfLife(shelfHrs) : null;
  const planned = exp ? planReminders(item.id, purchased, exp, new Date(0)) : [];
  return (
    <>
      <div className="flex items-center gap-2 px-4 py-3 text-sm font-semibold"><ChevronLeft size={20} /> Item</div>
      <div className="flex-1 overflow-y-auto overflow-x-hidden no-scrollbar px-4 pb-4 grid gap-3 content-start">
        <div className="rounded-2xl bg-white border border-ink-200 p-4">
          <div className="h-24 rounded-xl bg-ink-100 grid place-items-center text-ink-300"><Package size={36} /></div>
          <div className="mt-3 font-display text-lg font-bold leading-tight">{item.name}</div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2"><ExpiryPill date={item.expiryDate} />{item.price && <span className="text-xs text-ink-500">{formatINR(item.price)}</span>}</div>
        </div>
        <dl className="rounded-2xl bg-white border border-ink-200 divide-y divide-ink-200 text-sm">
          <Kv k="Expiry date" v={item.expiryDate ? fmtDate(item.expiryDate) : "Not set"} />
          <Kv k="Date source" v={item.source} />
          <Kv k="Bought" v={`${fmtDate(item.purchasedAt)}${item.store ? ` · ${item.store}` : ""}`} />
          <Kv k="Kept in" v={item.area} />
        </dl>
        <div className="rounded-2xl bg-white border border-ink-200 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">Reminders</div>
          {rule ? (
            <>
              <p className="mt-1 text-xs text-ink-500">Shelf life {Math.round(shelfHrs / 24)} days, so the "{rule.label}" rule applies.</p>
              <ul className="mt-2 grid gap-1.5">
                {planned.map((p) => {
                  const past = p.dueAt.getTime() < Date.now();
                  return (
                    <li key={p.dedupeKey} className="flex items-center justify-between text-sm">
                      <span className={past ? "text-ink-400 line-through" : ""}>{p.offsetHrs >= 24 ? `${p.offsetHrs / 24} day${p.offsetHrs > 24 ? "s" : ""} before` : `${p.offsetHrs} hours before`}</span>
                      <span className={`text-xs tabular ${past ? "text-ink-400" : "text-ink-700"}`}>{p.dueAt.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}{past ? " · sent" : ""}</span>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : (
            <p className="mt-1 text-sm text-ink-500">Add an expiry date to get reminders. We never guess a date.</p>
          )}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button className="rounded-xl bg-brand-600 text-white font-semibold py-2.5 text-sm">Mark used</button>
          <button className="rounded-xl border border-ink-200 bg-white font-semibold py-2.5 text-sm">Edit date</button>
        </div>
      </div>
      <TabBar active="items" />
    </>
  );
}

function Kv({ k, v }: { k: string; v: string }) {
  return <div className="flex justify-between gap-3 px-4 py-2"><dt className="text-ink-500">{k}</dt><dd className="font-medium text-right">{v}</dd></div>;
}

function FamilyScreen({ family }: { family: { name: string; relation: string; mobile: string }[] }) {
  const [stores, setStores] = useState([
    { name: "FreshMart · Koramangala", on: true, since: "12 Aug 2026" },
    { name: "Annapoorna Supermarket", on: true, since: "03 Oct 2026" },
    { name: "Metro Value Bazaar", on: false, since: "" },
  ]);
  return (
    <>
      <div className="px-4 py-3 font-display text-lg font-bold">Family &amp; stores</div>
      <div className="flex-1 overflow-y-auto overflow-x-hidden no-scrollbar px-4 pb-4 grid gap-3 content-start">
        <div className="rounded-2xl bg-white border border-ink-200">
          <div className="px-4 pt-3 text-[11px] font-semibold uppercase tracking-wider text-ink-500">Household members</div>
          <ul className="divide-y divide-ink-200">
            {family.map((f) => (
              <li key={f.mobile} className="flex items-center gap-3 px-4 py-2.5">
                <span className="grid h-9 w-9 place-items-center rounded-full bg-brand-100 text-brand-800 text-xs font-bold">{f.name.split(" ").map((x) => x[0]).join("")}</span>
                <span className="min-w-0"><span className="block text-sm font-semibold">{f.name}</span><span className="text-xs text-ink-500">{f.relation}</span></span>
              </li>
            ))}
          </ul>
          <button className="m-3 mt-1 w-[calc(100%-1.5rem)] flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-brand-400 text-brand-700 text-sm font-semibold py-2"><UserPlus size={15} /> Invite by mobile</button>
        </div>
        <div className="rounded-2xl bg-white border border-ink-200">
          <div className="px-4 pt-3 text-[11px] font-semibold uppercase tracking-wider text-ink-500">Stores that can add your purchases</div>
          <ul className="divide-y divide-ink-200">
            {stores.map((s, i) => (
              <li key={s.name} className="flex items-center gap-3 px-4 py-2.5">
                <Store size={18} className="text-ink-400 shrink-0" />
                <span className="min-w-0 flex-1"><span className="block text-sm font-semibold truncate">{s.name}</span><span className="text-xs text-ink-500">{s.on ? `Allowed since ${s.since}` : "Not allowed"}</span></span>
                <button role="switch" aria-checked={s.on} aria-label={`Allow ${s.name}`} onClick={() => setStores(stores.map((x, j) => (j === i ? { ...x, on: !x.on, since: x.since || "today" } : x)))}
                  className={`relative h-6 w-11 rounded-full transition-colors ${s.on ? "bg-brand-600" : "bg-ink-300"}`}>
                  <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${s.on ? "left-[22px]" : "left-0.5"}`} />
                </button>
              </li>
            ))}
          </ul>
          <p className="px-4 pb-3 text-[11px] text-ink-500">Turning a store off stops new bills from being linked. You can download or delete your data any time.</p>
        </div>
        <div className="rounded-2xl bg-brand-900 text-white p-4">
          <div className="text-xs text-brand-200">November</div>
          <div className="font-display text-xl font-bold">Saved ₹1,240 · wasted ₹180</div>
          <div className="text-xs text-brand-100 mt-1">31 items used before expiry, 3 discarded</div>
        </div>
      </div>
      <TabBar active="family" />
    </>
  );
}
