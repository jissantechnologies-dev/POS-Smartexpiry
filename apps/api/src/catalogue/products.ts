import { Body, Controller, Get, Injectable, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import { IsBoolean, IsIn, IsInt, IsISO8601, IsNumber, IsOptional, IsString, Length, Matches, Max, MaxLength, Min } from "class-validator";
import type { Product, Tx } from "@smartexpiry/db";
import {
  classifyCode, displayGtin, isValidHsn, normalizeGtin, productMatchKey, resolveTaxRate, type ScannedCode,
} from "@smartexpiry/shared";
import { DbService } from "../db/db.service.js";
import { AuditService } from "../common/infra.js";
import { AppError, Problems } from "../common/problem.js";
import { currentStaff } from "../common/context.js";
import { RequirePermissions } from "../auth/decorators.js";
import { addDays, countBy, fieldError, loadTaxRates, num, todayIst, toDate, ymd } from "./common.js";

const UOMS = ["PCS", "KG", "L"] as const;
const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);

// ------------------------------------------------------------------ DTOs

export class ProductProposeDto {
  @ApiPropertyOptional({ example: "8901262150040", description: "EAN-8, UPC-A, EAN-13 or GTIN-14" })
  @IsOptional() @Matches(/^\d{8,14}$/, { message: "Barcodes are 8 to 14 digits." }) gtin?: string;
  @ApiProperty({ example: "Amul Taaza Toned Milk" }) @Transform(trim) @IsString() @Length(2, 120) name: string;
  @ApiPropertyOptional({ example: "Amul" }) @IsOptional() @Transform(trim) @IsString() @MaxLength(60) brand?: string;
  @ApiPropertyOptional({ example: "Dairy" }) @IsOptional() @Transform(trim) @IsString() @MaxLength(60) category?: string;
  @ApiPropertyOptional({ example: "0401" }) @IsOptional() @Matches(/^(\d{4}|\d{6}|\d{8})$/, { message: "HSN is 4, 6 or 8 digits." }) hsnCode?: string;
  @ApiPropertyOptional({ enum: UOMS, default: "PCS" }) @IsOptional() @IsIn(UOMS) uom?: (typeof UOMS)[number];
  @ApiPropertyOptional({ example: "500 ml" }) @IsOptional() @Transform(trim) @IsString() @MaxLength(30) netQuantity?: string;
  @ApiPropertyOptional({ example: 3 }) @IsOptional() @IsInt() @Min(1) @Max(3650) typicalShelfLifeDays?: number;
  @ApiPropertyOptional({ description: "Create even though similar products exist (after the user has looked at them)" })
  @IsOptional() @IsBoolean() confirmNew?: boolean;
}

export class ProductUpdateDto {
  @ApiPropertyOptional() @IsOptional() @Matches(/^\d{8,14}$/, { message: "Barcodes are 8 to 14 digits." }) gtin?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @Length(2, 120) name?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(60) brand?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(60) category?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^(\d{4}|\d{6}|\d{8})$/, { message: "HSN is 4, 6 or 8 digits." }) hsnCode?: string;
  @ApiPropertyOptional({ enum: UOMS }) @IsOptional() @IsIn(UOMS) uom?: (typeof UOMS)[number];
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(30) netQuantity?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(3650) typicalShelfLifeDays?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isVerified?: boolean;
}

export class ProductSearchQuery {
  @ApiProperty({ example: "amul milk" }) @IsString() @Length(1, 80) q: string;
}

export class LookupQuery {
  @ApiProperty({ example: "8901262150040", description: "Whatever the scanner returned: GTIN, GS1 string, scale label or store code" })
  @IsString() @Length(2, 120) code: string;
}

export class AdminProductQuery {
  @ApiPropertyOptional({ enum: ["unverified", "all"], default: "all" }) @IsOptional() @IsIn(["unverified", "all"]) status?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) q?: string;
}

export class TaxRateCreateDto {
  @ApiProperty({ example: "1905" }) @Matches(/^(\d{4}|\d{6}|\d{8})$/, { message: "HSN is 4, 6 or 8 digits." }) hsnCode: string;
  @ApiProperty({ example: "Biscuits" }) @Transform(trim) @IsString() @Length(2, 160) description: string;
  @ApiProperty({ example: 5 }) @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100) ratePct: number;
  @ApiPropertyOptional({ example: 0 }) @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(400) cessPct?: number;
  @ApiProperty({ example: "2026-04-01", description: "The rate in force before this date (if any) ends the day before" })
  @IsISO8601({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) effectiveFrom: string;
}

export class TaxResolveQuery {
  @ApiProperty({ example: "19053100" }) @Matches(/^\d{4,8}$/) hsn: string;
  @ApiPropertyOptional({ example: "2026-12-02" }) @IsOptional() @IsISO8601({ strict: true }) on?: string;
}

