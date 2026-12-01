/**
 * Default reminder rules from the Phase 1 SRS (FR-REM). Stored as database rows from
 * Phase 9 onward; this is the seed data and the pure scheduling function.
 */
export interface ReminderRule {
  version: number;
  label: string;
  /** Shelf-life bucket in hours: min inclusive, max exclusive (null = no upper bound). */
  minShelfHrs: number;
  maxShelfHrs: number | null;
  /** Hours before expiry to remind. The first is the main reminder. */
  offsetsHrs: number[];
}

const D = 24;
export const DEFAULT_REMINDER_RULES: ReminderRule[] = [
  { version: 1, label: "Under 1 day", minShelfHrs: 0, maxShelfHrs: 1 * D, offsetsHrs: [6] },
  { version: 1, label: "1–2 days", minShelfHrs: 1 * D, maxShelfHrs: 3 * D, offsetsHrs: [12] },
  { version: 1, label: "3–7 days", minShelfHrs: 3 * D, maxShelfHrs: 8 * D, offsetsHrs: [1 * D] },
  { version: 1, label: "8–30 days", minShelfHrs: 8 * D, maxShelfHrs: 31 * D, offsetsHrs: [3 * D, 1 * D] },
  { version: 1, label: "1–6 months", minShelfHrs: 31 * D, maxShelfHrs: 183 * D, offsetsHrs: [7 * D, 2 * D] },
  { version: 1, label: "6–12 months", minShelfHrs: 183 * D, maxShelfHrs: 366 * D, offsetsHrs: [14 * D, 3 * D] },
  { version: 1, label: "Above 12 months", minShelfHrs: 366 * D, maxShelfHrs: null, offsetsHrs: [30 * D, 7 * D] },
];

export function ruleForShelfLife(shelfHrs: number, rules = DEFAULT_REMINDER_RULES): ReminderRule {
  return rules.find((x) => shelfHrs >= x.minShelfHrs && (x.maxShelfHrs === null || shelfHrs < x.maxShelfHrs)) ?? rules[rules.length - 1]!;
}

export interface PlannedReminder {
  dueAt: Date;
  offsetHrs: number;
  /** Deterministic key; the unique constraint on it prevents duplicate reminders. */
  dedupeKey: string;
}

/** Plans reminders for one household item. Reminders already in the past are dropped. */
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
