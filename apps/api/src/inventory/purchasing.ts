import { Body, Controller, Get, Injectable, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsISO8601, IsNumber, IsOptional, IsString, IsUUID,
  Length, Matches, Max, MaxLength, Min, ValidateNested,
} from "class-validator";
import type { Prisma, Tx } from "@smartexpiry/db";
import {
  GST_STATES, PO_ACTIONS, isValidGstin, poStatusAfterReceipt, purchaseTotals, resolveTaxRate, type PoStatus,
} from "@smartexpiry/shared";
import { DbService } from "../db/db.service.js";
import { AuditService } from "../common/infra.js";
import { AppError, Problems } from "../common/problem.js";
import { currentStaff } from "../common/context.js";
import { RequirePermissions } from "../auth/decorators.js";
import {
  StockLedger, assertStoreInScope, checkIncoming, countBy, emit, fieldError, findOrCreateBatch, loadTaxRates, nextDocNumber, num,
  scopedStores, tenantIdOrThrow, toDate, todayIst, ymd,
} from "../catalogue/common.js";

const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const STATE_CODES = GST_STATES.map(([c]) => c);

// ------------------------------------------------------------------ DTOs

export class SupplierDto {
  @ApiProperty({ example: "Karnataka Milk Federation" }) @Transform(trim) @IsString() @Length(2, 120) name: string;
  @ApiPropertyOptional({ example: "29AABCK1234M1Z5" }) @IsOptional() @Transform(trim) @IsString() @Length(15, 15) gstin?: string;
  @ApiPropertyOptional({ example: "29" }) @IsOptional() @IsIn(STATE_CODES) stateCode?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(80) contactName?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^\+?[0-9 -]{8,16}$/, { message: "Enter a phone number." }) phone?: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail({}, { message: "Enter a valid email." }) email?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(200) address?: string;
  @ApiPropertyOptional({ example: 15 }) @IsOptional() @IsInt() @Min(0) @Max(365) paymentTermsDays?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}
export class SupplierUpdateDto extends SupplierDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @Length(2, 120) declare name: string;
}

export class PoLineDto {
  @ApiProperty({ format: "uuid" }) @IsUUID() tenantProductId: string;
  @ApiProperty({ example: 24 }) @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001) @Max(1_000_000) qty: number;
  @ApiPropertyOptional({ example: 2500, description: "Before GST. Defaults to the catalogue cost." }) @IsOptional() @IsInt() @Min(0) unitCostPaise?: number;
}

export class PoCreateDto {
  @ApiProperty({ format: "uuid", description: "Deliver to" }) @IsUUID() storeId: string;
  @ApiProperty({ format: "uuid" }) @IsUUID() supplierId: string;
  @ApiPropertyOptional({ example: "2026-12-10" }) @IsOptional() @IsISO8601({ strict: true }) @Matches(ISO_DAY) expectedDate?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(500) notes?: string;
  @ApiProperty({ type: [PoLineDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => PoLineDto) lines: PoLineDto[];
  @ApiPropertyOptional({ description: "Send for approval straight away" }) @IsOptional() @IsBoolean() submit?: boolean;
}

export class PoUpdateDto {
  @ApiPropertyOptional() @IsOptional() @IsISO8601({ strict: true }) @Matches(ISO_DAY) expectedDate?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(500) notes?: string;
  @ApiPropertyOptional({ type: [PoLineDto] }) @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => PoLineDto) lines?: PoLineDto[];
}

const PO_ACTION_NAMES = ["submit", "approve", "reject", "cancel", "close"] as const;
export class PoActionDto {
  @ApiProperty({ enum: PO_ACTION_NAMES }) @IsIn(PO_ACTION_NAMES) action: (typeof PO_ACTION_NAMES)[number];
  @ApiPropertyOptional({ description: "Required to reject, cancel or close" }) @IsOptional() @Transform(trim) @IsString() @MaxLength(300) reason?: string;
}

export class PoQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() status?: string;
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() storeId?: string;
}

