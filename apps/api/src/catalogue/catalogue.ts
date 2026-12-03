import { Body, Controller, Get, Injectable, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize, IsArray, IsBoolean, IsInt, IsISO8601, IsNumber, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min,
} from "class-validator";
import type { Prisma, Tx } from "@smartexpiry/db";
import { checkBatchDates, expiryBucket, planFefo, resolveTaxRate, type TaxRateRow } from "@smartexpiry/shared";
import { DbService } from "../db/db.service.js";
import { ReminderPlanner } from "../notify/planner.js";
import { AuditService } from "../common/infra.js";
import { AppError, Problems } from "../common/problem.js";
import { currentStaff } from "../common/context.js";
import { RequirePermissions } from "../auth/decorators.js";
import {
  StockLedger, addDays, assertStoreInScope, emit, fieldError, loadTaxRates, num, scopedStores, tenantIdOrThrow, toDate, todayIst, ymd,
} from "./common.js";
import { serializeProduct } from "./products.js";
import { WebhooksService } from "../integrations/webhooks.js";

const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

// ------------------------------------------------------------------ DTOs

export class ListingCreateDto {
  @ApiProperty({ format: "uuid" }) @IsUUID() productId: string;
  @ApiPropertyOptional({ example: "MILK-500" }) @IsOptional() @Transform(trim) @Matches(/^[A-Z0-9-]{1,20}$/i, { message: "Use up to 20 letters, digits or dashes." }) sku?: string;
  @ApiPropertyOptional({ example: "00176", description: "Scale PLU for loose items" }) @IsOptional() @Matches(/^\d{1,6}$/, { message: "A PLU is up to 6 digits." }) plu?: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @MaxLength(30, { each: true }) aliases?: string[];
  @ApiPropertyOptional({ example: 2800 }) @IsOptional() @IsInt() @Min(0) mrpPaise?: number;
  @ApiProperty({ example: 2800 }) @IsInt() @Min(0) sellPaise: number;
  @ApiPropertyOptional({ example: 2500 }) @IsOptional() @IsInt() @Min(0) costPaise?: number;
  @ApiPropertyOptional({ description: "Overrides the HSN rate. Use only on a CA's advice." }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100) gstOverridePct?: number;
  @ApiPropertyOptional({ example: 20 }) @IsOptional() @IsNumber({ maxDecimalPlaces: 3 }) @Min(0) reorderLevel?: number;
}

export class ListingUpdateDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @Matches(/^[A-Z0-9-]{1,20}$/i, { message: "Use up to 20 letters, digits or dashes." }) sku?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^\d{1,6}$/, { message: "A PLU is up to 6 digits." }) plu?: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @MaxLength(30, { each: true }) aliases?: string[];
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) mrpPaise?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) sellPaise?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) costPaise?: number;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100) gstOverridePct?: number | null;
  @ApiPropertyOptional() @IsOptional() @IsNumber({ maxDecimalPlaces: 3 }) @Min(0) reorderLevel?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}

export class CatalogueQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) q?: string;
  @ApiPropertyOptional({ format: "uuid", description: "Stock for one store; default all stores you can see" }) @IsOptional() @IsUUID() storeId?: string;
}

export class BatchCreateDto {
  @ApiProperty({ example: "L4421" }) @Transform(trim) @IsString() @Length(1, 40) batchNo: string;
  @ApiPropertyOptional({ example: "2026-11-30" }) @IsOptional() @IsISO8601({ strict: true }) @Matches(ISO_DAY) mfgDate?: string;
  @ApiPropertyOptional({ example: "2027-03-31" }) @IsOptional() @IsISO8601({ strict: true }) @Matches(ISO_DAY) expiryDate?: string;
  @ApiPropertyOptional() @IsOptional() @IsISO8601({ strict: true }) @Matches(ISO_DAY) bestBeforeDate?: string;
  @ApiPropertyOptional({ example: 2500 }) @IsOptional() @IsInt() @Min(0) costPaise?: number;
  @ApiProperty({ format: "uuid", description: "Where the stock is" }) @IsUUID() locationId: string;
  @ApiProperty({ example: 24 }) @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001) @Max(1_000_000) qty: number;
  @ApiPropertyOptional({ description: "Save despite date warnings (e.g. unusual shelf life)" }) @IsOptional() @IsBoolean() acknowledgeWarnings?: boolean;
}