// ------------------------------------------------------------------ serialisers

export function serializeProduct(p: Product) {
  return {
    id: p.id, gtin: p.gtin ? displayGtin(p.gtin) : null, name: p.name, brand: p.brand, category: p.category,
    hsnCode: p.hsnCode, uom: p.uom, netQuantity: p.netQuantity, typicalShelfLifeDays: p.typicalShelfLifeDays,
    isVerified: p.isVerified, proposedByTenant: p.createdByTenantId, createdAt: p.createdAt, updatedAt: p.updatedAt,
  };
}

function gtinOrThrow(raw: string, field = "gtin"): string {
  const g = normalizeGtin(raw);
  if (!g) throw fieldError(field, "This barcode's check digit is wrong. Scan it again or check the digits.");
  return g;
}

/** Products a tenant can use: verified ones, plus its own proposals awaiting review. */
function visibleTo(tenantId: string | null) {
  return tenantId ? { OR: [{ isVerified: true }, { createdByTenantId: tenantId }] } : {};
}

// ------------------------------------------------------------------ service

@Injectable()
export class ProductsService {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  /** Trigram matches on brand + name + quantity (FR-PRD-03). */
  private async similar(tx: Tx, key: string, threshold: number, limit = 8) {
    const rows = await tx.$queryRaw<{ id: string; score: number }[]>`
      SELECT id, similarity(match_key, ${key})::float8 AS score FROM products
      WHERE similarity(match_key, ${key}) >= ${threshold}
      ORDER BY score DESC, name LIMIT ${limit}`;
    return rows;
  }

  async search(q: string) {
    const tenantId = currentStaff().tenantId;
    const text = q.trim();
    const gtin = /^\d{8,14}$/.test(text) ? normalizeGtin(text) : null;
    const key = productMatchKey({ name: text });
    return this.db.tx(async (tx) => {
      const hits = await tx.$queryRaw<{ id: string; score: number }[]>`
        SELECT id, GREATEST(similarity(match_key, ${key}), word_similarity(${key}, match_key))::float8 AS score FROM products
        WHERE match_key % ${key} OR ${key} <% match_key OR name ILIKE ${`%${text}%`} OR gtin = ${gtin}
        ORDER BY (gtin = ${gtin}) DESC NULLS LAST, score DESC, name LIMIT 40`;
      const products = await tx.product.findMany({ where: { id: { in: hits.map((h) => h.id) }, ...visibleTo(tenantId) } });
      const listed = tenantId
        ? await tx.tenantProduct.findMany({ where: { productId: { in: products.map((p) => p.id) } }, select: { id: true, productId: true } })
        : [];
      const order = new Map(hits.map((h, i) => [h.id, i]));
      return products
        .sort((a, b) => order.get(a.id)! - order.get(b.id)!)
        .slice(0, 20)
        .map((p) => ({ ...serializeProduct(p), listingId: listed.find((l) => l.productId === p.id)?.id ?? null }));
    });
  }

  /**
   * One entry point for anything a scanner returns. For a tenant it also returns the
   * catalogue listing, so the caller knows whether to sell, add a batch, or add to catalogue.
   */
  async lookup(raw: string) {
    const tenantId = currentStaff().tenantId;
    const code: ScannedCode = classifyCode(raw);
    return this.db.tx(async (tx) => {
      let product: Product | null = null;
      let listingId: string | null = null;
      if (code.kind === "gtin" || (code.kind === "gs1" && code.gtin)) {
        const gtin = code.kind === "gtin" ? code.gtin : code.gtin!;
        product = await tx.product.findFirst({ where: { gtin, ...visibleTo(tenantId) } });
      } else if (tenantId && (code.kind === "scale" || code.kind === "store")) {
        const value = code.kind === "scale" ? code.label.plu : code.code;
        const listing = await tx.tenantProduct.findFirst({
          where: code.kind === "scale" ? { plu: value } : { OR: [{ sku: value }, { plu: value }, { aliases: { has: value } }] },
          include: { product: true },
        });
        if (listing) { product = listing.product; listingId = listing.id; }
      }
      if (product && tenantId && !listingId) {
        listingId = (await tx.tenantProduct.findFirst({ where: { productId: product.id }, select: { id: true } }))?.id ?? null;
      }
      return {
        code: code.kind === "gs1" ? { kind: "gs1", ...code.data, gtin: code.gtin ? displayGtin(code.gtin) : null } : code.kind === "gtin" ? { kind: "gtin", gtin: displayGtin(code.gtin) } : code,
        product: product ? serializeProduct(product) : null,
        listingId,
      };
    });
  }

