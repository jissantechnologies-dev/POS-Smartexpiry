/**
 * Integration engine rules shared by the API and the portal (FR-INT-01..06).
 * Everything here is pure: signing and HTTP live in the API.
 */

export const IMPORT_STATUSES = ["RECEIVED", "PROCESSING", "NEEDS_MAPPING", "RETRYING", "COMPLETED", "DEAD"] as const;
export type ImportStatus = (typeof IMPORT_STATUSES)[number];
export const IMPORT_STATUS_LABEL: Record<ImportStatus, string> = {
  RECEIVED: "Received",
  PROCESSING: "Processing",
  NEEDS_MAPPING: "Needs item mapping",
  RETRYING: "Retrying",
  COMPLETED: "Imported",
  DEAD: "Failed",
};

export const DELIVERY_STATUSES = ["PENDING", "RETRYING", "DELIVERED", "DEAD"] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const WEBHOOK_EVENTS = ["import.completed", "import.failed", "batch.expiry_corrected", "ping"] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** Signed requests must be this fresh, so a captured request can't be replayed later. */
export const SIGNATURE_WINDOW_SEC = 300;
export const IMPORT_MAX_ATTEMPTS = 6;
export const WEBHOOK_MAX_ATTEMPTS = 8;

/** Import retries: 30 s, 1, 2, 4, 8 min (then the dead-letter list). */
export function importRetryDelayMs(attempt: number): number {
  return 30_000 * 2 ** Math.max(0, attempt - 1);
}

/** Webhook retries: 8 attempts spread over about 24 hours. */
const WEBHOOK_SCHEDULE_MIN = [1, 5, 15, 60, 180, 360, 720];
export function webhookRetryDelayMs(attempt: number): number {
  return WEBHOOK_SCHEDULE_MIN[Math.min(Math.max(attempt, 1), WEBHOOK_SCHEDULE_MIN.length) - 1]! * 60_000;
}

/**
 * Field mapping (FR-INT-01): lets a POS send its own field names. Keys are our names, values
 * theirs: { "externalTxnId": "billNo", "lines": "items", "lines.qty": "quantity" }.
 * Our own names still work, so a partial mapping is fine.
 */
export type FieldMapping = Record<string, string>;
const FIELD_NAME = /^[A-Za-z_][\w]{0,39}(\.[A-Za-z_][\w]{0,39})?$/;

export function fieldMappingProblem(m: unknown): string | null {
  if (typeof m !== "object" || m === null || Array.isArray(m)) return "Field mapping must be an object of our field name to yours.";
  const entries = Object.entries(m);
  if (entries.length > 60) return "Field mapping can have at most 60 entries.";
  for (const [k, v] of entries) {
    if (!FIELD_NAME.test(k)) return `"${k}" isn't a field name we use.`;
    if (typeof v !== "string" || !FIELD_NAME.test(v) || v.includes(".")) return `"${k}" must map to one of your field names (letters, digits, underscore).`;
  }
  return null;
}

function rename(obj: Record<string, unknown>, mapping: FieldMapping, prefix: string): Record<string, unknown> {
  const out: Record<string, unknown> = { ...obj };
  for (const [ours, theirs] of Object.entries(mapping)) {
    const key = prefix ? (ours.startsWith(`${prefix}.`) ? ours.slice(prefix.length + 1) : null) : (ours.includes(".") ? null : ours);
    if (!key || key === theirs || !(theirs in obj) || key in obj) continue;
    out[key] = obj[theirs];
    delete out[theirs];
  }
  return out;
}

/** Rewrites a payload from the POS's field names to ours (top level, and inside each line). */
export function applyFieldMapping(payload: unknown, mapping: FieldMapping | null | undefined): unknown {
  if (!mapping || !Object.keys(mapping).length || typeof payload !== "object" || payload === null || Array.isArray(payload)) return payload;
  const top = rename(payload as Record<string, unknown>, mapping, "");
  if (Array.isArray(top.lines)) {
    top.lines = top.lines.map((l) => (typeof l === "object" && l !== null && !Array.isArray(l) ? rename(l as Record<string, unknown>, mapping, "lines") : l));
  }
  return top;
}

/* ---------------------------------------------------------------- IP allowlist */

function ipv4ToInt(ip: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
}

/** Strips the IPv4-mapped IPv6 prefix Node reports for IPv4 clients on a dual-stack socket. */
export function normalizeIp(ip: string): string {
  const v = ip.trim().toLowerCase();
  return v.startsWith("::ffff:") && v.includes(".") ? v.slice(7) : v;
}

/** An allowlist entry: an IPv4 address or CIDR block, or an exact IPv6 address. */
export function allowlistEntryProblem(entry: string): string | null {
  const [ip, bits, ...rest] = entry.trim().split("/");
  if (rest.length || !ip) return `"${entry}" isn't an IP address or CIDR block.`;
  if (ipv4ToInt(ip) !== null) return bits === undefined || (/^\d{1,2}$/.test(bits) && Number(bits) <= 32) ? null : `"${entry}" has an invalid prefix length.`;
  if (ip.includes(":") && /^[0-9a-f:]+$/i.test(ip) && bits === undefined) return null;
  return `"${entry}" isn't an IP address or CIDR block.`;
}

/** True when the list is empty (no restriction) or the address falls in one of its entries. */
export function ipAllowed(ip: string | null | undefined, allowlist: readonly string[]): boolean {
  if (!allowlist.length) return true;
  if (!ip) return false;
  const addr = normalizeIp(ip);
  const n = ipv4ToInt(addr);
  return allowlist.some((entry) => {
    const [base, bits] = entry.trim().split("/");
    if (!base) return false;
    const b = ipv4ToInt(base);
    if (b === null || n === null) return normalizeIp(base) === addr;
    const len = bits === undefined ? 32 : Number(bits);
    const mask = len === 0 ? 0 : (~0 << (32 - len)) >>> 0;
    return ((n & mask) >>> 0) === ((b & mask) >>> 0);
  });
}

/* ---------------------------------------------------------------- items */

export interface ImportLineCodes { gtin?: string | null; itemCode?: string | null; gs1?: string | null; name?: string | null }

/**
 * The key an unknown item is queued under for manual mapping (FR-INT-04). Mapping it once
 * maps every later bill with the same item from that connection.
 */
export function externalItemKey(l: ImportLineCodes): string {
  if (l.itemCode?.trim()) return `code:${l.itemCode.trim().toUpperCase()}`.slice(0, 140);
  if (l.gtin?.trim()) return `gtin:${l.gtin.trim()}`;
  if (l.gs1?.trim()) return `gs1:${l.gs1.trim()}`.slice(0, 140);
  return `name:${(l.name ?? "").trim().toLowerCase().replace(/\s+/g, " ")}`.slice(0, 140);
}

/** API keys are shown once; afterwards the portal shows only this prefix. */
export const API_KEY_PREFIX_LEN = 12;
