import { Body, Controller, Get, Injectable, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateNested,
} from "class-validator";
import type { Tx } from "@smartexpiry/db";
import { ADJUSTMENT_REASONS, WASTAGE_REASONS, reasonAllows, round3, type AdjustmentReason } from "@smartexpiry/shared";
import { DbService } from "../db/db.service.js";
import { AuditService } from "../common/infra.js";
import { AppError, Problems } from "../common/problem.js";
import { currentStaff } from "../common/context.js";
import { RequirePermissions } from "../auth/decorators.js";
import { StockLedger, assertStoreInScope, emit, fieldError, nextDocNumber, num, scopedStores, tenantIdOrThrow, ymd } from "../catalogue/common.js";

const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);
const lineErr = (i: number, field: string, message: string) =>
  new AppError(400, "VALIDATION_FAILED", `Line ${i + 1}: ${message}`, { errors: [{ field: `lines.${i}.${field}`, message }] });

// ------------------------------------------------------------------ DTOs

export class AdjustmentLineDto {
  @ApiProperty({ format: "uuid" }) @IsUUID() batchId: string;
  @ApiProperty({ format: "uuid" }) @IsUUID() locationId: string;
  @ApiProperty({ example: -3, description: "Signed: negative writes stock off" }) @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(-1_000_000) @Max(1_000_000) qty: number;
}
export class AdjustmentDto {
  @ApiProperty({ enum: ADJUSTMENT_REASONS }) @IsIn(ADJUSTMENT_REASONS) reason: AdjustmentReason;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(300) note?: string;
  @ApiProperty({ type: [AdjustmentLineDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => AdjustmentLineDto) lines: AdjustmentLineDto[];
}
export class AdjustmentQuery {
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() storeId?: string;
  @ApiPropertyOptional({ enum: ["ADJUSTMENT", "WASTAGE", "COUNT"] }) @IsOptional() @IsIn(["ADJUSTMENT", "WASTAGE", "COUNT"]) kind?: "ADJUSTMENT" | "WASTAGE" | "COUNT";
}

export class TransferLineDto {
  @ApiProperty({ format: "uuid" }) @IsUUID() batchId: string;
  @ApiProperty({ example: 12 }) @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001) @Max(1_000_000) qty: number;
}
export class TransferDto {
  @ApiProperty({ format: "uuid" }) @IsUUID() fromLocationId: string;
  @ApiProperty({ format: "uuid" }) @IsUUID() toLocationId: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(300) note?: string;
  @ApiProperty({ type: [TransferLineDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => TransferLineDto) lines: TransferLineDto[];
}
export class ReceiveLineDto {
  @ApiProperty({ format: "uuid" }) @IsUUID() batchId: string;
  @ApiProperty() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0) receivedQty: number;
}
export class TransferReceiveDto {
  @ApiPropertyOptional({ type: [ReceiveLineDto], description: "Omit to receive everything as dispatched" })
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => ReceiveLineDto) lines?: ReceiveLineDto[];
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(300) note?: string;
}
export class TransferQuery {
  @ApiPropertyOptional({ enum: ["DISPATCHED", "RECEIVED"] }) @IsOptional() @IsIn(["DISPATCHED", "RECEIVED"]) status?: "DISPATCHED" | "RECEIVED";
}

export class CountCreateDto {
  @ApiProperty({ format: "uuid" }) @IsUUID() locationId: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(300) note?: string;
}
export class CountLineDto {
  @ApiProperty({ format: "uuid" }) @IsUUID() batchId: string;
  @ApiProperty({ nullable: true }) @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0) @Max(1_000_000) countedQty: number | null;
}
export class CountLinesDto {
  @ApiProperty({ type: [CountLineDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => CountLineDto) lines: CountLineDto[];
}

// ------------------------------------------------------------------ helpers

/** Batch cost, else the catalogue cost: what the stock is worth on the books. */
const unitCost = (b: { costPaise: number | null; tenantProduct: { costPaise: number | null } }) => b.costPaise ?? b.tenantProduct.costPaise ?? 0;

async function stockAt(tx: Tx, batchId: string, locationId: string): Promise<number> {
  const l = await tx.stockLevel.findUnique({ where: { batchId_locationId: { batchId, locationId } } });
  return l ? num(l.qty)! : 0;
}

// ------------------------------------------------------------------ service

@Injectable()
export class StockOpsService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly ledger: StockLedger) {}

