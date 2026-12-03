/**
 * Customer side (Phase 8): household inventory, family sharing, retailer consent, and reading
 * dates printed on packs. Shared by the API and the Expo app.
 */
import { daysUntil } from "./expiry.js";

/* ---------------------------------------------------------------- vocabularies */

/** Where an item's expiry date came from, in the order the system prefers them (design §11, rule 1). */
export const EXPIRY_SOURCES = ["RETAILER_BATCH", "POS_IMPORT", "GS1", "OCR_CONFIRMED", "MANUAL"] as const;
export type ExpirySource = (typeof EXPIRY_SOURCES)[number];
export const EXPIRY_SOURCE_LABEL: Record<ExpirySource, string> = {
  RETAILER_BATCH: "From the shop's batch record",
  POS_IMPORT: "From the shop's billing system",
  GS1: "Read from the pack's barcode",
  OCR_CONFIRMED: "Read from the pack, confirmed by you",
  MANUAL: "Entered by you",
};

export const ITEM_STATUSES = ["ACTIVE", "CONSUMED", "DISCARDED", "REMOVED"] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export const STORAGE_AREAS = ["FRIDGE", "FREEZER", "PANTRY", "OTHER"] as const;
export type StorageArea = (typeof STORAGE_AREAS)[number];
export const STORAGE_LABEL: Record<StorageArea, string> = { FRIDGE: "Fridge", FREEZER: "Freezer", PANTRY: "Pantry", OTHER: "Elsewhere" };

/** How a customer agreed to let a retailer link bills to their household. */
export const CONSENT_CHANNELS = ["APP", "POS_OTP", "QR"] as const;
export type ConsentChannel = (typeof CONSENT_CHANNELS)[number];
export const CONSENT_CHANNEL_LABEL: Record<ConsentChannel, string> = { APP: "In the app", POS_OTP: "At the till, with a code", QR: "Store QR code" };

/** The one purpose consent is asked for (DPDP: purpose-specific). Shown verbatim to the customer. */
export const CONSENT_PURPOSE =
  "Add what I buy at this store to my SmartExpiry household, with batch and expiry, so I get reminders. The store can see that my number is linked.";

export const HOUSEHOLD_ROLES = ["OWNER", "MEMBER"] as const;
export type HouseholdRole = (typeof HOUSEHOLD_ROLES)[number];
/** Free consumer tier (design §15). */
export const MAX_HOUSEHOLD_MEMBERS = 6;
export const INVITE_TTL_DAYS = 7;

export const ITEM_EVENT_KINDS = ["ADDED", "CONSUMED", "DISCARDED", "REMOVED", "EXPIRY_CHANGED", "MOVED", "RESTORED"] as const;
export type ItemEventKind = (typeof ITEM_EVENT_KINDS)[number];

/** Default per-member reminder offsets in days; the reminder engine (Phase 9) reads these. */
export const DEFAULT_REMIND_DAYS = [3, 1] as const;

/* ---------------------------------------------------------------- inventory grouping (FR-APP-04) */

export const INVENTORY_BUCKETS = ["needs_date", "expired", "today", "week", "later"] as const;
export type InventoryBucket = (typeof INVENTORY_BUCKETS)[number];
export const BUCKET_LABEL: Record<InventoryBucket, string> = {
  needs_date: "Needs a date", expired: "Expired", today: "Expires today", week: "This week", later: "Later",
};

export function inventoryBucket(expiry: string | null | undefined, now: Date = new Date()): InventoryBucket {
  if (!expiry) return "needs_date";
  const d = daysUntil(expiry, now);
  if (d < 0) return "expired";
  if (d === 0) return "today";
  if (d <= 7) return "week";
  return "later";
}

/** "Expired 2 days ago", "Expires today", "Expires in 5 days", "Expires 14 Mar 2027". */
export function expiryPhrase(expiry: string | null | undefined, now: Date = new Date()): string {
  if (!expiry) return "Expiry date needed";
  const d = daysUntil(expiry, now);
  if (d < -1) return `Expired ${-d} days ago`;
  if (d === -1) return "Expired yesterday";
  if (d === 0) return "Expires today";
  if (d === 1) return "Expires tomorrow";
  if (d <= 30) return `Expires in ${d} days`;
  const [y, m, day] = expiry.slice(0, 10).split("-").map(Number);
  return `Expires ${day} ${MONTHS[m! - 1]} ${y}`;
}