export class GrnLineDto {
  @ApiProperty({ format: "uuid" }) @IsUUID() tenantProductId: string;
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() poLineId?: string;
  @ApiProperty({ example: "L4421" }) @Transform(trim) @IsString() @Length(1, 40) batchNo: string;
  @ApiPropertyOptional() @IsOptional() @IsISO8601({ strict: true }) @Matches(ISO_DAY) mfgDate?: string;
  @ApiPropertyOptional() @IsOptional() @IsISO8601({ strict: true }) @Matches(ISO_DAY) expiryDate?: string;
  @ApiPropertyOptional() @IsOptional() @IsISO8601({ strict: true }) @Matches(ISO_DAY) bestBeforeDate?: string;
  @ApiProperty({ example: 24 }) @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001) @Max(1_000_000) qty: number;
  @ApiPropertyOptional({ description: "Before GST. Defaults to the PO line or catalogue cost." }) @IsOptional() @IsInt() @Min(0) unitCostPaise?: number;
}

export class GrnCreateDto {
  @ApiProperty({ format: "uuid" }) @IsUUID() supplierId: string;
  @ApiProperty({ format: "uuid", description: "Where the goods go, usually the back store" }) @IsUUID() locationId: string;
  @ApiPropertyOptional({ format: "uuid", description: "Receive against this order; omit for a direct receipt" }) @IsOptional() @IsUUID() poId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(40) supplierInvoiceNo?: string;
  @ApiPropertyOptional() @IsOptional() @IsISO8601({ strict: true }) @Matches(ISO_DAY) invoiceDate?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(500) notes?: string;
  @ApiPropertyOptional({ description: "Save despite date warnings" }) @IsOptional() @IsBoolean() acknowledgeWarnings?: boolean;
  @ApiProperty({ type: [GrnLineDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => GrnLineDto) lines: GrnLineDto[];
}

export class GrnQuery {
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() storeId?: string;
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() supplierId?: string;
}

// ------------------------------------------------------------------ helpers

const lineErr = (i: number, field: string, message: string) =>
  new AppError(400, "VALIDATION_FAILED", `Line ${i + 1}: ${message}`, { errors: [{ field: `lines.${i}.${field}`, message }] });

function storeFilter(storeId: string | undefined, permission: "purchases.create" | "goods.receive" | "suppliers.read"): string[] | null {
  if (storeId) { assertStoreInScope(storeId, permission); return [storeId]; }
  return scopedStores(permission);
}

async function gstForListings(tx: Tx, ids: string[]) {
  const rates = await loadTaxRates(tx);
  const listings = await tx.tenantProduct.findMany({ where: { id: { in: ids } }, include: { product: true } });
  const today = todayIst();
  return new Map(listings.map((l) => {
    const gst = l.gstOverridePct != null ? num(l.gstOverridePct)! : (l.product.hsnCode ? resolveTaxRate(rates, l.product.hsnCode, today)?.ratePct : undefined);
    return [l.id, { listing: l, gstPct: gst ?? null }];
  }));
}

function serializePo(po: Prisma.PurchaseOrderGetPayload<{ include: { store: true; supplier: true; lines: { include: { tenantProduct: { include: { product: true } } } } } }>) {
  return {
    id: po.id, number: po.number, status: po.status, expectedDate: ymd(po.expectedDate), notes: po.notes,
    store: { id: po.store.id, code: po.store.code, name: po.store.name, stateCode: po.store.stateCode },
    supplier: { id: po.supplier.id, name: po.supplier.name, gstin: po.supplier.gstin, stateCode: po.supplier.stateCode },
    taxablePaise: po.taxablePaise, taxPaise: po.taxPaise, totalPaise: po.totalPaise,
    createdBy: po.createdBy, createdAt: po.createdAt, submittedAt: po.submittedAt, approvedBy: po.approvedBy, approvedAt: po.approvedAt,
    closedReason: po.closedReason, actions: PO_ACTIONS[po.status as PoStatus],
    lines: po.lines.map((l) => ({
      id: l.id, tenantProductId: l.tenantProductId, product: { name: l.tenantProduct.product.name, uom: l.tenantProduct.product.uom, gtin: l.tenantProduct.product.gtin },
      qty: num(l.qty), receivedQty: num(l.receivedQty), unitCostPaise: l.unitCostPaise, gstPct: num(l.gstPct),
    })),
  };
}

const PO_INCLUDE = { store: true, supplier: true, lines: { include: { tenantProduct: { include: { product: true } } }, orderBy: { id: "asc" } } } as const;

// ------------------------------------------------------------------ service

@Injectable()
export class PurchasingService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly ledger: StockLedger) {}