  /**
   * A retailer adds a product the master doesn't have. It is usable by that retailer at once
   * and waits for platform verification. Near-duplicates are shown before anything is created.
   */
  async propose(dto: ProductProposeDto) {
    const p = currentStaff();
    const tenantId = p.tenantId;
    if (!tenantId) throw Problems.forbidden("Choose a business first.");
    const gtin = dto.gtin ? gtinOrThrow(dto.gtin) : null;
    const matchKey = productMatchKey({ brand: dto.brand, name: dto.name, netQuantity: dto.netQuantity });
    return this.db.tx(async (tx) => {
      if (gtin) {
        const same = await tx.product.findUnique({ where: { gtin } });
        if (same) {
          throw new AppError(409, "GTIN_EXISTS", "A product with this barcode is already in the master.", { product: serializeProduct(same) });
        }
      }
      if (!dto.confirmNew) {
        const hits = await this.similar(tx, matchKey, 0.5);
        const candidates = await tx.product.findMany({ where: { id: { in: hits.map((h) => h.id) }, ...visibleTo(tenantId) } });
        if (candidates.length) {
          throw new AppError(409, "POSSIBLE_DUPLICATE", "Similar products already exist. Use one of them, or confirm this is a different product.", {
            candidates: candidates.map((c) => ({ ...serializeProduct(c), score: hits.find((h) => h.id === c.id)!.score })).sort((a, b) => b.score - a.score),
          });
        }
      }
      const product = await tx.product.create({
        data: {
          gtin, name: dto.name, brand: dto.brand || null, category: dto.category || null, hsnCode: dto.hsnCode ?? null,
          uom: dto.uom ?? "PCS", netQuantity: dto.netQuantity || null, typicalShelfLifeDays: dto.typicalShelfLifeDays ?? null,
          isVerified: false, matchKey, createdByTenantId: tenantId,
        },
      });
      await this.audit.write(tx, { tenantId, action: "product.propose", entity: "product", entityId: product.id, after: product });
      return serializeProduct(product);
    });
  }

  // ---------------------------------------------------------------- platform

  async adminList(q: AdminProductQuery) {
    return this.db.tx(async (tx) => {
      const text = q.q?.trim();
      const products = await tx.product.findMany({
        where: {
          ...(q.status === "unverified" ? { isVerified: false } : {}),
          ...(text ? { OR: [{ name: { contains: text, mode: "insensitive" } }, { brand: { contains: text, mode: "insensitive" } }, { gtin: { contains: text } }] } : {}),
        },
        orderBy: [{ isVerified: "asc" }, { createdAt: "desc" }],
        take: 200,
      });
      const listingsGrouped = await tx.tenantProduct.groupBy({ by: ["productId"], where: { productId: { in: products.map((p) => p.id) } }, _count: { _all: true } });
      const listings = countBy(listingsGrouped, "productId");
      const tenantIds = [...new Set(products.map((p) => p.createdByTenantId).filter((t): t is string => !!t))];
      const tenants = await tx.tenant.findMany({ where: { id: { in: tenantIds } }, select: { id: true, legalName: true } });
      return products.map((p) => ({
        ...serializeProduct(p), retailers: listings.get(p.id) ?? 0,
        proposedBy: tenants.find((t) => t.id === p.createdByTenantId)?.legalName ?? null,
      }));
    });
  }

  async adminUpdate(id: string, dto: ProductUpdateDto) {
    const gtin = dto.gtin ? gtinOrThrow(dto.gtin) : undefined;
    return this.db.tx(async (tx) => {
      const before = await tx.product.findUnique({ where: { id } });
      if (!before) throw Problems.notFound("Product");
      const merged = { brand: dto.brand ?? before.brand, name: dto.name ?? before.name, netQuantity: dto.netQuantity ?? before.netQuantity };
      const after = await tx.product.update({
        where: { id },
        data: {
          gtin, name: dto.name, brand: dto.brand, category: dto.category, hsnCode: dto.hsnCode, uom: dto.uom,
          netQuantity: dto.netQuantity, typicalShelfLifeDays: dto.typicalShelfLifeDays, isVerified: dto.isVerified,
          matchKey: productMatchKey(merged),
        },
      });
      const action = dto.isVerified === true && !before.isVerified ? "product.verify" : "product.update";
      await this.audit.write(tx, { tenantId: null, action, entity: "product", entityId: id, before, after });
      return serializeProduct(after);
    });
  }

  // ---------------------------------------------------------------- GST

  async taxRates() {
    const today = todayIst();
    return this.db.tx(async (tx) => {
      const rows = await tx.taxRate.findMany({ orderBy: [{ hsnCode: "asc" }, { effectiveFrom: "desc" }] });
      return rows.map((r) => {
        const from = ymd(r.effectiveFrom)!;
        const to = ymd(r.effectiveTo);
        return {
          id: r.id, hsnCode: r.hsnCode, description: r.description, ratePct: num(r.ratePct), cessPct: num(r.cessPct),
          effectiveFrom: from, effectiveTo: to, inForce: from <= today && (!to || to >= today),
        };
      });
    });
  }

