/**
 * Barcodes found on Indian retail packs (Phase 1, "Where expiry dates come from").
 *
 * - EAN-13 / EAN-8 / UPC-A / GTIN-14: identify a product, never a batch or expiry.
 * - GS1 element strings (DataMatrix, GS1-128): may carry batch (AI 10) and expiry (AI 17).
 * - Restricted-circulation EAN-13 (prefix 20-29): issued by the store for loose items,
 *   often by a weighing scale with the weight or price embedded (FR-PRD-04).
 */

/* ------------------------------------------------------------------ GTIN */

/** GS1 mod-10 check digit for the digits before it. */
export function gtinCheckDigit(body: string): number {
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    const d = body.charCodeAt(body.length - 1 - i) - 48;
    sum += d * (i % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

export function isValidGtin(code: string): boolean {
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(code)) return false;
  return gtinCheckDigit(code.slice(0, -1)) === Number(code.at(-1));
}

/** Normalises EAN-8/UPC-A/EAN-13/GTIN-14 to 14 digits (FR-PRD-01), or null if invalid. */
export function normalizeGtin(code: string): string | null {
  const c = code.replace(/\s|-/g, "");
  return isValidGtin(c) ? c.padStart(14, "0") : null;
}

/** The shortest usual form for display: EAN-13 for most packs, EAN-8 when it was one. */
export function displayGtin(gtin14: string): string {
  if (gtin14.startsWith("000000")) return gtin14.slice(6);
  return gtin14.startsWith("0") ? gtin14.slice(1) : gtin14;
}

/** Store-issued codes (GS1 prefixes 20-29). Not globally unique, so never put in the product master. */
export function isRestrictedCirculation(gtin14: string): boolean {
  return /^0?2\d/.test(gtin14.replace(/^0+(?=\d{13}$)/, ""));
}

/* ------------------------------------------------------------------ GS1 element strings */

export interface Gs1Data {
  gtin?: string;
  batch?: string;
  serial?: string;
  /** YYYY-MM-DD. GS1 day "00" means the last day of the month. */
  expiry?: string;
  bestBefore?: string;
  mfgDate?: string;
  /** Net weight in kg (AI 310n). */
  netWeightKg?: number;
  count?: number;
  /** AI 392n price in the currency's minor units when the currency is implied (INR paise). */
  pricePaise?: number;
  unknown: Record<string, string>;
}

/** Fixed-length AIs (including the AI itself is not counted). Others are variable, ended by GS / FNC1. */
const FIXED: Record<string, number> = {
  "00": 18, "01": 14, "02": 14, "11": 6, "12": 6, "13": 6, "15": 6, "16": 6, "17": 6, "20": 2,
};
const VARIABLE_MAX: Record<string, number> = { "10": 20, "21": 20, "30": 8, "37": 8, "22": 20, "240": 30, "241": 30 };
const GS = "\u001d";

function gs1Date(yymmdd: string): string | undefined {
  if (!/^\d{6}$/.test(yymmdd)) return undefined;
  const yy = Number(yymmdd.slice(0, 2));
  const mm = Number(yymmdd.slice(2, 4));
  let dd = Number(yymmdd.slice(4, 6));
  if (mm < 1 || mm > 12) return undefined;
  // GS1 century rule simplified: packs made now expire within 50 years.
  const year = 2000 + yy;
  if (dd === 0) dd = new Date(Date.UTC(year, mm, 0)).getUTCDate();
  const last = new Date(Date.UTC(year, mm, 0)).getUTCDate();
  if (dd > last) return undefined;
  return `${year}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

/** AI length is fixed by its first two digits (GS1 General Specifications, section 3). */
const AI_LEN_3 = new Set(["23", "24", "25", "40", "41", "42", "43"]);
const AI_LEN_4 = new Set(["31", "32", "33", "34", "35", "36", "39", "70", "71", "72", "80", "81", "82"]);
function aiLength(s: string): number {
  const two = s.slice(0, 2);
  return AI_LEN_4.has(two) ? 4 : AI_LEN_3.has(two) ? 3 : 2;
}

/** Splits "(01)089...(17)270331(10)L4421" or the raw form with GS separators into AI → value. */
export function splitGs1(input: string): [string, string][] | null {
  const s = input.trim().replace(/^\]([CdQe])\d/, ""); // strip a symbology identifier like ]d2
  const out: [string, string][] = [];
  if (s.startsWith("(")) {
    const re = /\((\d{2,4})\)([^(]*)/g;
    let m: RegExpExecArray | null;
    let consumed = 0;
    while ((m = re.exec(s))) {
      out.push([m[1]!, m[2]!.replace(new RegExp(GS, "g"), "")]);
      consumed += m[0].length;
    }
    return consumed === s.length && out.length ? out : null;
  }
  let rest = s.replace(/^\u001d/, "");
  if (!/^\d{2}/.test(rest)) return null;
  while (rest.length) {
    const len = aiLength(rest);
    const ai = rest.slice(0, len);
    rest = rest.slice(len);
    const fixed = FIXED[ai];
    let value: string;
    if (fixed !== undefined) {
      value = rest.slice(0, fixed);
      if (value.length !== fixed) return null;
      rest = rest.slice(fixed);
    } else {
      const end = rest.indexOf(GS);
      const max = VARIABLE_MAX[ai] ?? (/^(31|39)/.test(ai) ? 15 : 30);
      value = end === -1 ? rest : rest.slice(0, end);
      if (/^3[1-6]/.test(ai)) value = value.slice(0, 6); // measures are always 6 digits
      else if (value.length > max) return null;
      rest = rest.slice(value.length);
    }
    out.push([ai, value]);
    if (rest.startsWith(GS)) rest = rest.slice(1);
  }
  return out.length ? out : null;
}

export function parseGs1(input: string): Gs1Data | null {
  const pairs = splitGs1(input);
  if (!pairs) return null;
  const d: Gs1Data = { unknown: {} };
  for (const [ai, v] of pairs) {
    if (ai === "01" || ai === "02") d.gtin = normalizeGtin(v) ?? undefined;
    else if (ai === "10") d.batch = v;
    else if (ai === "21") d.serial = v;
    else if (ai === "17") d.expiry = gs1Date(v);
    else if (ai === "15") d.bestBefore = gs1Date(v);
    else if (ai === "11") d.mfgDate = gs1Date(v);
    else if (ai === "30" || ai === "37") d.count = Number(v);
    else if (/^310\d$/.test(ai)) d.netWeightKg = Number(v) / 10 ** Number(ai[3]);
    else if (/^392\d$/.test(ai)) d.pricePaise = Math.round((Number(v) / 10 ** Number(ai[3])) * 100);
    else d.unknown[ai] = v;
  }
  if ((pairs.some(([a]) => a === "01") && !d.gtin) || (pairs.some(([a]) => a === "17") && !d.expiry)) return null;
  return d;
}

/* ------------------------------------------------------------------ weighing-scale labels */

export interface ScaleLayout {
  /** First two digits that mark the value type. */
  weightPrefix: string;
  pricePrefix: string;
  /** Digits for the store's item code (PLU), after the prefix. */
  pluDigits: number;
}

/** Common layout on Indian retail scales: 2P + 5-digit PLU + 5-digit value + check. */
export const DEFAULT_SCALE_LAYOUT: ScaleLayout = { weightPrefix: "21", pricePrefix: "22", pluDigits: 5 };

export type ScaleLabel =
  | { kind: "weight"; plu: string; weightKg: number }
  | { kind: "price"; plu: string; pricePaise: number };

export function parseScaleBarcode(code: string, layout: ScaleLayout = DEFAULT_SCALE_LAYOUT): ScaleLabel | null {
  if (!/^\d{13}$/.test(code) || !isValidGtin(code)) return null;
  const prefix = code.slice(0, 2);
  const plu = code.slice(2, 2 + layout.pluDigits);
  const value = Number(code.slice(2 + layout.pluDigits, 12));
  if (prefix === layout.weightPrefix) return { kind: "weight", plu, weightKg: value / 1000 };
  if (prefix === layout.pricePrefix) return { kind: "price", plu, pricePaise: value };
  return null;
}

/** Builds a scale label, e.g. for printing or tests. */
export function makeScaleBarcode(kind: "weight" | "price", plu: string, value: number, layout: ScaleLayout = DEFAULT_SCALE_LAYOUT): string {
  const prefix = kind === "weight" ? layout.weightPrefix : layout.pricePrefix;
  const valueDigits = 10 - layout.pluDigits;
  const v = kind === "weight" ? Math.round(value * 1000) : Math.round(value);
  const body = prefix + plu.padStart(layout.pluDigits, "0") + String(v).padStart(valueDigits, "0");
  return body + gtinCheckDigit(body);
}

/* ------------------------------------------------------------------ one entry point */

export type ScannedCode =
  | { kind: "gtin"; gtin: string }
  | { kind: "gs1"; gtin?: string; data: Gs1Data }
  | { kind: "scale"; label: ScaleLabel }
  | { kind: "store"; code: string }
  | { kind: "unknown"; code: string };

/** Classifies whatever a scanner or camera returned. */
export function classifyCode(raw: string): ScannedCode {
  const code = raw.trim();
  const scale = parseScaleBarcode(code);
  if (scale) return { kind: "scale", label: scale };
  if (/^\d{8,14}$/.test(code)) {
    const g = normalizeGtin(code);
    if (g && isRestrictedCirculation(g)) return { kind: "store", code };
    if (g) return { kind: "gtin", gtin: g };
  }
  if (code.startsWith("(") || code.includes(GS) || /^\][CdQe]\d/.test(code) || /^01\d{16}/.test(code)) {
    const data = parseGs1(code);
    if (data) return { kind: "gs1", gtin: data.gtin, data };
  }
  if (/^[A-Z0-9-]{2,20}$/i.test(code)) return { kind: "store", code: code.toUpperCase() };
  return { kind: "unknown", code };
}