export class ExpiryCorrectionDto {
  @ApiProperty({ example: "2027-03-31" }) @IsISO8601({ strict: true }) @Matches(ISO_DAY) expiryDate: string;
  @ApiProperty({ example: "Typed 03/12 as March instead of 3 December" }) @Transform(trim) @IsString() @Length(5, 200, { message: "Give a reason of at least 5 characters." }) reason: string;
}

export class ExpiringQuery {
  @ApiPropertyOptional({ default: 30 }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(365) withinDays?: number;
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() storeId?: string;
}

export class FefoQuery {
  @ApiProperty({ format: "uuid" }) @IsUUID() tenantProductId: string;
  @ApiProperty({ format: "uuid" }) @IsUUID() storeId: string;
  @ApiProperty({ example: 2 }) @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001) qty: number;
}

export class MovementsQuery {
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() batchId?: string;
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() tenantProductId?: string;
}

// ------------------------------------------------------------------ helpers

function gstFor(rates: TaxRateRow[], hsn: string | null, override: { toString(): string } | null, today: string) {
  if (override != null) return { ratePct: num(override)!, cessPct: 0, source: "override" as const };
  const r = hsn ? resolveTaxRate(rates, hsn, today) : null;
  return r ? { ratePct: r.ratePct, cessPct: r.cessPct, source: "hsn" as const, hsnCode: r.hsnCode } : null;
}

function checkPrices(mrp: number | null | undefined, sell: number | null | undefined) {
  if (mrp != null && sell != null && sell > mrp) throw fieldError("sellPaise", "Selling price can't be above MRP (Legal Metrology rules).");
}

const locationScope = (stores: string[] | null): Prisma.LocationWhereInput => (stores ? { storeId: { in: stores } } : {});

// ------------------------------------------------------------------ service