  // ---------------------------------------------------------------- suppliers

  async suppliers() {
    tenantIdOrThrow();
    return this.db.tx((tx) => tx.supplier.findMany({ orderBy: [{ isActive: "desc" }, { name: "asc" }] }));
  }

  private checkSupplier(dto: Partial<SupplierDto>) {
    if (dto.gstin) {
      const g = dto.gstin.toUpperCase();
      if (!isValidGstin(g)) throw fieldError("gstin", "This GSTIN doesn't pass the checksum.");
      if (dto.stateCode && g.slice(0, 2) !== dto.stateCode) throw fieldError("stateCode", "The state doesn't match the GSTIN.");
    }
  }

  async createSupplier(dto: SupplierDto) {
    const tenantId = tenantIdOrThrow();
    this.checkSupplier(dto);
    const gstin = dto.gstin?.toUpperCase() || null;
    return this.db.tx(async (tx) => {
      const s = await tx.supplier.create({
        data: {
          tenantId, name: dto.name, gstin, stateCode: dto.stateCode ?? gstin?.slice(0, 2) ?? null, contactName: dto.contactName || null,
          phone: dto.phone || null, email: dto.email?.toLowerCase() || null, address: dto.address || null, paymentTermsDays: dto.paymentTermsDays ?? 0,
        },
      });
      await this.audit.write(tx, { tenantId, action: "supplier.create", entity: "supplier", entityId: s.id, after: s });
      return s;
    });
  }

  async updateSupplier(id: string, dto: SupplierUpdateDto) {
    const tenantId = tenantIdOrThrow();
    this.checkSupplier(dto);
    return this.db.tx(async (tx) => {
      const before = await tx.supplier.findUnique({ where: { id } });
      if (!before) throw Problems.notFound("Supplier");
      const gstin = dto.gstin?.toUpperCase();
      const after = await tx.supplier.update({
        where: { id },
        data: {
          name: dto.name, gstin, stateCode: dto.stateCode ?? gstin?.slice(0, 2), contactName: dto.contactName, phone: dto.phone,
          email: dto.email?.toLowerCase(), address: dto.address, paymentTermsDays: dto.paymentTermsDays, isActive: dto.isActive,
        },
      });
      await this.audit.write(tx, { tenantId, action: "supplier.update", entity: "supplier", entityId: id, before, after });
      return after;
    });
  }

  // ---------------------------------------------------------------- purchase orders

  async listPos(q: PoQuery) {
    tenantIdOrThrow();
    const stores = storeFilter(q.storeId, "purchases.create");
    return this.db.tx(async (tx) => {
      const pos = await tx.purchaseOrder.findMany({
        where: { ...(stores ? { storeId: { in: stores } } : {}), ...(q.status ? { status: q.status as PoStatus } : {}) },
        include: { store: true, supplier: true },
        orderBy: { createdAt: "desc" }, take: 200,
      });
      const linesGrouped = await tx.purchaseOrderLine.groupBy({ by: ["poId"], where: { poId: { in: pos.map((p) => p.id) } }, _count: { _all: true } });
      const lines = countBy(linesGrouped, "poId");
      return pos.map((p) => ({
        id: p.id, number: p.number, status: p.status, expectedDate: ymd(p.expectedDate), totalPaise: p.totalPaise, lines: lines.get(p.id) ?? 0,
        store: { id: p.store.id, code: p.store.code }, supplier: { id: p.supplier.id, name: p.supplier.name }, createdAt: p.createdAt,
      }));
    });
  }

