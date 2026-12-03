/**
 * Reminder rules from the Phase 1 SRS (M8, FR-REM). From Phase 9 they are versioned rows the
 * Super Admin edits; this is version 1, the seed data, and the pure planning functions that the
 * worker, the API and the app share.
 */
export interface ReminderRule {
  version: number;
  label: string;
  /** Shelf-life bucket in hours (expiry − purchase): min inclusive, max exclusive (null = no upper bound). */
  minShelfHrs: number;
  maxShelfHrs: number | null;
  /** Hours before expiry to remind. 0 is the morning of the expiry day. */
  offsetsHrs: number[];
}

const D = 24;
export const DEFAULT_REMINDER_RULES: ReminderRule[] = [
  { version: 1, label: "Under 1 day", minShelfHrs: 0, maxShelfHrs: 1 * D, offsetsHrs: [6, 0] },
  { version: 1, label: "1–2 days", minShelfHrs: 1 * D, maxShelfHrs: 3 * D, offsetsHrs: [12, 0] },
  { version: 1, label: "3–7 days", minShelfHrs: 3 * D, maxShelfHrs: 8 * D, offsetsHrs: [1 * D, 0] },
  { version: 1, label: "8–30 days", minShelfHrs: 8 * D, maxShelfHrs: 31 * D, offsetsHrs: [3 * D, 1 * D] },
  { version: 1, label: "1–6 months", minShelfHrs: 31 * D, maxShelfHrs: 183 * D, offsetsHrs: [7 * D, 2 * D] },
  { version: 1, label: "6–12 months", minShelfHrs: 183 * D, maxShelfHrs: 366 * D, offsetsHrs: [14 * D, 3 * D] },
  { version: 1, label: "Above 12 months", minShelfHrs: 366 * D, maxShelfHrs: null, offsetsHrs: [30 * D, 7 * D] },
];

export function ruleForShelfLife(shelfHrs: number, rules = DEFAULT_REMINDER_RULES): ReminderRule {
  return rules.find((x) => shelfHrs >= x.minShelfHrs && (x.maxShelfHrs === null || shelfHrs < x.maxShelfHrs)) ?? rules[rules.length - 1]!;
}

/** Problems with a rule set a Super Admin wants to publish, or [] if it's usable. */
export function ruleSetProblems(rules: Omit<ReminderRule, "version">[]): string[] {
  const out: string[] = [];
  if (!rules.length) return ["Add at least one rule."];
  const sorted = [...rules].sort((a, b) => a.minShelfHrs - b.minShelfHrs);
  if (sorted[0]!.minShelfHrs !== 0) out.push("The first rule must start at 0 hours.");
  sorted.forEach((r, i) => {
    const next = sorted[i + 1];
    if (!r.label.trim()) out.push(`Rule ${i + 1} needs a label.`);
    if (r.maxShelfHrs !== null && r.maxShelfHrs <= r.minShelfHrs) out.push(`${r.label}: the upper bound must be above the lower one.`);
    if (next && r.maxShelfHrs !== next.minShelfHrs) out.push(`${r.label}: must end where "${next.label}" starts (no gaps or overlaps).`);
    if (!next && r.maxShelfHrs !== null) out.push(`${r.label}: the last rule must have no upper bound.`);
    if (!r.offsetsHrs.length || r.offsetsHrs.length > 4) out.push(`${r.label}: give one to four reminder times.`);
    if (r.offsetsHrs.some((h) => !Number.isInteger(h) || h < 0 || h > 365 * D)) out.push(`${r.label}: reminder times are whole hours between 0 and a year.`);
  });
  return out;
}

/* ------------------------------------------------------------------- legacy planner (wireframes) */

export interface PlannedReminder {
  dueAt: Date;
  offsetHrs: number;
  dedupeKey: string;
}

/** Hour-precise plan for one item, used by the Phase 2 wireframes. The engine uses planMemberReminders. */
export function planReminders(itemId: string, purchasedAt: Date, expiresAt: Date, now = new Date(), rules = DEFAULT_REMINDER_RULES): PlannedReminder[] {
  const shelfHrs = Math.max(0, (expiresAt.getTime() - purchasedAt.getTime()) / 3_600_000);
  const rule = ruleForShelfLife(shelfHrs, rules);
  const expiryKey = expiresAt.toISOString().slice(0, 10);
  return rule.offsetsHrs
    .map((offsetHrs) => ({
      offsetHrs,
      dueAt: new Date(expiresAt.getTime() - offsetHrs * 3_600_000),
      dedupeKey: `${itemId}:v${rule.version}:${offsetHrs}h:${expiryKey}`,
    }))
    .filter((r) => r.dueAt.getTime() > now.getTime());
}

/* ------------------------------------------------------------------- engine planner (Phase 9) */

const IST_MIN = 330;
const DAY_MS = 86_400_000;