  /** Posts an adjustment document and its ledger movements. Used by adjustments, wastage and counts. */
  async postAdjustment(
    tx: Tx, tenantId: string, store: { id: string; code: string }, kind: "ADJUSTMENT" | "WASTAGE" | "COUNT", reason: AdjustmentReason,
    lines: { batchId: string; locationId: string; qty: number; unitCostPaise: number }[], note: string | null, refType = "ADJ",
  ) {
    const p = currentStaff();
    const number = await nextDocNumber(tx, tenantId, kind === "COUNT" ? "CNT" : "ADJ", store.code);
    const valuePaise = Math.round(lines.reduce((a, l) => a + l.qty * l.unitCostPaise, 0));
    const adj = await tx.stockAdjustment.create({ data: { tenantId, number, storeId: store.id, kind, reason, note, valuePaise, createdBy: p.userId } });
    await tx.stockAdjustmentLine.createMany({ data: lines.map((l) => ({ tenantId, adjustmentId: adj.id, ...l })) });
    for (const l of lines) {
      await this.ledger.move(tx, {
        tenantId, batchId: l.batchId, locationId: l.locationId, type: kind === "WASTAGE" ? "WASTAGE" : "ADJUSTMENT", qty: l.qty,
        refType, refId: adj.id, reason: note ? `${reason}: ${note}` : reason, actorId: p.userId,
      });
    }
    return { id: adj.id, number, valuePaise };
  }

  // ---------------------------------------------------------------- adjustments & wastage (FR-INV-02)