  async resolve(hsn: string, on?: string) {
    const day = on?.slice(0, 10) ?? todayIst();
    const rates = await this.db.tx(loadTaxRates);
    const r = resolveTaxRate(rates, hsn, day);
    if (!r) throw new AppError(404, "NO_TAX_RATE", `No GST rate is set up for HSN ${hsn} on ${day}.`);
    return { ...r, hsnRequested: hsn, on: day };
  }

  /** Adds a rate from a date. The rate in force before then ends the day before (FR-TAX dates, never hard-coded). */
  async addTaxRate(dto: TaxRateCreateDto) {
    if (!isValidHsn(dto.hsnCode)) throw fieldError("hsnCode", "HSN is 4, 6 or 8 digits.");
    return this.db.tx(async (tx) => {
      const open = await tx.taxRate.findFirst({ where: { hsnCode: dto.hsnCode, effectiveTo: null } });
      if (open && ymd(open.effectiveFrom)! >= dto.effectiveFrom) {
        throw fieldError("effectiveFrom", `The current rate for ${dto.hsnCode} starts ${ymd(open.effectiveFrom)}. A new rate must start after that.`);
      }
      if (open) await tx.taxRate.update({ where: { id: open.id }, data: { effectiveTo: toDate(addDays(dto.effectiveFrom, -1)) } });
      const row = await tx.taxRate.create({
        data: {
          hsnCode: dto.hsnCode, description: dto.description, ratePct: dto.ratePct, cessPct: dto.cessPct ?? 0,
          effectiveFrom: toDate(dto.effectiveFrom)!,
        },
      });
      await this.audit.write(tx, {
        tenantId: null, action: "tax_rate.create", entity: "tax_rate", entityId: row.id,
        before: open ? { id: open.id, ratePct: num(open.ratePct), effectiveFrom: ymd(open.effectiveFrom) } : null,
        after: { hsnCode: row.hsnCode, ratePct: dto.ratePct, cessPct: dto.cessPct ?? 0, effectiveFrom: dto.effectiveFrom },
      });
      return { id: row.id, hsnCode: row.hsnCode, ratePct: num(row.ratePct), cessPct: num(row.cessPct), effectiveFrom: dto.effectiveFrom, closedPrevious: open?.id ?? null };
    });
  }
}

// ------------------------------------------------------------------ controllers

@ApiTags("products")
@ApiBearerAuth()
@Controller()
export class ProductsController {
  constructor(private readonly svc: ProductsService) {}

  @Get("products/lookup")
  @ApiOperation({ summary: "Identify a scanned code: GTIN, GS1 (batch and expiry), scale label or store code" })
  lookup(@Query() q: LookupQuery) { return this.svc.lookup(q.code); }

  @Get("products/search")
  @ApiOperation({ summary: "Search the product master by name, brand or barcode (trigram)" })
  search(@Query() q: ProductSearchQuery) { return this.svc.search(q.q); }

  @Post("products") @RequirePermissions("products.propose")
  @ApiOperation({ summary: "Propose a new product; returns 409 POSSIBLE_DUPLICATE with candidates unless confirmNew" })
  propose(@Body() dto: ProductProposeDto) { return this.svc.propose(dto); }

  @Get("tax-rates")
  @ApiOperation({ summary: "GST rate table with effective dates" })
  taxRates() { return this.svc.taxRates(); }

  @Get("tax-rates/resolve")
  @ApiOperation({ summary: "GST rate for an HSN on a date (longest prefix wins)" })
  resolve(@Query() q: TaxResolveQuery) { return this.svc.resolve(q.hsn, q.on); }

  @Get("admin/products") @RequirePermissions("platform.products.manage")
  @ApiOperation({ summary: "Product master, unverified proposals first" })
  adminList(@Query() q: AdminProductQuery) { return this.svc.adminList(q); }

  @Patch("admin/products/:id") @RequirePermissions("platform.products.manage")
  @ApiOperation({ summary: "Edit or verify a master product" })
  adminUpdate(@Param("id", ParseUUIDPipe) id: string, @Body() dto: ProductUpdateDto) { return this.svc.adminUpdate(id, dto); }

  @Post("admin/tax-rates") @RequirePermissions("platform.tax.manage")
  @ApiOperation({ summary: "Add a GST rate from a date; the previous rate is closed the day before" })
  addTaxRate(@Body() dto: TaxRateCreateDto) { return this.svc.addTaxRate(dto); }
}