  async getPo(id: string) {
    tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const po = await tx.purchaseOrder.findUnique({ where: { id }, include: { ...PO_INCLUDE, receipts: { select: { id: true, number: true, createdAt: true, totalPaise: true } } } });
      if (!po) throw Problems.notFound("Purchase order");
      const stores = scopedStores("purchases.create");
      if (stores && !stores.includes(po.storeId)) throw Problems.notFound("Purchase order");
      return { ...serializePo(po), receipts: po.receipts };
    });
  }

  /** Builds PO lines with GST from the HSN table and default costs from the catalogue. */
  private async poLines(tx: Tx, tenantId: string, lines: PoLineDto[]) {
    const ids = lines.map((l) => l.tenantProductId);
    if (new Set(ids).size !== ids.length) throw fieldError("lines", "Each product can appear only once on an order.");
    const info = await gstForListings(tx, ids);
    return lines.map((l, i) => {
      const x = info.get(l.tenantProductId);
      if (!x) throw lineErr(i, "tenantProductId", "Choose a product from your catalogue.");
      if (x.listing.product.uom === "PCS" && !Number.isInteger(l.qty)) throw lineErr(i, "qty", "This product is ordered in whole pieces.");
      const cost = l.unitCostPaise ?? x.listing.costPaise;
      if (cost == null) throw lineErr(i, "unitCostPaise", "Enter a cost; this product has no catalogue cost.");
      return { tenantId, tenantProductId: l.tenantProductId, qty: l.qty, unitCostPaise: cost, gstPct: x.gstPct ?? 0 };
    });
  }

  private async totalsFor(tx: Tx, storeId: string, supplierId: string, lines: { qty: number; unitCostPaise: number; gstPct: number }[]) {
    // One transaction is one connection: queries run in turn (pg 9 will refuse overlapping ones).
    const store = await tx.store.findUniqueOrThrow({ where: { id: storeId } });
    const supplier = await tx.supplier.findUniqueOrThrow({ where: { id: supplierId } });
    const t = purchaseTotals(lines, supplier.stateCode, store.stateCode);
    return { taxablePaise: t.taxable, taxPaise: t.tax, totalPaise: t.total };
  }

  async createPo(dto: PoCreateDto) {
    const p = currentStaff();
    const tenantId = tenantIdOrThrow();
    assertStoreInScope(dto.storeId, "purchases.create");
    return this.db.tx(async (tx) => {
      const store = await tx.store.findFirst({ where: { id: dto.storeId, isActive: true } });
      if (!store) throw fieldError("storeId", "Choose an active store.");
      const supplier = await tx.supplier.findFirst({ where: { id: dto.supplierId, isActive: true } });
      if (!supplier) throw fieldError("supplierId", "Choose an active supplier.");
      const lines = await this.poLines(tx, tenantId, dto.lines);
      const totals = await this.totalsFor(tx, store.id, supplier.id, lines);
      const number = await nextDocNumber(tx, tenantId, "PO", store.code);
      const po = await tx.purchaseOrder.create({
        data: {
          tenantId, number, storeId: store.id, supplierId: supplier.id, expectedDate: toDate(dto.expectedDate), notes: dto.notes || null,
          ...totals, createdBy: p.userId, status: dto.submit ? "PENDING_APPROVAL" : "DRAFT", submittedAt: dto.submit ? new Date() : null,
        },
      });
      await tx.purchaseOrderLine.createMany({ data: lines.map((l) => ({ ...l, poId: po.id })) });
      await this.audit.write(tx, { tenantId, action: "po.create", entity: "purchase_order", entityId: po.id, after: { number, status: po.status, ...totals, lines } });
      return { id: po.id, number, status: po.status };
    });
  }

  async updatePo(id: string, dto: PoUpdateDto) {
    const tenantId = tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const po = await tx.purchaseOrder.findUnique({ where: { id } });
      if (!po) throw Problems.notFound("Purchase order");
      assertStoreInScope(po.storeId, "purchases.create");
      if (po.status !== "DRAFT") throw new AppError(409, "PO_NOT_EDITABLE", "Only draft orders can be changed. Reject it back to draft first.");
      let totals = {};
      if (dto.lines) {
        const lines = await this.poLines(tx, tenantId, dto.lines);
        await tx.purchaseOrderLine.deleteMany({ where: { poId: id } });
        await tx.purchaseOrderLine.createMany({ data: lines.map((l) => ({ ...l, poId: id })) });
        totals = await this.totalsFor(tx, po.storeId, po.supplierId, lines);
      }
      await tx.purchaseOrder.update({ where: { id }, data: { expectedDate: dto.expectedDate ? toDate(dto.expectedDate) : undefined, notes: dto.notes, ...totals } });
      await this.audit.write(tx, { tenantId, action: "po.update", entity: "purchase_order", entityId: id, after: { ...dto, ...totals } });
      return { id };
    });
  }

  /** Submit, approve, reject (back to draft), cancel, or close a part-received order short. */
  async poAction(id: string, dto: PoActionDto) {
    const p = currentStaff();
    const tenantId = tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const po = await tx.purchaseOrder.findUnique({ where: { id } });
      if (!po) throw Problems.notFound("Purchase order");
      const needs = dto.action === "approve" || dto.action === "reject" ? "purchases.approve" : "purchases.create";
      if (!p.permissions.has(needs)) throw Problems.forbidden(needs === "purchases.approve" ? "Only a store manager or admin can approve orders." : undefined);
      assertStoreInScope(po.storeId, needs);
      if (!PO_ACTIONS[po.status as PoStatus].includes(dto.action)) {
        throw new AppError(409, "PO_INVALID_STATE", `A ${po.status.toLowerCase().replace(/_/g, " ")} order can't be ${dto.action === "submit" ? "submitted" : `${dto.action}d`}.`);
      }
      if (["reject", "cancel", "close"].includes(dto.action) && (!dto.reason || dto.reason.length < 3)) throw fieldError("reason", "Give a short reason.");

      const data: Prisma.PurchaseOrderUpdateInput =
        dto.action === "submit" ? { status: "PENDING_APPROVAL", submittedAt: new Date() }
        : dto.action === "approve" ? { status: "APPROVED", approvedBy: p.userId, approvedAt: new Date() }
        : dto.action === "reject" ? { status: "DRAFT", closedReason: dto.reason }
        : dto.action === "cancel" ? { status: "CANCELLED", closedReason: dto.reason }
        : { status: "RECEIVED", closedReason: dto.reason };
      // Guarded on the old status so two approvers clicking at once can't both act.
      const res = await tx.purchaseOrder.updateMany({ where: { id, status: po.status }, data: data as Prisma.PurchaseOrderUpdateManyMutationInput });
      if (res.count === 0) throw new AppError(409, "PO_CHANGED", "Someone else just changed this order. Refresh and try again.");
      await this.audit.write(tx, { tenantId, action: `po.${dto.action}`, entity: "purchase_order", entityId: id, before: { status: po.status }, after: { ...data, reason: dto.reason } });
      if (dto.action === "submit") await emit(tx, tenantId, "po.submitted", { poId: id, number: po.number, storeId: po.storeId });
      return { id, status: (data as { status: string }).status };
    });
  }

  // ---------------------------------------------------------------- goods receipts

  async listGrns(q: GrnQuery) {
    tenantIdOrThrow();
    const stores = storeFilter(q.storeId, "goods.receive");
    return this.db.tx(async (tx) => {
      const rows = await tx.goodsReceipt.findMany({
        where: { ...(stores ? { storeId: { in: stores } } : {}), ...(q.supplierId ? { supplierId: q.supplierId } : {}) },
        include: { store: true, supplier: true, po: { select: { number: true } } },
        orderBy: { createdAt: "desc" }, take: 200,
      });
      const linesGrouped = await tx.goodsReceiptLine.groupBy({ by: ["grnId"], where: { grnId: { in: rows.map((g) => g.id) } }, _count: { _all: true } });
      const lines = countBy(linesGrouped, "grnId");
      return rows.map((g) => ({
        id: g.id, number: g.number, createdAt: g.createdAt, supplierInvoiceNo: g.supplierInvoiceNo, totalPaise: g.totalPaise, lines: lines.get(g.id) ?? 0,
        store: { id: g.store.id, code: g.store.code }, supplier: { id: g.supplier.id, name: g.supplier.name }, poNumber: g.po?.number ?? null,
      }));
    });
  }

  async getGrn(id: string) {
    tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const g = await tx.goodsReceipt.findUnique({
        where: { id },
        include: { store: true, location: true, supplier: true, po: { select: { id: true, number: true } }, lines: { include: { batch: true, tenantProduct: { include: { product: true } } } } },
      });
      if (!g) throw Problems.notFound("Goods receipt");
      const stores = scopedStores("goods.receive");
      if (stores && !stores.includes(g.storeId)) throw Problems.notFound("Goods receipt");
      return {
        id: g.id, number: g.number, createdAt: g.createdAt, supplierInvoiceNo: g.supplierInvoiceNo, invoiceDate: ymd(g.invoiceDate), notes: g.notes,
        store: { id: g.store.id, code: g.store.code, name: g.store.name }, location: g.location.name,
        supplier: { id: g.supplier.id, name: g.supplier.name, gstin: g.supplier.gstin }, po: g.po,
        taxablePaise: g.taxablePaise, cgstPaise: g.cgstPaise, sgstPaise: g.sgstPaise, igstPaise: g.igstPaise, totalPaise: g.totalPaise,
        lines: g.lines.map((l) => ({
          id: l.id, product: l.tenantProduct.product.name, uom: l.tenantProduct.product.uom, batchId: l.batchId, batchNo: l.batch.batchNo,
          expiryDate: ymd(l.batch.expiryDate), qty: num(l.qty), unitCostPaise: l.unitCostPaise, gstPct: num(l.gstPct),
        })),
      };
    });
  }

  /**
   * FR-INV-01 + FR-BAT-01: books goods in. Against a PO, quantities can't exceed what is still
   * open on each line. Every line lands in a batch (new or topped up) and the stock ledger.
   */
  async receive(dto: GrnCreateDto) {
    const p = currentStaff();
    const tenantId = tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const location = await tx.location.findUnique({ where: { id: dto.locationId }, include: { store: true } });
      if (!location) throw fieldError("locationId", "Choose a location in one of your stores.");
      assertStoreInScope(location.storeId, "goods.receive");
      const supplier = await tx.supplier.findUnique({ where: { id: dto.supplierId } });
      if (!supplier) throw fieldError("supplierId", "Choose a supplier.");

      const po = dto.poId ? await tx.purchaseOrder.findUnique({ where: { id: dto.poId }, include: { lines: true } }) : null;
      if (dto.poId) {
        if (!po) throw fieldError("poId", "Purchase order not found.");
        if (!["APPROVED", "PARTIALLY_RECEIVED"].includes(po.status)) throw new AppError(409, "PO_NOT_RECEIVABLE", "Only approved orders can be received.");
        if (po.supplierId !== supplier.id) throw fieldError("supplierId", "This order is from a different supplier.");
        if (po.storeId !== location.storeId) throw fieldError("locationId", "Receive into the store the order is for.");
      }

      const info = await gstForListings(tx, dto.lines.map((l) => l.tenantProductId));
      const warnings: { line: number; code: string; message: string }[] = [];
      const prepared = dto.lines.map((l, i) => {
        const x = info.get(l.tenantProductId);
        if (!x) throw lineErr(i, "tenantProductId", "Choose a product from your catalogue.");
        if (x.listing.product.uom === "PCS" && !Number.isInteger(l.qty)) throw lineErr(i, "qty", "This product is counted in whole pieces.");
        const poLine = po ? (l.poLineId ? po.lines.find((pl) => pl.id === l.poLineId) : po.lines.find((pl) => pl.tenantProductId === l.tenantProductId)) : undefined;
        if (po && (!poLine || poLine.tenantProductId !== l.tenantProductId)) throw lineErr(i, "tenantProductId", "This product isn't on the order.");
        const check = checkIncoming(l, x.listing.product.typicalShelfLifeDays);
        if (check.errors.length) throw lineErr(i, check.errors[0]!.field, check.errors[0]!.message);
        warnings.push(...check.warnings.map((w) => ({ line: i, ...w })));
        const cost = l.unitCostPaise ?? poLine?.unitCostPaise ?? x.listing.costPaise;
        if (cost == null) throw lineErr(i, "unitCostPaise", "Enter the cost from the supplier's invoice.");
        return { dto: l, listing: x.listing, poLine, cost, gstPct: poLine ? num(poLine.gstPct)! : x.gstPct ?? 0 };
      });
      if (warnings.length && !dto.acknowledgeWarnings) {
        throw new AppError(422, "DATE_WARNINGS", "Please check these dates before saving.", { warnings });
      }

      // Open quantity per PO line, summing repeated lines (two batches of the same product).
      if (po) {
        const want = new Map<string, number>();
        for (const x of prepared) want.set(x.poLine!.id, (want.get(x.poLine!.id) ?? 0) + x.dto.qty);
        for (const [lineId, qty] of want) {
          const pl = po.lines.find((l) => l.id === lineId)!;
          const open = num(pl.qty)! - num(pl.receivedQty)!;
          if (qty > open + 1e-9) {
            throw new AppError(409, "OVER_RECEIPT", `More than ordered: ${open} still open on this line. Raise another order for the extra.`, { poLineId: lineId, open });
          }
        }
      }

      const totals = purchaseTotals(prepared.map((x) => ({ qty: x.dto.qty, unitCostPaise: x.cost, gstPct: x.gstPct })), supplier.stateCode, location.store.stateCode);
      const number = await nextDocNumber(tx, tenantId, "GRN", location.store.code);
      const grn = await tx.goodsReceipt.create({
        data: {
          tenantId, number, storeId: location.storeId, locationId: location.id, supplierId: supplier.id, poId: po?.id ?? null,
          supplierInvoiceNo: dto.supplierInvoiceNo || null, invoiceDate: toDate(dto.invoiceDate), notes: dto.notes || null,
          taxablePaise: totals.taxable, cgstPaise: totals.cgst, sgstPaise: totals.sgst, igstPaise: totals.igst, totalPaise: totals.total, createdBy: p.userId,
        },
      });
      for (const x of prepared) {
        const { batch } = await findOrCreateBatch(tx, tenantId, x.listing.id, { ...x.dto, costPaise: x.cost, supplierId: supplier.id }, p.userId);
        await tx.goodsReceiptLine.create({
          data: { tenantId, grnId: grn.id, poLineId: x.poLine?.id ?? null, tenantProductId: x.listing.id, batchId: batch.id, qty: x.dto.qty, unitCostPaise: x.cost, gstPct: x.gstPct },
        });
        await this.ledger.move(tx, { tenantId, batchId: batch.id, locationId: location.id, type: "RECEIPT", qty: x.dto.qty, refType: "GRN", refId: grn.id, actorId: p.userId });
        if (x.poLine) await tx.purchaseOrderLine.update({ where: { id: x.poLine.id }, data: { receivedQty: { increment: x.dto.qty } } });
      }
      let poStatus: string | null = null;
      if (po) {
        const lines = await tx.purchaseOrderLine.findMany({ where: { poId: po.id } });
        poStatus = poStatusAfterReceipt(lines.map((l) => ({ qty: num(l.qty)!, receivedQty: num(l.receivedQty)! })));
        await tx.purchaseOrder.update({ where: { id: po.id }, data: { status: poStatus as PoStatus } });
      }
      await this.audit.write(tx, {
        tenantId, action: "grn.create", entity: "goods_receipt", entityId: grn.id,
        after: { number, poId: po?.id ?? null, totalPaise: totals.total, lines: prepared.length, warningsAcknowledged: warnings.map((w) => w.code) },
      });
      await emit(tx, tenantId, "grn.posted", { grnId: grn.id, number, storeId: location.storeId, poId: po?.id ?? null });
      return { id: grn.id, number, totalPaise: totals.total, poStatus, warnings };
    });
  }
}