  async adjust(dto: AdjustmentDto) {
    const tenantId = tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const locations = await tx.location.findMany({ where: { id: { in: dto.lines.map((l) => l.locationId) } }, include: { store: true } });
      const storeIds = new Set(locations.map((l) => l.storeId));
      if (locations.length !== new Set(dto.lines.map((l) => l.locationId)).size) throw fieldError("lines", "Choose locations in your stores.");
      if (storeIds.size !== 1) throw fieldError("lines", "One adjustment covers one store. Split it per store.");
      const store = locations[0]!.store;
      assertStoreInScope(store.id, "stock.adjust");
      if (dto.reason === "OTHER" && !dto.note) throw fieldError("note", "Say what happened.");

      const batches = await tx.batch.findMany({ where: { id: { in: dto.lines.map((l) => l.batchId) } }, include: { tenantProduct: { include: { product: true } } } });
      const lines = dto.lines.map((l, i) => {
        const b = batches.find((x) => x.id === l.batchId);
        if (!b) throw lineErr(i, "batchId", "Batch not found.");
        if (!reasonAllows(dto.reason, l.qty)) throw lineErr(i, "qty", l.qty === 0 ? "Enter a quantity." : `${dto.reason === "FOUND" ? "Found stock adds" : "This reason removes"} stock.`);
        if (b.tenantProduct.product.uom === "PCS" && !Number.isInteger(l.qty)) throw lineErr(i, "qty", "This product is counted in whole pieces.");
        return { batchId: l.batchId, locationId: l.locationId, qty: round3(l.qty), unitCostPaise: unitCost(b) };
      });
      const kind = WASTAGE_REASONS.includes(dto.reason) ? "WASTAGE" : "ADJUSTMENT";
      const res = await this.postAdjustment(tx, tenantId, store, kind, dto.reason, lines, dto.note || null);
      await this.audit.write(tx, { tenantId, action: `stock.${kind.toLowerCase()}`, entity: "stock_adjustment", entityId: res.id, after: { ...res, reason: dto.reason, lines } });
      return { ...res, kind };
    });
  }

  async adjustments(q: AdjustmentQuery) {
    tenantIdOrThrow();
    const stores = q.storeId ? (assertStoreInScope(q.storeId, "stock.adjust"), [q.storeId]) : scopedStores("stock.adjust");
    return this.db.tx(async (tx) => {
      const rows = await tx.stockAdjustment.findMany({
        where: { ...(stores ? { storeId: { in: stores } } : {}), ...(q.kind ? { kind: q.kind } : {}) },
        include: { store: { select: { id: true, code: true } }, lines: { include: { batch: { include: { tenantProduct: { include: { product: true } } } }, location: true } } },
        orderBy: { createdAt: "desc" }, take: 200,
      });
      const users = await tx.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.createdBy))] } }, select: { id: true, name: true } });
      return rows.map((a) => ({
        id: a.id, number: a.number, kind: a.kind, reason: a.reason, note: a.note, valuePaise: a.valuePaise, createdAt: a.createdAt,
        store: a.store, by: users.find((u) => u.id === a.createdBy)?.name ?? null,
        lines: a.lines.map((l) => ({
          product: l.batch.tenantProduct.product.name, uom: l.batch.tenantProduct.product.uom, batchNo: l.batch.batchNo,
          expiryDate: ymd(l.batch.expiryDate), location: l.location.name, qty: num(l.qty), unitCostPaise: l.unitCostPaise,
        })),
      }));
    });
  }

  // ---------------------------------------------------------------- transfers (FR-INV-03)

  /** Dispatch: stock leaves the source now. Between locations of one store it arrives at once. */
  async dispatch(dto: TransferDto) {
    const p = currentStaff();
    const tenantId = tenantIdOrThrow();
    if (dto.fromLocationId === dto.toLocationId) throw fieldError("toLocationId", "Choose a different destination.");
    const batchIds = dto.lines.map((l) => l.batchId);
    if (new Set(batchIds).size !== batchIds.length) throw fieldError("lines", "List each batch once.");
    return this.db.tx(async (tx) => {
      const [from, to] = await Promise.all([
        tx.location.findUnique({ where: { id: dto.fromLocationId }, include: { store: true } }),
        tx.location.findUnique({ where: { id: dto.toLocationId }, include: { store: true } }),
      ]);
      if (!from) throw fieldError("fromLocationId", "Choose a location in one of your stores.");
      if (!to || !to.store.isActive) throw fieldError("toLocationId", "Choose an active destination.");
      assertStoreInScope(from.storeId, "transfers.manage");
      const sameStore = from.storeId === to.storeId;

      const found = await tx.batch.findMany({ where: { id: { in: batchIds } }, select: { id: true } });
      dto.lines.forEach((l, i) => { if (!found.some((b) => b.id === l.batchId)) throw lineErr(i, "batchId", "Batch not found."); });
      const number = await nextDocNumber(tx, tenantId, "TRF", from.store.code);
      const t = await tx.stockTransfer.create({
        data: {
          tenantId, number, fromStoreId: from.storeId, fromLocationId: from.id, toStoreId: to.storeId, toLocationId: to.id, note: dto.note || null,
          dispatchedBy: p.userId, status: sameStore ? "RECEIVED" : "DISPATCHED",
          ...(sameStore ? { receivedBy: p.userId, receivedAt: new Date() } : {}),
        },
      });
      await tx.stockTransferLine.createMany({ data: dto.lines.map((l) => ({ tenantId, transferId: t.id, batchId: l.batchId, qty: l.qty, receivedQty: sameStore ? l.qty : null })) });
      for (const l of dto.lines) {
        await this.ledger.move(tx, { tenantId, batchId: l.batchId, locationId: from.id, type: "TRANSFER_OUT", qty: -l.qty, refType: "TRF", refId: t.id, actorId: p.userId });
        if (sameStore) await this.ledger.move(tx, { tenantId, batchId: l.batchId, locationId: to.id, type: "TRANSFER_IN", qty: l.qty, refType: "TRF", refId: t.id, actorId: p.userId });
      }
      await this.audit.write(tx, { tenantId, action: "transfer.dispatch", entity: "stock_transfer", entityId: t.id, after: { number, from: from.id, to: to.id, lines: dto.lines } });
      if (!sameStore) await emit(tx, tenantId, "transfer.dispatched", { transferId: t.id, number, toStoreId: to.storeId });
      return { id: t.id, number, status: t.status };
    });
  }

  /** Receive at the destination. Anything short is recorded as lost in transit. */
  async receiveTransfer(id: string, dto: TransferReceiveDto) {
    const p = currentStaff();
    const tenantId = tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const t = await tx.stockTransfer.findUnique({ where: { id }, include: { lines: true } });
      if (!t) throw Problems.notFound("Transfer");
      assertStoreInScope(t.toStoreId, "transfers.manage");
      if (t.status !== "DISPATCHED") throw new AppError(409, "TRANSFER_RECEIVED", "This transfer has already been received.");
      const claimed = await tx.stockTransfer.updateMany({ where: { id, status: "DISPATCHED" }, data: { status: "RECEIVED", receivedBy: p.userId, receivedAt: new Date() } });
      if (claimed.count === 0) throw new AppError(409, "TRANSFER_RECEIVED", "This transfer has already been received.");

      const shortages: { batchId: string; sent: number; received: number }[] = [];
      for (const line of t.lines) {
        const sent = num(line.qty)!;
        const given = dto.lines?.find((l) => l.batchId === line.batchId);
        const received = given ? round3(given.receivedQty) : sent;
        if (received > sent) throw fieldError("lines", "You can't receive more than was sent.");
        await tx.stockTransferLine.update({ where: { id: line.id }, data: { receivedQty: received } });
        if (received > 0) await this.ledger.move(tx, { tenantId, batchId: line.batchId, locationId: t.toLocationId, type: "TRANSFER_IN", qty: received, refType: "TRF", refId: t.id, actorId: p.userId });
        if (received < sent) shortages.push({ batchId: line.batchId, sent, received });
      }
      await this.audit.write(tx, { tenantId, action: "transfer.receive", entity: "stock_transfer", entityId: id, after: { shortages, note: dto.note ?? null } });
      return { id, status: "RECEIVED", shortages };
    });
  }

  async transfers(q: TransferQuery) {
    tenantIdOrThrow();
    const stores = scopedStores("transfers.manage");
    return this.db.tx(async (tx) => {
      const rows = await tx.stockTransfer.findMany({
        where: { ...(stores ? { OR: [{ fromStoreId: { in: stores } }, { toStoreId: { in: stores } }] } : {}), ...(q.status ? { status: q.status } : {}) },
        include: {
          fromStore: { select: { id: true, code: true } }, toStore: { select: { id: true, code: true } }, fromLocation: true, toLocation: true,
          lines: { include: { batch: { include: { tenantProduct: { include: { product: true } } } } } },
        },
        orderBy: { dispatchedAt: "desc" }, take: 200,
      });
      return rows.map((t) => ({
        id: t.id, number: t.number, status: t.status, note: t.note, dispatchedAt: t.dispatchedAt, receivedAt: t.receivedAt,
        from: { store: t.fromStore, location: t.fromLocation.name }, to: { store: t.toStore, location: t.toLocation.name },
        canReceive: t.status === "DISPATCHED" && (!stores || stores.includes(t.toStoreId)),
        lines: t.lines.map((l) => ({
          batchId: l.batchId, product: l.batch.tenantProduct.product.name, uom: l.batch.tenantProduct.product.uom, batchNo: l.batch.batchNo,
          expiryDate: ymd(l.batch.expiryDate), qty: num(l.qty), receivedQty: num(l.receivedQty),
        })),
      }));
    });
  }

  // ---------------------------------------------------------------- cycle counts (FR-INV-04)

  /** Snapshots every stocked batch at the location as the expected quantity. */
  async startCount(dto: CountCreateDto) {
    const p = currentStaff();
    const tenantId = tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const location = await tx.location.findUnique({ where: { id: dto.locationId }, include: { store: true } });
      if (!location) throw fieldError("locationId", "Choose a location in one of your stores.");
      assertStoreInScope(location.storeId, "counts.manage");
      if (await tx.stockCount.findFirst({ where: { locationId: location.id, status: "OPEN" }, select: { id: true } })) {
        throw new AppError(409, "COUNT_OPEN", "A count is already open for this location. Finish or cancel it first.");
      }
      const levels = await tx.stockLevel.findMany({ where: { locationId: location.id, qty: { gt: 0 } } });
      const number = await nextDocNumber(tx, tenantId, "CNT", location.store.code);
      const c = await tx.stockCount.create({ data: { tenantId, number, storeId: location.storeId, locationId: location.id, note: dto.note || null, startedBy: p.userId } });
      await tx.stockCountLine.createMany({ data: levels.map((l) => ({ tenantId, countId: c.id, batchId: l.batchId, expectedQty: l.qty })) });
      await this.audit.write(tx, { tenantId, action: "count.start", entity: "stock_count", entityId: c.id, after: { number, locationId: location.id, lines: levels.length } });
      return { id: c.id, number, lines: levels.length };
    });
  }

  async counts() {
    tenantIdOrThrow();
    const stores = scopedStores("counts.manage");
    return this.db.tx(async (tx) => {
      const rows = await tx.stockCount.findMany({
        where: stores ? { storeId: { in: stores } } : {},
        include: { store: { select: { id: true, code: true } }, location: true, _count: { select: { lines: true } }, lines: { select: { countedQty: true } } },
        orderBy: { startedAt: "desc" }, take: 100,
      });
      return rows.map(({ lines, _count, ...c }) => ({
        id: c.id, number: c.number, status: c.status, note: c.note, startedAt: c.startedAt, postedAt: c.postedAt, store: c.store, location: c.location.name,
        lines: _count.lines, counted: lines.filter((l) => l.countedQty !== null).length,
      }));
    });
  }

  async getCount(id: string) {
    tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const c = await tx.stockCount.findUnique({
        where: { id },
        include: { store: { select: { id: true, code: true, name: true } }, location: true, lines: { include: { batch: { include: { tenantProduct: { include: { product: true } } } } } } },
      });
      if (!c) throw Problems.notFound("Count");
      const stores = scopedStores("counts.manage");
      if (stores && !stores.includes(c.storeId)) throw Problems.notFound("Count");
      return {
        id: c.id, number: c.number, status: c.status, note: c.note, startedAt: c.startedAt, postedAt: c.postedAt, store: c.store,
        location: { id: c.locationId, name: c.location.name },
        lines: c.lines
          .map((l) => ({
            batchId: l.batchId, product: l.batch.tenantProduct.product.name, uom: l.batch.tenantProduct.product.uom, gtin: l.batch.tenantProduct.product.gtin,
            batchNo: l.batch.batchNo, expiryDate: ymd(l.batch.expiryDate), expectedQty: num(l.expectedQty), countedQty: num(l.countedQty),
          }))
          .sort((a, b) => a.product.localeCompare(b.product) || a.batchNo.localeCompare(b.batchNo)),
      };
    });
  }

  /** Records counted quantities. A batch found that wasn't expected here is added with expected 0. */
  async recordCount(id: string, dto: CountLinesDto) {
    tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const c = await tx.stockCount.findUnique({ where: { id } });
      if (!c) throw Problems.notFound("Count");
      assertStoreInScope(c.storeId, "counts.manage");
      if (c.status !== "OPEN") throw new AppError(409, "COUNT_CLOSED", "This count is closed.");
      for (const [i, l] of dto.lines.entries()) {
        const b = await tx.batch.findUnique({ where: { id: l.batchId }, include: { tenantProduct: { include: { product: true } } } });
        if (!b) throw lineErr(i, "batchId", "Batch not found.");
        if (l.countedQty != null && b.tenantProduct.product.uom === "PCS" && !Number.isInteger(l.countedQty)) throw lineErr(i, "countedQty", "Count whole pieces.");
        await tx.stockCountLine.upsert({
          where: { countId_batchId: { countId: id, batchId: l.batchId } },
          update: { countedQty: l.countedQty },
          create: { tenantId: c.tenantId, countId: id, batchId: l.batchId, expectedQty: 0, countedQty: l.countedQty },
        });
      }
      return { id };
    });
  }

  /**
   * Posts the variance (counted minus expected at the start) as one COUNT adjustment.
   * Sales during the count still count: the variance is applied to the current quantity,
   * never taking it below zero. Uncounted lines are left alone.
   */
  async postCount(id: string) {
    const p = currentStaff();
    const tenantId = tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const c = await tx.stockCount.findUnique({ where: { id }, include: { store: true, lines: { include: { batch: { include: { tenantProduct: true } } } } } });
      if (!c) throw Problems.notFound("Count");
      assertStoreInScope(c.storeId, "counts.manage");
      const claimed = await tx.stockCount.updateMany({ where: { id, status: "OPEN" }, data: { status: "POSTED", postedBy: p.userId, postedAt: new Date() } });
      if (claimed.count === 0) throw new AppError(409, "COUNT_CLOSED", "This count is closed.");
      const lines: { batchId: string; locationId: string; qty: number; unitCostPaise: number }[] = [];
      for (const l of c.lines) {
        if (l.countedQty === null) continue;
        let delta = round3(num(l.countedQty)! - num(l.expectedQty)!);
        if (delta === 0) continue;
        if (delta < 0) delta = -Math.min(-delta, await stockAt(tx, l.batchId, c.locationId));
        if (delta !== 0) lines.push({ batchId: l.batchId, locationId: c.locationId, qty: delta, unitCostPaise: unitCost(l.batch) });
      }
      const adj = lines.length ? await this.postAdjustment(tx, tenantId, c.store, "COUNT", "COUNT_VARIANCE", lines, c.number, "CNT") : null;
      if (adj) await tx.stockCount.update({ where: { id }, data: { adjustmentId: adj.id } });
      await this.audit.write(tx, { tenantId, action: "count.post", entity: "stock_count", entityId: id, after: { variances: lines.length, valuePaise: adj?.valuePaise ?? 0 } });
      return { id, status: "POSTED", variances: lines.length, valuePaise: adj?.valuePaise ?? 0, adjustmentNumber: adj?.number ?? null };
    });
  }

  async cancelCount(id: string) {
    const tenantId = tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const c = await tx.stockCount.findUnique({ where: { id } });
      if (!c) throw Problems.notFound("Count");
      assertStoreInScope(c.storeId, "counts.manage");
      const res = await tx.stockCount.updateMany({ where: { id, status: "OPEN" }, data: { status: "CANCELLED" } });
      if (res.count === 0) throw new AppError(409, "COUNT_CLOSED", "This count is closed.");
      await this.audit.write(tx, { tenantId, action: "count.cancel", entity: "stock_count", entityId: id });
      return { id, status: "CANCELLED" };
    });
  }

  // ---------------------------------------------------------------- stock on hand

  /** Batch-by-location stock for the inventory screen. */
  async onHand(storeId?: string, q?: string) {
    tenantIdOrThrow();
    const stores = storeId ? (assertStoreInScope(storeId, "stock.read"), [storeId]) : scopedStores("stock.read");
    return this.db.tx(async (tx) => {
      const rows = await tx.stockLevel.findMany({
        where: {
          qty: { gt: 0 }, ...(stores ? { location: { storeId: { in: stores } } } : {}),
          ...(q ? { batch: { tenantProduct: { product: { name: { contains: q, mode: "insensitive" } } } } } : {}),
        },
        include: { batch: { include: { tenantProduct: { include: { product: true } } } }, location: { include: { store: { select: { id: true, code: true } } } } },
        take: 1000,
      });
      return rows
        .map((r) => ({
          batchId: r.batchId, locationId: r.locationId, qty: num(r.qty), product: r.batch.tenantProduct.product.name, uom: r.batch.tenantProduct.product.uom,
          listingId: r.batch.tenantProductId, batchNo: r.batch.batchNo, expiryDate: ymd(r.batch.expiryDate), unitCostPaise: unitCost(r.batch),
          store: r.location.store, location: { id: r.locationId, name: r.location.name, kind: r.location.kind },
        }))
        .sort((a, b) => a.product.localeCompare(b.product) || (a.expiryDate ?? "9").localeCompare(b.expiryDate ?? "9") || a.store.code.localeCompare(b.store.code));
    });
  }
}