/** "HH:MM" → minutes after midnight, or null. */
export function clockMinutes(hhmm: string | null | undefined): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm ?? "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** YYYY-MM-DD at HH:MM India time, as an instant. */
export function istInstant(ymd: string, hhmm: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!) + ((clockMinutes(hhmm) ?? 540) - IST_MIN) * 60_000);
}

/** The India date (YYYY-MM-DD) of an instant. */
export function istDate(t: Date): string {
  return new Date(t.getTime() + IST_MIN * 60_000).toISOString().slice(0, 10);
}

function addDaysYmd(ymd: string, n: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + n)).toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/** Is this instant inside the quiet hours (India time)? A window may wrap past midnight, e.g. 22:00–07:00. */
export function inQuietHours(t: Date, start: string | null | undefined, end: string | null | undefined): boolean {
  const s = clockMinutes(start), e = clockMinutes(end);
  if (s === null || e === null || s === e) return false;
  const local = new Date(t.getTime() + IST_MIN * 60_000);
  const mins = local.getUTCHours() * 60 + local.getUTCMinutes();
  return s < e ? mins >= s && mins < e : mins >= s || mins < e;
}

/** Moves an instant out of quiet hours to the moment they end. */
export function afterQuietHours(t: Date, start: string | null | undefined, end: string | null | undefined): Date {
  if (!inQuietHours(t, start, end)) return t;
  const day = istDate(t);
  const candidate = istInstant(day, end!);
  return candidate.getTime() > t.getTime() ? candidate : istInstant(addDaysYmd(day, 1), end!);
}

export interface MemberReminderPrefs {
  /** When reminders go out, India time ("09:00"). */
  remindAt: string;
  quietStart?: string | null;
  quietEnd?: string | null;
  /** The member's own "days before"; empty means the suggested schedule from the rules. */
  customDays?: number[];
}

export interface PlannedSend {
  dueAt: Date;
  /** Deterministic: item, member, rule version (or custom), days before, and the expiry it was planned for. */
  dedupeKey: string;
  daysBefore: number;
  offsetHrs: number | null;
  ruleVersion: number | null;
  kind: "SCHEDULED" | "CATCH_UP";
}

export interface PlanInput {
  itemId: string;
  customerId: string;
  /** India dates, YYYY-MM-DD. */
  purchasedOn: string;
  expiry: string;
  prefs: MemberReminderPrefs;
  rules?: ReminderRule[];
  now?: Date;
  /** A reminder for this item, member and expiry date already went out: no catch-up. */
  alreadySent?: boolean;
}

/**
 * Plans one household member's reminders for one item (FR-REM-01/02). Expiry dates have no time of
 * day, so reminders go out on a day at the member's reminder time: offsets under 24 hours mean the
 * morning of the expiry day, and two offsets landing on the same day become one reminder.
 *
 * If every planned reminder is already past but the item hasn't expired (it was added inside its
 * reminder window, say bread bought the day before its date), one catch-up reminder goes out now.
 */
export function planMemberReminders(input: PlanInput): PlannedSend[] {
  const now = input.now ?? new Date();
  const rules = input.rules ?? DEFAULT_REMINDER_RULES;
  const { prefs } = input;
  const custom = (prefs.customDays ?? []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 365);
  const shelfHrs = Math.max(0, daysBetween(input.purchasedOn, input.expiry)) * 24;
  const rule = custom.length ? null : ruleForShelfLife(shelfHrs, rules);
  const offsets = custom.length ? custom.map((d) => d * 24) : rule!.offsetsHrs;
  const time = clockMinutes(prefs.remindAt) !== null ? prefs.remindAt : "09:00";
  const tag = rule ? `v${rule.version}` : "c";

  const byDay = new Map<number, PlannedSend>();
  for (const offsetHrs of offsets) {
    const daysBefore = Math.floor(offsetHrs / 24);
    if (byDay.has(daysBefore)) continue;
    const day = addDaysYmd(input.expiry, -daysBefore);
    byDay.set(daysBefore, {
      dueAt: afterQuietHours(istInstant(day, time), prefs.quietStart, prefs.quietEnd),
      dedupeKey: `${input.itemId}:${input.customerId}:${tag}:${daysBefore}d:${input.expiry}`,
      daysBefore, offsetHrs, ruleVersion: rule?.version ?? null, kind: "SCHEDULED",
    });
  }
  const all = [...byDay.values()].sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime());
  const future = all.filter((r) => r.dueAt.getTime() > now.getTime());
  if (future.length || input.alreadySent || !all.length) return future;

  // Catch-up: inside the window (the first reminder day has come) and not yet expired.
  const today = istDate(now);
  if (input.expiry < today) return [];
  return [{
    dueAt: afterQuietHours(new Date(now.getTime() + 60_000), prefs.quietStart, prefs.quietEnd),
    dedupeKey: `${input.itemId}:${input.customerId}:catchup:${input.expiry}`,
    daysBefore: daysBetween(today, input.expiry), offsetHrs: null, ruleVersion: rule?.version ?? null, kind: "CATCH_UP",
  }];
}