/** Quantity left after a partial use, never below zero, at 3 decimals. */
export function remainingQty(qty: number, used: number): number {
  return Math.max(0, Math.round((qty - used) * 1000) / 1000);
}

/* ---------------------------------------------------------------- reading printed dates (FR-APP-03) */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_RE = "JAN(?:UARY)?|FEB(?:RUARY)?|MAR(?:CH)?|APR(?:IL)?|MAY|JUNE?|JULY?|AUG(?:UST)?|SEP(?:T(?:EMBER)?)?|OCT(?:OBER)?|NOV(?:EMBER)?|DEC(?:EMBER)?";

export type DateKind = "EXPIRY" | "BEST_BEFORE" | "USE_BY" | "MFG" | "PACKED" | "UNLABELLED";

export interface PrintedDate {
  /** YYYY-MM-DD. A month-only date ("03/27") is the last day of that month. */
  date: string;
  kind: DateKind;
  /** The text it was read from, to show the customer. */
  text: string;
  monthOnly: boolean;
}

export interface ExpirySuggestion {
  /** YYYY-MM-DD */
  date: string;
  /** How sure we are; the app asks for confirmation every time regardless (never saved silently). */
  confidence: "high" | "medium" | "low";
  /** Plain-language reason, e.g. "Best before 6 months from Mfg 01/2026". */
  reason: string;
  kind: "EXPIRY" | "BEST_BEFORE" | "USE_BY" | "COMPUTED" | "GUESS";
}

export interface PackDateReading {
  dates: PrintedDate[];
  /** "Best before N months from manufacture", if printed. */
  shelfLife?: { amount: number; unit: "DAY" | "MONTH" | "YEAR"; from: "MFG" | "PACKED"; text: string };
  /** Best first. Empty when nothing usable was found. */
  suggestions: ExpirySuggestion[];
}

const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const monthIndex = (s: string) => ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"].indexOf(s.slice(0, 3)) + 1;

function year(y: string): number {
  const n = Number(y);
  return y.length === 2 ? 2000 + n : n;
}

function valid(y: number, m: number, d: number, now: Date): boolean {
  const thisYear = now.getFullYear();
  return m >= 1 && m <= 12 && d >= 1 && d <= lastDay(y, m) && y >= thisYear - 6 && y <= thisYear + 15;
}

/** OCR reads 0 as O and 1 as I or l inside numbers; fix only characters sitting between digits or separators. */
function cleanOcr(text: string): string {
  return text
    .toUpperCase()
    .replace(/[‐-―]/g, "-")
    .replace(/(?<=[\d./-])[O](?=[\d./-])|(?<=[\d])O|O(?=\d)/g, "0")
    .replace(/(?<=[\d./-])[IL|](?=[\d./-])/g, "1")
    .replace(/[ \t]+/g, " ");
}

const LABELS: [RegExp, DateKind][] = [
  [/\b(?:USE\s*BY|USE\s*BEFORE|U\/?B)\b/, "USE_BY"],
  [/\b(?:BEST\s*BEFORE|BEST\s*BY|BBE|B\.?B\.?)\b/, "BEST_BEFORE"],
  [/\b(?:EXP(?:IRY|IRES|\.)?(?:\s*DATE|\s*DT)?|EXPY|EXD)\b/, "EXPIRY"],
  [/\b(?:PKD|PACKED|PKG|PACKING|DATE\s*OF\s*PACK(?:ING|AGING)?|DOP)\b/, "PACKED"],
  [/\b(?:MFG|MFD|MFGD|MANUFACTURED|MANUFACTURING|MANUFACTURE|DATE\s*OF\s*MANUFACTURE|DOM|PROD(?:UCED)?)\b/, "MFG"],
];

