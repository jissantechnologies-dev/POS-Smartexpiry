import { Injectable } from "@nestjs/common";
import type { MovementType, Tx } from "@smartexpiry/db";
import { checkBatchDates, docNumber, financialYear, round3, storeScope, type DateCheck, type DocType, type Permission, type TaxRateRow } from "@smartexpiry/shared";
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

/** Next document number for a store, e.g. PO/KRM/26-27/00007. Atomic, so two tills never share one. */
export async function nextDocNumber(tx: Tx, tenantId: string, type: DocType, storeCode: string): Promise<string> {
  const fy = financialYear(new Date(`${todayIst()}T00:00:00`));
  const key = `${type}/${storeCode}/${fy}`;
  const [row] = await tx.$queryRaw<{ seq: number }[]>`
    INSERT INTO doc_sequences (tenant_id, key, next) VALUES (${tenantId}::uuid, ${key}, 2)
    ON CONFLICT (tenant_id, key) DO UPDATE SET next = doc_sequences.next + 1
    RETURNING next - 1 AS seq`;
  return docNumber(type, storeCode, fy, row!.seq);
}

export interface IncomingBatch {
  batchNo: string;
  mfgDate?: string | null;
  expiryDate?: string | null;
  bestBeforeDate?: string | null;
  qty: number;
  costPaise?: number | null;
  supplierId?: string | null;
}

/** Date checks for stock coming in, against the product's usual shelf life. */
export function checkIncoming(b: IncomingBatch, typicalShelfLifeDays: number | null): DateCheck {
  return checkBatchDates({ ...b, mfgDate: b.mfgDate ?? undefined, expiryDate: b.expiryDate ?? undefined, bestBeforeDate: b.bestBeforeDate ?? undefined, typicalShelfLifeDays }, new Date(`${todayIst()}T00:00:00`));
}

/**
 * The same batch number and expiry top up the existing batch; anything else is a new batch
 * (FR-BAT-01, FR-BAT-02). Doesn't move stock: the caller posts the ledger movement.
 */
export async function findOrCreateBatch(tx: Tx, tenantId: string, tenantProductId: string, b: IncomingBatch, actorId: string) {
  const batchNo = b.batchNo.trim().toUpperCase();
  const expiryDate = toDate(b.expiryDate);
  const existing = await tx.batch.findFirst({ where: { tenantProductId, batchNo, expiryDate } });
  if (existing) {
    const batch = await tx.batch.update({
      where: { id: existing.id },
      data: { receivedQty: { increment: b.qty }, supplierId: existing.supplierId ?? b.supplierId ?? null },
    });
    return { batch, merged: true };
  }
  const batch = await tx.batch.create({
    data: {
      tenantId, tenantProductId, batchNo, expiryDate, mfgDate: toDate(b.mfgDate), bestBeforeDate: toDate(b.bestBeforeDate),
      receivedQty: b.qty, costPaise: b.costPaise ?? null, supplierId: b.supplierId ?? null, createdBy: actorId,
    },
  });
  return { batch, merged: false };
}

/**
 * Turns a `groupBy({ by: [key], _count: { _all: true } })` result into id → count. Use it instead of a
 * relation `_count` in list queries: Prisma renders that as a GROUP BY over the whole child table.
 */
export function countBy<K extends string>(rows: ReadonlyArray<{ [P in K]: string | null } & { _count: { _all: number } }>, key: K): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rows) if (r[key] !== null) m.set(r[key] as string, r._count._all);
  return m;
}