@Injectable()
export class CatalogueService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly ledger: StockLedger, private readonly webhooks: WebhooksService, private readonly planner: ReminderPlanner) {}

  private storeFilter(storeId: string | undefined, permission: "stock.read" | "batches.manage" = "stock.read"): string[] | null {
    if (storeId) { assertStoreInScope(storeId, permission); return [storeId]; }
    return scopedStores(permission);
  }

  async list(q: CatalogueQuery) {
    tenantIdOrThrow();
    const stores = this.storeFilter(q.storeId);
    const today = todayIst();
    const text = q.q?.trim();
    return this.db.tx(async (tx) => {
      const rates = await loadTaxRates(tx);
      const rows = await tx.tenantProduct.findMany({
        where: text ? {
          OR: [
            { product: { name: { contains: text, mode: "insensitive" } } }, { product: { brand: { contains: text, mode: "insensitive" } } },
            { product: { gtin: { contains: text } } }, { sku: { equals: text, mode: "insensitive" } }, { plu: text },
          ],
        } : {},
        include: {
          product: true,
          batches: { include: { stock: { where: { qty: { gt: 0 }, location: locationScope(stores) } } } },
        },
        orderBy: [{ isActive: "desc" }, { product: { name: "asc" } }],
        take: 500,
      });
      return rows.map(({ batches, product, ...l }) => {
        const live = batches
          .map((b) => ({ expiry: ymd(b.expiryDate), qty: b.stock.reduce((a, s) => a + num(s.qty)!, 0) }))
          .filter((b) => b.qty > 0);
        const sellable = live.filter((b) => !b.expiry || b.expiry >= today);
        const stock = Math.round(sellable.reduce((a, b) => a + b.qty, 0) * 1000) / 1000;
        const expiredQty = Math.round(live.filter((b) => b.expiry && b.expiry < today).reduce((a, b) => a + b.qty, 0) * 1000) / 1000;
        const nearest = sellable.map((b) => b.expiry).filter((e): e is string => !!e).sort()[0] ?? null;
        const reorder = num(l.reorderLevel);
        return {
          id: l.id, product: serializeProduct(product), sku: l.sku, plu: l.plu, aliases: l.aliases,
          mrpPaise: l.mrpPaise, sellPaise: l.sellPaise, costPaise: l.costPaise, reorderLevel: reorder, isActive: l.isActive,
          gst: gstFor(rates, product.hsnCode, l.gstOverridePct, today),
          stock, expiredQty, batches: live.length, nearestExpiry: nearest, nearestBucket: expiryBucket(nearest, new Date(`${today}T00:00:00`)),
          lowStock: reorder != null && stock <= reorder,
        };
      });
    });
  }

  async detail(id: string) {
    tenantIdOrThrow();
    const stores = scopedStores("stock.read");
    const today = todayIst();
    return this.db.tx(async (tx) => {
      const l = await tx.tenantProduct.findUnique({
        where: { id },
        include: {
          product: true,
          batches: {
            orderBy: [{ expiryDate: { sort: "asc", nulls: "last" } }, { batchNo: "asc" }],
            include: { stock: { where: { location: locationScope(stores) }, include: { location: { include: { store: { select: { id: true, code: true, name: true } } } } } } },
          },
        },
      });
      if (!l) throw Problems.notFound("Catalogue item");
      const rates = await loadTaxRates(tx);
      const now = new Date(`${today}T00:00:00`);
      return {
        id: l.id, product: serializeProduct(l.product), sku: l.sku, plu: l.plu, aliases: l.aliases,
        mrpPaise: l.mrpPaise, sellPaise: l.sellPaise, costPaise: l.costPaise, gstOverridePct: num(l.gstOverridePct),
        reorderLevel: num(l.reorderLevel), isActive: l.isActive, createdAt: l.createdAt, updatedAt: l.updatedAt,
        gst: gstFor(rates, l.product.hsnCode, l.gstOverridePct, today),
        batches: l.batches.map((b) => {
          const expiry = ymd(b.expiryDate);
          const stock = b.stock.map((s) => ({
            locationId: s.locationId, location: s.location.name, kind: s.location.kind, store: s.location.store, qty: num(s.qty)!,
          }));
          return {
            id: b.id, batchNo: b.batchNo, mfgDate: ymd(b.mfgDate), expiryDate: expiry, bestBeforeDate: ymd(b.bestBeforeDate),
            receivedQty: num(b.receivedQty), costPaise: b.costPaise, createdAt: b.createdAt,
            bucket: expiryBucket(expiry, now), qty: Math.round(stock.reduce((a, s) => a + s.qty, 0) * 1000) / 1000, stock,
          };
        }),
      };
    });
  }

  async create(dto: ListingCreateDto) {
    const tenantId = tenantIdOrThrow();
    checkPrices(dto.mrpPaise, dto.sellPaise);
    return this.db.tx(async (tx) => {
      const product = await tx.product.findFirst({ where: { id: dto.productId, OR: [{ isVerified: true }, { createdByTenantId: tenantId }] } });
      if (!product) throw fieldError("productId", "Choose a product from the master list.");
      if (await tx.tenantProduct.findFirst({ where: { productId: dto.productId }, select: { id: true } })) {
        throw new AppError(409, "ALREADY_LISTED", "This product is already in your catalogue.");
      }
      if (product.uom !== "PCS" && !dto.plu) throw fieldError("plu", "Loose items sold by weight need a scale PLU.");
      const listing = await tx.tenantProduct.create({
        data: {
          tenantId, productId: dto.productId, sku: dto.sku?.toUpperCase() || null, plu: dto.plu?.padStart(5, "0") ?? null,
          aliases: (dto.aliases ?? []).map((a) => a.trim().toUpperCase()).filter(Boolean),
          mrpPaise: dto.mrpPaise ?? null, sellPaise: dto.sellPaise, costPaise: dto.costPaise ?? null,
          gstOverridePct: dto.gstOverridePct ?? null, reorderLevel: dto.reorderLevel ?? null,
        },
      });
      await this.audit.write(tx, { tenantId, action: "catalogue.create", entity: "tenant_product", entityId: listing.id, after: listing });
      return { id: listing.id };
    });
  }

  /** Price changes are audited separately so they can be reported on (FR-PRD-02). */
  async update(id: string, dto: ListingUpdateDto) {
    const tenantId = tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const before = await tx.tenantProduct.findUnique({ where: { id } });
      if (!before) throw Problems.notFound("Catalogue item");
      checkPrices(dto.mrpPaise ?? before.mrpPaise, dto.sellPaise ?? before.sellPaise);
      const after = await tx.tenantProduct.update({
        where: { id },
        data: {
          sku: dto.sku?.toUpperCase(), plu: dto.plu?.padStart(5, "0"),
          aliases: dto.aliases?.map((a) => a.trim().toUpperCase()).filter(Boolean),
          mrpPaise: dto.mrpPaise, sellPaise: dto.sellPaise, costPaise: dto.costPaise,
          gstOverridePct: dto.gstOverridePct, reorderLevel: dto.reorderLevel, isActive: dto.isActive,
        },
      });
      const priceChanged = (["mrpPaise", "sellPaise", "costPaise", "gstOverridePct"] as const)
        .some((k) => String(before[k] ?? "") !== String(after[k] ?? ""));
      await this.audit.write(tx, {
        tenantId, action: priceChanged ? "catalogue.price.update" : "catalogue.update", entity: "tenant_product", entityId: id, before, after,
      });
      return { id };
    });
  }

  // ---------------------------------------------------------------- batches

  /**
   * Records a batch with opening stock (FR-BAT-01). Goods receipts against purchase orders
   * arrive in Phase 5 and use the same ledger. The same batch number and expiry add to the
   * existing batch rather than creating a twin.
   */
  async addBatch(listingId: string, dto: BatchCreateDto) {
    const p = currentStaff();
    const tenantId = tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const listing = await tx.tenantProduct.findUnique({ where: { id: listingId }, include: { product: true } });
      if (!listing) throw Problems.notFound("Catalogue item");
      const location = await tx.location.findUnique({ where: { id: dto.locationId } });
      if (!location) throw fieldError("locationId", "Choose a location in one of your stores.");
      assertStoreInScope(location.storeId, "batches.manage");
      if (listing.product.uom === "PCS" && !Number.isInteger(dto.qty)) throw fieldError("qty", "This product is counted in whole pieces.");

      const check = checkBatchDates({ ...dto, typicalShelfLifeDays: listing.product.typicalShelfLifeDays }, new Date(`${todayIst()}T00:00:00`));
      if (check.errors.length) {
        throw new AppError(400, "VALIDATION_FAILED", check.errors[0]!.message, { errors: check.errors });
      }
      if (check.warnings.length && !dto.acknowledgeWarnings) {
        throw new AppError(422, "DATE_WARNINGS", "Please check these dates before saving.", { warnings: check.warnings });
      }

      const batchNo = dto.batchNo.toUpperCase();
      const expiryDate = toDate(dto.expiryDate);
      let batch = await tx.batch.findFirst({ where: { tenantProductId: listing.id, batchNo, expiryDate } });
      const merged = !!batch;
      if (batch) {
        batch = await tx.batch.update({ where: { id: batch.id }, data: { receivedQty: { increment: dto.qty } } });
      } else {
        batch = await tx.batch.create({
          data: {
            tenantId, tenantProductId: listing.id, batchNo, expiryDate, mfgDate: toDate(dto.mfgDate),
            bestBeforeDate: toDate(dto.bestBeforeDate), receivedQty: dto.qty, costPaise: dto.costPaise ?? listing.costPaise, createdBy: p.userId,
          },
        });
      }
      await this.ledger.move(tx, {
        tenantId, batchId: batch.id, locationId: location.id, type: "RECEIPT", qty: dto.qty, refType: "OPENING", refId: batch.id, actorId: p.userId,
      });
      await this.audit.write(tx, {
        tenantId, action: merged ? "batch.stock.add" : "batch.create", entity: "batch", entityId: batch.id,
        after: { batchNo, expiryDate: dto.expiryDate ?? null, qty: dto.qty, locationId: location.id, warningsAcknowledged: check.warnings.map((w) => w.code) },
      });
      return { id: batch.id, merged, warnings: check.warnings };
    });
  }

  /** FR-BAT-05: wrong expiry dates are corrected with a reason, audited, and announced. */
  async correctExpiry(batchId: string, dto: ExpiryCorrectionDto) {
    const p = currentStaff();
    const tenantId = tenantIdOrThrow();
    const stores = scopedStores("batches.manage");
    const out = await this.db.tx(async (tx) => {
      const batch = await tx.batch.findUnique({ where: { id: batchId }, include: { stock: { include: { location: true } } } });
      if (!batch) throw Problems.notFound("Batch");
      if (stores && !batch.stock.some((s) => stores.includes(s.location.storeId))) throw Problems.forbidden("This batch isn't stocked at your store.");
      const from = ymd(batch.expiryDate);
      if (from === dto.expiryDate) throw fieldError("expiryDate", "That's already the expiry date.");
      const mfg = ymd(batch.mfgDate);
      if (mfg && dto.expiryDate <= mfg) throw fieldError("expiryDate", `Expiry must be after the manufacturing date (${mfg}).`);
      const bb = ymd(batch.bestBeforeDate);
      if (bb && bb > dto.expiryDate) throw fieldError("expiryDate", `Expiry can't be before the best-before date (${bb}).`);

      await tx.batch.update({ where: { id: batchId }, data: { expiryDate: toDate(dto.expiryDate) } });
      await this.audit.write(tx, {
        tenantId, action: "batch.expiry.correct", entity: "batch", entityId: batchId,
        before: { expiryDate: from }, after: { expiryDate: dto.expiryDate, reason: dto.reason },
      });
      // Households holding this batch get the new date, with the reason in their history (Phase 8).
      const [fan] = await tx.$queryRaw<{ n: number }[]>`SELECT household_batch_expiry_corrected(${batchId}::uuid, ${dto.expiryDate}::date, ${dto.reason}) AS n`;
      // UC-08: their reminders move to the new date now; the outbox relay tells them about it.
      if (fan?.n) await this.planner.planOwn(tx);
      await emit(tx, tenantId, "batch.expiry_corrected", {
        batchId, tenantProductId: batch.tenantProductId, batchNo: batch.batchNo, from, to: dto.expiryDate, reason: dto.reason, actorId: p.userId,
      });
      // Connected POS systems hear about it too (Phase 7).
      const deliveries = await this.webhooks.recordForTenant(tx, tenantId, "batch.expiry_corrected", {
        batchId, batchNo: batch.batchNo, tenantProductId: batch.tenantProductId, from, to: dto.expiryDate, reason: dto.reason,
      });
      return { result: { id: batchId, expiryDate: dto.expiryDate, previous: from, householdItemsUpdated: fan?.n ?? 0 }, deliveries };
    });
    await this.webhooks.send(out.deliveries, tenantId);
    return out.result;
  }

  /** Expiry watch: stocked batches expiring within N days, plus already-expired ones still on hand. */
  async expiring(q: ExpiringQuery) {
    tenantIdOrThrow();
    const stores = this.storeFilter(q.storeId);
    const today = todayIst();
    const until = addDays(today, q.withinDays ?? 30);
    const now = new Date(`${today}T00:00:00`);
    return this.db.tx(async (tx) => {
      const rows = await tx.stockLevel.findMany({
        where: { qty: { gt: 0 }, location: locationScope(stores), batch: { expiryDate: { lte: toDate(until)! } } },
        include: {
          batch: { include: { tenantProduct: { include: { product: true } } } },
          location: { include: { store: { select: { id: true, code: true, name: true } } } },
        },
        orderBy: [{ batch: { expiryDate: "asc" } }],
      });
      const items = rows.map((r) => {
        const expiry = ymd(r.batch.expiryDate)!;
        const qty = num(r.qty)!;
        const tp = r.batch.tenantProduct;
        return {
          batchId: r.batchId, batchNo: r.batch.batchNo, expiryDate: expiry, bucket: expiryBucket(expiry, now),
          daysLeft: Math.round((Date.parse(expiry) - Date.parse(today)) / 86_400_000),
          qty, valuePaise: Math.round(qty * (r.batch.costPaise ?? tp.costPaise ?? tp.sellPaise)),
          listingId: tp.id, product: { id: tp.product.id, name: tp.product.name, brand: tp.product.brand, category: tp.product.category, uom: tp.product.uom },
          sellPaise: tp.sellPaise, store: r.location.store, location: { id: r.locationId, name: r.location.name, kind: r.location.kind },
        };
      });
      const summary = { expired: 0, "7d": 0, "15d": 0, "30d": 0, later: 0, none: 0 } as Record<string, number>;
      const value = { ...summary };
      for (const i of items) { summary[i.bucket]!++; value[i.bucket]! += i.valuePaise; }
      return { today, until, summary, valuePaise: value, items };
    });
  }

  /** FR-BAT-04: which batches to sell from, earliest expiry first, from the store's shop floor. */
  async fefo(q: FefoQuery) {
    const tenantId = tenantIdOrThrow();
    assertStoreInScope(q.storeId, "stock.read");
    const today = todayIst();
    return this.db.tx(async (tx) => {
      const listing = await tx.tenantProduct.findUnique({ where: { id: q.tenantProductId }, select: { id: true } });
      if (!listing) throw Problems.notFound("Catalogue item");
      const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { settings: true } });
      const levels = await tx.stockLevel.findMany({
        where: { qty: { gt: 0 }, location: { storeId: q.storeId, kind: "SHOP_FLOOR" }, batch: { tenantProductId: q.tenantProductId } },
        include: { batch: true },
      });
      const byBatch = new Map<string, { batchId: string; batchNo: string; expiryDate: string | null; availableQty: number; locationId: string }>();
      for (const l of levels) {
        const e = byBatch.get(l.batchId) ?? { batchId: l.batchId, batchNo: l.batch.batchNo, expiryDate: ymd(l.batch.expiryDate), availableQty: 0, locationId: l.locationId };
        e.availableQty += num(l.qty)!;
        byBatch.set(l.batchId, e);
      }
      const plan = planFefo([...byBatch.values()], q.qty, new Date(`${today}T00:00:00`));
      const policy = ((tenant.settings ?? {}) as { fefo?: string }).fefo ?? "WARN";
      return { policy, ...plan, expired: plan.expired.map(({ batchId, batchNo, expiryDate, availableQty }) => ({ batchId, batchNo, expiryDate, availableQty })) };
    });
  }

  async movements(q: MovementsQuery) {
    tenantIdOrThrow();
    if (!q.batchId && !q.tenantProductId) throw fieldError("batchId", "Give a batch or a catalogue item.");
    const stores = scopedStores("stock.read");
    return this.db.tx(async (tx) => {
      const batchIds = q.batchId ? [q.batchId]
        : (await tx.batch.findMany({ where: { tenantProductId: q.tenantProductId }, select: { id: true } })).map((b) => b.id);
      const locations = await tx.location.findMany({ where: locationScope(stores), include: { store: { select: { code: true } } } });
      const rows = await tx.stockMovement.findMany({
        where: { batchId: { in: batchIds }, locationId: { in: locations.map((l) => l.id) } },
        orderBy: { id: "desc" }, take: 200,
      });
      const actors = await tx.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.actorId).filter((a): a is string => !!a))] } }, select: { id: true, name: true } });
      return rows.map((r) => {
        const loc = locations.find((l) => l.id === r.locationId)!;
        return {
          id: r.id.toString(), batchId: r.batchId, type: r.type, qty: num(r.qty), refType: r.refType, refId: r.refId, reason: r.reason, at: r.at,
          location: `${loc.store.code} · ${loc.name}`, actor: actors.find((a) => a.id === r.actorId)?.name ?? null,
        };
      });
    });
  }

  /** Locations the caller can put stock into, for the add-batch form. */
  async locations() {
    tenantIdOrThrow();
    const stores = scopedStores("batches.manage");
    return this.db.tx((tx) => tx.location.findMany({
      where: { ...locationScope(stores), store: { isActive: true } },
      include: { store: { select: { id: true, code: true, name: true } } },
      orderBy: [{ store: { createdAt: "asc" } }, { kind: "desc" }],
    }));
  }
}