// ------------------------------------------------------------------ controller

export class OnHandQuery {
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() storeId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) q?: string;
}

@ApiTags("inventory")
@ApiBearerAuth()
@Controller()
export class StockOpsController {
  constructor(private readonly svc: StockOpsService) {}

  @Get("stock/on-hand") @RequirePermissions("stock.read")
  @ApiOperation({ summary: "Stock by batch and location" })
  onHand(@Query() q: OnHandQuery) { return this.svc.onHand(q.storeId, q.q); }

  @Post("stock-adjustments") @RequirePermissions("stock.adjust")
  @ApiOperation({ summary: "Adjust or write off stock with a reason (expired and damaged are wastage), valued at batch cost" })
  adjust(@Body() dto: AdjustmentDto) { return this.svc.adjust(dto); }

  @Get("stock-adjustments") @RequirePermissions("stock.adjust")
  adjustments(@Query() q: AdjustmentQuery) { return this.svc.adjustments(q); }

  @Post("transfers") @RequirePermissions("transfers.manage")
  @ApiOperation({ summary: "Dispatch stock to another location or store" })
  dispatch(@Body() dto: TransferDto) { return this.svc.dispatch(dto); }

  @Get("transfers") @RequirePermissions("transfers.manage")
  transfers(@Query() q: TransferQuery) { return this.svc.transfers(q); }

