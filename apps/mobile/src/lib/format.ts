const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** 2027-03-31 → 31 Mar 2027 */
export function fmtDate(ymd: string | null | undefined): string {
  if (!ymd) return "—";
  const [y, m, d] = ymd.slice(0, 10).split("-").map(Number);
  return `${d} ${MONTHS[(m ?? 1) - 1]} ${y}`;
}

/** An ISO timestamp → 3 Dec 2026, 10:42 (device time) */
export function fmtWhen(iso: string | null | undefined): string {
  if (!iso) return "—";
  const t = new Date(iso);
  return `${t.getDate()} ${MONTHS[t.getMonth()]} ${t.getFullYear()}, ${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
}

/** 2026-11 → November 2026 */
export function fmtMonth(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, 1)).toLocaleString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
}

export function fmtQty(qty: number, uom: string): string {
  const n = Number.isInteger(qty) ? String(qty) : String(Number(qty.toFixed(3)));
  if (uom === "KG") return `${n} kg`;
  if (uom === "L") return `${n} L`;
  return qty === 1 ? "1 pc" : `${n} pcs`;
}

/** Today as YYYY-MM-DD in India, the date the server works in. */
export function todayIst(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
}