// ------------------------------------------------------------------ controller

@ApiTags("catalogue")
@ApiBearerAuth()
@Controller()
export class CatalogueController {
  constructor(private readonly svc: CatalogueService) {}

  @Get("catalogue") @RequirePermissions("catalogue.read")
  @ApiOperation({ summary: "Your catalogue with sellable stock, nearest expiry and GST" })
  list(@Query() q: CatalogueQuery) { return this.svc.list(q); }

  @Post("catalogue") @RequirePermissions("catalogue.manage")
  @ApiOperation({ summary: "Add a master product to your catalogue with your price" })
  create(@Body() dto: ListingCreateDto) { return this.svc.create(dto); }

  @Get("catalogue/:id") @RequirePermissions("catalogue.read")
  @ApiOperation({ summary: "One item with its batches and stock by location" })
  detail(@Param("id", ParseUUIDPipe) id: string) { return this.svc.detail(id); }

  @Patch("catalogue/:id") @RequirePermissions("catalogue.manage")
  @ApiOperation({ summary: "Change price, SKU, PLU, aliases; price changes are audited" })
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: ListingUpdateDto) { return this.svc.update(id, dto); }

  @Post("catalogue/:id/batches") @RequirePermissions("batches.manage")
  @ApiOperation({ summary: "Record a batch with opening stock; 422 DATE_WARNINGS until acknowledged" })
  addBatch(@Param("id", ParseUUIDPipe) id: string, @Body() dto: BatchCreateDto) { return this.svc.addBatch(id, dto); }

  @Patch("batches/:id/expiry") @RequirePermissions("batches.manage")
  @ApiOperation({ summary: "Correct a batch's expiry with a reason (audited, emits batch.expiry_corrected)" })
  correctExpiry(@Param("id", ParseUUIDPipe) id: string, @Body() dto: ExpiryCorrectionDto) { return this.svc.correctExpiry(id, dto); }

  @Get("batches/expiring") @RequirePermissions("stock.read")
  @ApiOperation({ summary: "Stocked batches expiring within N days, and expired stock still on hand" })
  expiring(@Query() q: ExpiringQuery) { return this.svc.expiring(q); }

  @Get("fefo") @RequirePermissions("stock.read")
  @ApiOperation({ summary: "Which batches to sell a quantity from (first expiry, first out)" })
  fefo(@Query() q: FefoQuery) { return this.svc.fefo(q); }

  @Get("stock/movements") @RequirePermissions("stock.read")
  @ApiOperation({ summary: "Stock ledger for a batch or catalogue item" })
  movements(@Query() q: MovementsQuery) { return this.svc.movements(q); }

  @Get("stock/locations") @RequirePermissions("batches.manage")
  @ApiOperation({ summary: "Locations you can record stock at" })
  locations() { return this.svc.locations(); }
}
