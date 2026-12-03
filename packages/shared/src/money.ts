/** All money in SmartExpiry is integer paise. 1 rupee = 100 paise. */
export type Paise = number;

const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2 });
const inrWhole = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });

/** Rupees with up to 2 decimals to paise, without float drift (1.005 → 101, not 100). */
export const rupeesToPaise = (rupees: number): Paise => Math.round(Math.round(rupees * 1000) / 10);

/** ₹1,23,456.50 with Indian lakh/crore digit grouping. */
export const formatINR = (paise: Paise): string => inr.format(paise / 100);

/** ₹1,23,457 in whole rupees, for dashboards. */
export const formatINRWhole = (paise: Paise): string => inrWhole.format(Math.round(paise / 100));

/** ₹4.20 L / ₹1.30 Cr short form for KPI tiles. */
export function formatINRShort(paise: Paise): string {
  const r = paise / 100;
  const abs = Math.abs(r);
  if (abs >= 1e7) return `₹${(r / 1e7).toFixed(2)} Cr`;
  if (abs >= 1e5) return `₹${(r / 1e5).toFixed(2)} L`;
  if (abs >= 1e3) return `₹${(r / 1e3).toFixed(1)} K`;
  return `₹${r.toFixed(0)}`;
}
