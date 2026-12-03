import { createHash } from "node:crypto";
import { parseLocalDate } from "@smartexpiry/shared";
import { requestContext, type CustomerPrincipal } from "../common/context.js";
import { AppError, Problems } from "../common/problem.js";
import { todayIst } from "../catalogue/common.js";

export function currentCustomer(): CustomerPrincipal {
  const p = requestContext.getStore()?.principal;
  if (!p || p.kind !== "customer") throw Problems.forbidden("This area is for customers.");
  return p;
}

/** "Today" for expiry purposes, as a local Date for the shared helpers. */
export const todayDate = () => parseLocalDate(todayIst());

/** Family members see each other's numbers partly: enough to recognise, not to copy. */
export const maskMobile = (m: string) => `${m.slice(3, 8)} •••${m.slice(-2)}`;

/** Consent log keeps this instead of the number, so it survives erasure (DPDP). */
export const mobileHash = (m: string) => createHash("sha256").update(m, "utf8").digest("hex");

const RAISED: Record<string, () => AppError> = {
  INVITE_NOT_FOUND: () => Problems.notFound("Invite"),
  INVITE_NOT_VALID: () => new AppError(409, "INVITE_NOT_VALID", "This invite has expired or was already answered. Ask for a new one."),
  HOUSEHOLD_FULL: () => new AppError(409, "HOUSEHOLD_FULL", "This household already has 6 members."),
  NOT_A_MEMBER: () => Problems.notFound("Household"),
  LAST_MEMBER: () => new AppError(409, "LAST_MEMBER", "You're the only member. Invite someone first, or keep the household."),
  NOT_SIGNED_IN: () => Problems.unauthenticated(),
};

/** Maps an exception raised by one of the household SQL functions to a problem response. */
export function fromRaise(e: unknown): unknown {
  const msg = String((e as Error)?.message ?? "");
  for (const [code, make] of Object.entries(RAISED)) if (msg.includes(code)) return make();
  return e;
}