// ------------------------------------------------------------------ controller

@ApiTags("purchasing")
@ApiBearerAuth()
@Controller()
export class PurchasingController {
  constructor(private readonly svc: PurchasingService) {}

  @Get("suppliers") @RequirePermissions("suppliers.read")
  suppliers() { return this.svc.suppliers(); }

  @Post("suppliers") @RequirePermissions("suppliers.manage")
  createSupplier(@Body() dto: SupplierDto) { return this.svc.createSupplier(dto); }

  @Patch("suppliers/:id") @RequirePermissions("suppliers.manage")
  updateSupplier(@Param("id", ParseUUIDPipe) id: string, @Body() dto: SupplierUpdateDto) { return this.svc.updateSupplier(id, dto); }

  @Get("purchase-orders") @RequirePermissions("purchases.create")
  @ApiOperation({ summary: "Purchase orders for your stores" })
  listPos(@Query() q: PoQuery) { return this.svc.listPos(q); }

  @Post("purchase-orders") @RequirePermissions("purchases.create")
  @ApiOperation({ summary: "Raise a purchase order; GST from the HSN table, costs default from the catalogue" })
  createPo(@Body() dto: PoCreateDto) { return this.svc.createPo(dto); }

  @Get("purchase-orders/:id") @RequirePermissions("purchases.create")
  getPo(@Param("id", ParseUUIDPipe) id: string) { return this.svc.getPo(id); }