/** The label closest before `at` on the same line, within 30 characters. */
function labelBefore(text: string, at: number): DateKind {
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  const window = text.slice(Math.max(lineStart, at - 30), at);
  let best: { kind: DateKind; pos: number } | null = null;
  for (const [re, kind] of LABELS) {
    const g = new RegExp(re.source, "g");
    for (let m = g.exec(window); m; m = g.exec(window)) {
      if (!best || m.index > best.pos) best = { kind, pos: m.index };
    }
  }
  return best?.kind ?? "UNLABELLED";
}

const DATE_PATTERNS: { re: RegExp; read: (m: RegExpExecArray) => [number, number, number | null] | null }[] = [
  // 2027-03-14
  { re: /\b(20\d{2})[-./](\d{1,2})[-./](\d{1,2})\b/g, read: (m) => [Number(m[1]), Number(m[2]), Number(m[3])] },
  // 14/03/2027, 14.03.27, 14-03-2027 (India: day first)
  { re: /\b(\d{1,2})\s?[-./]\s?(\d{1,2})\s?[-./]\s?(\d{4}|\d{2})\b/g, read: (m) => [year(m[3]!), Number(m[2]), Number(m[1])] },
  // 12 JAN 2027, 12-JAN-27, 12JAN27
  { re: new RegExp(`\\b(\\d{1,2})\\s?[-./ ]?\\s?(${MONTH_RE})\\.?\\s?[-./ ,']?\\s?(\\d{4}|\\d{2})\\b`, "g"), read: (m) => [year(m[3]!), monthIndex(m[2]!), Number(m[1])] },
  // JAN 2027, JAN-27, JAN'27
  { re: new RegExp(`\\b(${MONTH_RE})\\.?\\s?[-./ ,']?\\s?(\\d{4}|\\d{2})\\b`, "g"), read: (m) => [year(m[2]!), monthIndex(m[1]!), null] },
  // 03/2027, 03/27, 03.27 (month and year only). Two-digit month, so "1.25 kg" isn't January 2025.
  { re: /\b(0[1-9]|1[0-2])\s?[-./]\s?(\d{4}|\d{2})\b(?!\s?(?:KG|G|GM|L|ML|LTR)\b)/g, read: (m) => [year(m[2]!), Number(m[1]), null] },
];

/** Every date printed on the pack, with its label. Patterns run most specific first and claim their characters. */
export function findPrintedDates(raw: string, now: Date = new Date()): PrintedDate[] {
  const text = cleanOcr(raw);
  const taken: [number, number][] = [];
  const out: (PrintedDate & { at: number })[] = [];
  for (const p of DATE_PATTERNS) {
    const re = new RegExp(p.re.source, p.re.flags);
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const start = m.index;
      const end = start + m[0].length;
      if (taken.some(([a, b]) => start < b && end > a)) continue;
      // Claim the characters even if the date is impossible, so "31/02/2027" doesn't come back as "02/2027".
      taken.push([start, end]);
      const r = p.read(m);
      if (!r) continue;
      const [y, mo, d] = r;
      const day = d ?? (mo >= 1 && mo <= 12 ? lastDay(y, mo) : 0);
      if (!valid(y, mo, day, now)) continue;
      out.push({ date: iso(y, mo, day), kind: labelBefore(text, start), text: m[0].trim(), monthOnly: d === null, at: start });
    }
  }
  return out.sort((a, b) => a.at - b.at).map(({ at: _at, ...rest }) => rest);
}