  @Post("transfers/:id/receive") @RequirePermissions("transfers.manage")
  @ApiOperation({ summary: "Receive a transfer at the destination store; shortfalls are recorded" })
  receive(@Param("id", ParseUUIDPipe) id: string, @Body() dto: TransferReceiveDto) { return this.svc.receiveTransfer(id, dto); }

  @Post("counts") @RequirePermissions("counts.manage")
  @ApiOperation({ summary: "Start a cycle count of one location" })
  startCount(@Body() dto: CountCreateDto) { return this.svc.startCount(dto); }

  @Get("counts") @RequirePermissions("counts.manage")
  counts() { return this.svc.counts(); }

  @Get("counts/:id") @RequirePermissions("counts.manage")
  getCount(@Param("id", ParseUUIDPipe) id: string) { return this.svc.getCount(id); }

  @Patch("counts/:id/lines") @RequirePermissions("counts.manage")
  record(@Param("id", ParseUUIDPipe) id: string, @Body() dto: CountLinesDto) { return this.svc.recordCount(id, dto); }

  @Post("counts/:id/post") @RequirePermissions("counts.manage")
  @ApiOperation({ summary: "Post the variance as a count adjustment" })
  post(@Param("id", ParseUUIDPipe) id: string) { return this.svc.postCount(id); }

  @Post("counts/:id/cancel") @RequirePermissions("counts.manage")
  cancel(@Param("id", ParseUUIDPipe) id: string) { return this.svc.cancelCount(id); }
}