  @Patch("purchase-orders/:id") @RequirePermissions("purchases.create")
  @ApiOperation({ summary: "Edit a draft order" })
  updatePo(@Param("id", ParseUUIDPipe) id: string, @Body() dto: PoUpdateDto) { return this.svc.updatePo(id, dto); }

  @Post("purchase-orders/:id/actions") @RequirePermissions("purchases.create")
  @ApiOperation({ summary: "submit · approve · reject · cancel · close (approve and reject need purchases.approve)" })
  poAction(@Param("id", ParseUUIDPipe) id: string, @Body() dto: PoActionDto) { return this.svc.poAction(id, dto); }

  @Get("goods-receipts") @RequirePermissions("goods.receive")
  listGrns(@Query() q: GrnQuery) { return this.svc.listGrns(q); }

  @Post("goods-receipts") @RequirePermissions("goods.receive")
  @ApiOperation({ summary: "Receive goods against a PO or directly; 409 OVER_RECEIPT, 422 DATE_WARNINGS" })
  receive(@Body() dto: GrnCreateDto) { return this.svc.receive(dto); }

  @Get("goods-receipts/:id") @RequirePermissions("goods.receive")
  getGrn(@Param("id", ParseUUIDPipe) id: string) { return this.svc.getGrn(id); }
}
