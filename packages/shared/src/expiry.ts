export type ExpiryStatus = "expired" | "today" | "soon" | "upcoming" | "unknown";

const DAY = 86_400_000;

/** Whole calendar days from `now` to `expiry`. Negative means already expired. */
export function daysUntil(expiry: Date | string, now: Date = new Date()): number {
  const e = typeof expiry === "string" ? parseLocalDate(expiry) : expiry;
  const a = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const b = Date.UTC(e.getFullYear(), e.getMonth(), e.getDate());
  return Math.round((b - a) / DAY);
}

/** "2026-12-04" as a local date (not UTC midnight, which shifts days west of IST). */
export function parseLocalDate(s: string): Date {
  const [y, m, d] = s.slice(0, 10).split("-").map(Number);
  return new Date(y!, (m ?? 1) - 1, d ?? 1);
}

export function expiryStatus(expiry: Date | string | null | undefined, now: Date = new Date(), soonDays = 7): ExpiryStatus {
  if (!expiry) return "unknown";
  const d = daysUntil(expiry, now);
  if (d < 0) return "expired";
  if (d === 0) return "today";
  if (d <= soonDays) return "soon";
  return "upcoming";
}

/** FEFO: earliest non-expired expiry first; batches without expiry go last; empty or expired batches are dropped. */
export function sortFefo<T extends { expiryDate: string | null; availableQty: number }>(batches: T[], now: Date = new Date()): T[] {
  return batches
    .filter((b) => b.availableQty > 0 && (b.expiryDate === null || daysUntil(b.expiryDate, now) >= 0))
    .sort((a, b) => {
      if (a.expiryDate === null) return 1;
      if (b.expiryDate === null) return -1;
      return a.expiryDate.localeCompare(b.expiryDate);
    });
}
