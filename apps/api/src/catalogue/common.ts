import { Injectable } from "@nestjs/common";
import type { MovementType, Tx } from "@smartexpiry/db";
import { round3, storeScope, type Permission, type TaxRateRow } from "@smartexpiry/shared";
import { AppError, Problems } from "../common/problem.js";
import { currentStaff } from "../common/context.js";

/** Postgres DATE comes back as UTC midnight. */
export const ymd = (d: Date | null | undefined): string | null => (d ? d.toISOString().slice(0, 10) : null);
export const toDate = (s: string | null | undefined): Date | null => (s ? new Date(`${s}T00:00:00Z`) : null);
export const num = (d: { toString(): string } | null | undefined): number | null => (d == null ? null : Number(d.toString()));

/** Business day in India, which is what expiry dates are printed against. */
export function todayIst(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
}
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const fieldError = (field: string, message: string) =>
  new AppError(400, "VALIDATION_FAILED", message, { errors: [{ field, message }] });

export function tenantIdOrThrow(): string {
  const p = currentStaff();
  if (!p.tenantId) throw Problems.forbidden("Choose a business first.");
  return p.tenantId;
}

/** Store ids the caller may see for `permission`, or null for all of them. */
export function scopedStores(permission: Permission): string[] | null {
  const p = currentStaff();
  const s = storeScope(p.assignments, tenantIdOrThrow(), permission);
  return s === "ALL" ? null : s;
}

export function assertStoreInScope(storeId: string, permission: Permission) {
  const scope = scopedStores(permission);
  if (scope && !scope.includes(storeId)) throw Problems.forbidden("This store isn't one of yours.");
}

export async function loadTaxRates(tx: Tx): Promise<TaxRateRow[]> {
  const rows = await tx.taxRate.findMany({ orderBy: [{ hsnCode: "asc" }, { effectiveFrom: "asc" }] });
  return rows.map((r) => ({
    hsnCode: r.hsnCode, ratePct: num(r.ratePct)!, cessPct: num(r.cessPct)!,
    effectiveFrom: ymd(r.effectiveFrom)!, effectiveTo: ymd(r.effectiveTo),
  }));
}

export interface Movement {
  tenantId: string;
  batchId: string;
  locationId: string;
  type: MovementType;
  /** Signed: positive into the location. */
  qty: number;
  refType: string;
  refId: string;
  reason?: string | null;
  actorId?: string | null;
}

/**
 * The only writer of stock levels (FR-BAT-03). Every change is one atomic level update plus
 * one ledger row in the caller's transaction. Outgoing stock is guarded in the UPDATE itself,
 * so two tills selling the last unit can't both succeed; the CHECK (qty >= 0) backs it up.
 */
@Injectable()
export class StockLedger {
  async move(tx: Tx, m: Movement) {
    const qty = round3(m.qty);
    if (qty === 0) return;
    if (qty < 0) {
      const res = await tx.stockLevel.updateMany({
        where: { batchId: m.batchId, locationId: m.locationId, qty: { gte: -qty } },
        data: { qty: { increment: qty }, version: { increment: 1 } },
      });
      if (res.count === 0) throw new AppError(409, "STOCK_INSUFFICIENT", "There isn't enough stock of this batch at this location.");
    } else {
      await tx.$executeRaw`
        INSERT INTO stock_levels (tenant_id, batch_id, location_id, qty, version, updated_at)
        VALUES (${m.tenantId}::uuid, ${m.batchId}::uuid, ${m.locationId}::uuid, ${String(qty)}::numeric, 0, now())
        ON CONFLICT (batch_id, location_id)
        DO UPDATE SET qty = stock_levels.qty + EXCLUDED.qty, version = stock_levels.version + 1, updated_at = now()`;
    }
    await tx.stockMovement.create({
      data: {
        tenantId: m.tenantId, batchId: m.batchId, locationId: m.locationId, type: m.type, qty,
        refType: m.refType, refId: m.refId, reason: m.reason ?? null, actorId: m.actorId ?? null,
      },
    });
  }
}

/** Transactional outbox (no RETURNING: tenants can write events but not read them back). */
export async function emit(tx: Tx, tenantId: string | null, topic: string, payload: Record<string, unknown>) {
  await tx.outbox.createMany({ data: [{ tenantId, topic, payload: payload as object }] });
}