/** What the reminder schedule means in words, for settings screens. */
export function describeOffsets(offsetsHrs: number[]): string {
  const days = [...new Set(offsetsHrs.map((h) => Math.floor(h / 24)))].sort((a, b) => b - a);
  return days.map((d) => (d === 0 ? "on the day" : d === 1 ? "1 day before" : `${d} days before`)).join(", ");
}

/* ------------------------------------------------------------------- message text */

export type MessageLocale = "en-IN" | "hi-IN";

export interface ReminderLine {
  name: string;
  /** Days from today to the expiry date (0 today, negative already past). */
  daysLeft: number;
}

function when(days: number, hi: boolean): string {
  if (hi) return days < 0 ? "समाप्त हो चुका" : days === 0 ? "आज" : days === 1 ? "कल" : `${days} दिन में`;
  return days < 0 ? "has expired" : days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
}

/**
 * The notification for one or more items (a daily digest groups them, FR-REM-05). Hindi for hi-IN;
 * other Indian languages fall back to English until their translations are reviewed.
 */
export function reminderMessage(locale: string, lines: ReminderLine[]): { title: string; body: string } {
  const hi = locale === "hi-IN";
  const sorted = [...lines].sort((a, b) => a.daysLeft - b.daysLeft);
  if (sorted.length === 1) {
    const l = sorted[0]!;
    if (hi) return { title: l.daysLeft < 0 ? `${l.name} की तारीख निकल चुकी है` : `${l.name} ${when(l.daysLeft, true)} एक्सपायर होगा`, body: "जल्दी इस्तेमाल करें, या इस्तेमाल हो गया तो बताएं।" };
    return {
      title: l.daysLeft < 0 ? `${l.name} has expired` : `${l.name} expires ${when(l.daysLeft, false)}`,
      body: l.daysLeft < 0 ? "Check it before use, or mark it thrown away." : "Use it soon, or tap to mark it used.",
    };
  }
  const shown = sorted.slice(0, 3).map((l) => `${l.name} (${when(l.daysLeft, hi)})`);
  const more = sorted.length - shown.length;
  if (hi) return { title: `${sorted.length} चीज़ें जल्दी इस्तेमाल करें`, body: shown.join(", ") + (more > 0 ? ` और ${more} अन्य` : "") };
  return { title: `${sorted.length} items to use soon`, body: shown.join(", ") + (more > 0 ? `, and ${more} more` : "") };
}

/** UC-08: a shop corrected the date on a batch the household bought. */
export function correctionMessage(locale: string, name: string, shop: string, newDate: string): { title: string; body: string } {
  const [y, m, d] = newDate.split("-").map(Number);
  const date = new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString(locale === "hi-IN" ? "hi-IN" : "en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  if (locale === "hi-IN") return { title: `${name} की तारीख बदली गई`, body: `${shop} ने इस बैच की एक्सपायरी ${date} कर दी है। रिमाइंडर नई तारीख से आएंगे।` };
  return { title: `New date for ${name}`, body: `${shop} corrected this batch's expiry to ${date}. Your reminders now follow the new date.` };
}

export const NOTIFICATION_KINDS = ["REMINDER", "DIGEST", "EXPIRY_CORRECTED", "INVITE", "TEST"] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];
export const NOTIFICATION_CHANNELS = ["IN_APP", "PUSH", "EMAIL"] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];
export const NOTIFICATION_STATUSES = ["QUEUED", "SENT", "DELIVERED", "FAILED", "OPENED", "SUPPRESSED"] as const;
export type NotificationStatus = (typeof NOTIFICATION_STATUSES)[number];
export const SNOOZE_OPTIONS = [["TONIGHT", "This evening"], ["TOMORROW", "Tomorrow morning"], ["TWO_DAYS", "In 2 days"]] as const;
export type SnoozeOption = (typeof SNOOZE_OPTIONS)[number][0];

/** When a snoozed reminder comes back. "This evening" is 19:00 (or in an hour, if that's later). */
export function snoozeUntil(option: SnoozeOption, prefs: MemberReminderPrefs, now = new Date()): Date {
  const today = istDate(now);
  let t: Date;
  if (option === "TONIGHT") {
    const evening = istInstant(today, "19:00");
    t = evening.getTime() > now.getTime() + 3_600_000 ? evening : new Date(now.getTime() + 3_600_000);
  } else {
    t = istInstant(addDaysYmd(today, option === "TOMORROW" ? 1 : 2), prefs.remindAt || "09:00");
  }
  return afterQuietHours(t, prefs.quietStart, prefs.quietEnd);
}