function addPeriod(dateIso: string, amount: number, unit: "DAY" | "MONTH" | "YEAR"): string {
  const [y, m, d] = dateIso.split("-").map(Number) as [number, number, number];
  if (unit === "DAY") {
    const t = new Date(Date.UTC(y, m - 1, d + amount));
    return iso(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
  }
  const months = unit === "YEAR" ? amount * 12 : amount;
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  // "Best before 6 months from 31 Aug" is 28/29 Feb, not 3 Mar. A day before the same date is the usual reading.
  const nd = Math.min(d, lastDay(ny, nm));
  const t = new Date(Date.UTC(ny, nm - 1, nd - 1));
  return iso(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

const SHELF_RE = /\b(?:BEST\s*BEFORE|USE\s*(?:BY|BEFORE|WITHIN)|CONSUME\s*WITHIN|EXPIR(?:Y|ES)|SHELF\s*LIFE)\D{0,12}?(\d{1,3})\s*(DAYS?|MONTHS?|MTHS?|YEARS?|YRS?)\b(?:[^\n]{0,30}?\b(MFG|MFD|MANUFACTUR\w*|PKD|PACK\w*|PRODUCTION))?/;

/** Reads OCR text from a pack and proposes an expiry date. The customer always confirms. */
export function readPackDates(raw: string, now: Date = new Date()): PackDateReading {
  const text = cleanOcr(raw);
  const dates = findPrintedDates(raw, now);
  const suggestions: ExpirySuggestion[] = [];
  const add = (s: ExpirySuggestion) => { if (!suggestions.some((x) => x.date === s.date)) suggestions.push(s); };

  for (const kind of ["USE_BY", "EXPIRY", "BEST_BEFORE"] as const) {
    for (const d of dates.filter((x) => x.kind === kind)) {
      const label = kind === "USE_BY" ? "Use by" : kind === "EXPIRY" ? "Expiry" : "Best before";
      add({ date: d.date, confidence: "high", kind, reason: `${label} ${d.text}${d.monthOnly ? " (end of that month)" : ""}` });
    }
  }

  let shelfLife: PackDateReading["shelfLife"];
  const s = SHELF_RE.exec(text);
  if (s) {
    const u = s[2]!;
    const unit = u.startsWith("D") ? "DAY" : u.startsWith("Y") ? "YEAR" : "MONTH";
    const from = s[3] && /^(PKD|PACK)/.test(s[3]) ? "PACKED" : "MFG";
    shelfLife = { amount: Number(s[1]), unit, from, text: s[0].trim() };
    const base = dates.find((d) => d.kind === from) ?? dates.find((d) => d.kind === "MFG" || d.kind === "PACKED") ?? (dates.length === 1 && dates[0]!.kind === "UNLABELLED" ? dates[0] : undefined);
    if (base) {
      // A month-only manufacture date means the start of that month for this sum.
      const start = base.monthOnly ? `${base.date.slice(0, 8)}01` : base.date;
      const unitWord = unit === "DAY" ? "day" : unit === "MONTH" ? "month" : "year";
      add({
        date: addPeriod(start, shelfLife.amount, unit), confidence: suggestions.length ? "medium" : "high", kind: "COMPUTED",
        reason: `${shelfLife.amount} ${unitWord}${shelfLife.amount === 1 ? "" : "s"} from ${base.kind === "PACKED" ? "packing" : "manufacture"} (${base.text})`,
      });
    }
  }

  // Nothing labelled: the latest date is most likely the expiry, but say we're guessing.
  const unlabelled = dates.filter((d) => d.kind === "UNLABELLED");
  if (!suggestions.length && unlabelled.length) {
    const latest = [...unlabelled].sort((a, b) => b.date.localeCompare(a.date))[0]!;
    add({ date: latest.date, confidence: unlabelled.length > 1 ? "medium" : "low", kind: "GUESS", reason: unlabelled.length > 1 ? `Latest of ${unlabelled.length} dates on the pack` : `The only date found (${latest.text}); check it isn't the packing date` });
  }
  return { dates, shelfLife, suggestions };
}

/** Parses a date the customer typed: 14/03/2027, 14-3-27, 03/27, 2027-03-14, 14 Mar 2027. */
export function parseTypedDate(raw: string, now: Date = new Date()): string | null {
  const d = findPrintedDates(raw, now);
  return d.length === 1 ? d[0]!.date : null;
}

/* ---------------------------------------------------------------- monthly summary (FR-APP-08) */

export interface WasteSummary {
  month: string; // YYYY-MM
  consumed: { items: number; valuePaise: number };
  /** Used up within 3 days of expiry: the reminder likely saved it. */
  savedNearExpiry: { items: number; valuePaise: number };
  wasted: { items: number; valuePaise: number };
  /** Share of tracked value that was eaten rather than thrown away, 0..100, or null with nothing tracked. */
  usedPct: number | null;
}

export function usedPct(consumedPaise: number, wastedPaise: number): number | null {
  const total = consumedPaise + wastedPaise;
  return total > 0 ? Math.round((consumedPaise / total) * 100) : null;
}
