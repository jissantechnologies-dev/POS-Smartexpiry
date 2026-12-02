/**
 * Subscription plans (Phase 1, section 14 "Commercial deployment model").
 * Indicative prices, excluding GST; final pricing is a business decision.
 */
export type PlanCode = "PILOT" | "CONNECT" | "RETAIL" | "ENTERPRISE";
export type OfferingCode = "INTEGRATION" | "POS" | "BOTH";
export type HostingTierCode = "PILOT" | "SHARED" | "ENTERPRISE";

export interface PlanSpec {
  code: PlanCode;
  label: string;
  storeLimit: number;
  userLimit: number;
  terminalLimit: number;
  /** Per store per month, paise, excluding GST. 0 = free or by contract. */
  pricePaise: number;
  trialDays: number | null;
}

export const PLANS: Record<PlanCode, PlanSpec> = {
  PILOT: { code: "PILOT", label: "Pilot", storeLimit: 1, userLimit: 5, terminalLimit: 2, pricePaise: 0, trialDays: 90 },
  CONNECT: { code: "CONNECT", label: "Connect", storeLimit: 5, userLimit: 25, terminalLimit: 0, pricePaise: 99_900, trialDays: null },
  RETAIL: { code: "RETAIL", label: "Retail", storeLimit: 10, userLimit: 60, terminalLimit: 20, pricePaise: 149_900, trialDays: null },
  ENTERPRISE: { code: "ENTERPRISE", label: "Enterprise", storeLimit: 50, userLimit: 500, terminalLimit: 200, pricePaise: 0, trialDays: null },
};

/** Starting plan for a new registration. */
export function planFor(offering: OfferingCode, tier: HostingTierCode): PlanSpec {
  if (tier === "PILOT") return PLANS.PILOT;
  if (tier === "ENTERPRISE") return PLANS.ENTERPRISE;
  return offering === "INTEGRATION" ? PLANS.CONNECT : PLANS.RETAIL;
}

export const TENANT_STATUS_LABEL: Record<string, string> = {
  PENDING: "Pending approval",
  TRIAL: "Trial",
  ACTIVE: "Active",
  PAST_DUE: "Past due",
  SUSPENDED: "Suspended",
  REJECTED: "Rejected",
};

/** GST state codes used in the app (subset; extend as retailers onboard). */
export const GST_STATES: [code: string, name: string][] = [
  ["01", "Jammu and Kashmir"], ["02", "Himachal Pradesh"], ["03", "Punjab"], ["04", "Chandigarh"], ["05", "Uttarakhand"],
  ["06", "Haryana"], ["07", "Delhi"], ["08", "Rajasthan"], ["09", "Uttar Pradesh"], ["10", "Bihar"], ["18", "Assam"],
  ["19", "West Bengal"], ["20", "Jharkhand"], ["21", "Odisha"], ["22", "Chhattisgarh"], ["23", "Madhya Pradesh"],
  ["24", "Gujarat"], ["27", "Maharashtra"], ["29", "Karnataka"], ["30", "Goa"], ["32", "Kerala"], ["33", "Tamil Nadu"],
  ["34", "Puducherry"], ["36", "Telangana"], ["37", "Andhra Pradesh"],
];
