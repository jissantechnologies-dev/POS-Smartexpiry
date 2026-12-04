import { randomUUID } from "node:crypto";
import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Query, Req, Res } from "@nestjs/common";
import { ApiBody, ApiHeader, ApiOperation, ApiProperty, ApiPropertyOptional, ApiSecurity, ApiTags } from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";
import { Transform, Type, plainToInstance } from "class-transformer";
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsISO8601, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested, validate,
} from "class-validator";
import type { Request, Response } from "express";
import { Prisma, type Tx } from "@smartexpiry/db";
import {
  IMPORT_MAX_ATTEMPTS, IMPORT_STATUSES, PAYMENT_METHODS, SIGNATURE_WINDOW_SEC, applyFieldMapping, computeSale, externalItemKey, importRetryDelayMs, ipAllowed,
  isValidGstin, normalizeGtin, normalizeIndianMobile, parseGs1, placeOfSupply, round3, rupeesToPaise, saleLineProblem,
  type FieldMapping, type ImportStatus, type PaymentMethod,
} from "@smartexpiry/shared";
import { CONFIG, type AppConfig } from "../config.js";
import { DbService } from "../db/db.service.js";
import { ReminderPlanner } from "../notify/planner.js";
import { AuditService, RedisService } from "../common/infra.js";
import { AppError, Problems, validationException } from "../common/problem.js";
import { currentRequest } from "../common/context.js";
import { Public, RequirePermissions } from "../auth/decorators.js";
import { StockLedger, emit, fieldError, loadTaxRates, num, tenantIdOrThrow, toDate } from "../catalogue/common.js";
import { gstFor } from "../pos/terminals.js";
import { allocateFefo, issue, istDay, linkToHousehold, type Issue } from "../pos/sales.js";
import { IntegrationQueue } from "./queue.js";
import { IntegrationSecrets, WebhooksService } from "./webhooks.js";
import { SecretBox, sha256, signatureMatches } from "./secrets.js";

const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);

/* ================================================================ the bill a POS sends (FR-INT-02) */

export class ImportLineDto {
  @ApiPropertyOptional({ example: "8901262150040", description: "EAN/UPC/GTIN on the pack" }) @IsOptional() @Transform(trim) @IsString() @MaxLength(20) gtin?: string;
  @ApiPropertyOptional({ example: "LOOSE-TOMATO", description: "Your item code: matched to SKU, PLU or alias, then to manual mappings" }) @IsOptional() @Transform(trim) @IsString() @MaxLength(60) itemCode?: string;
  @ApiPropertyOptional({ example: "(01)08901058000290(17)270331(10)L4421", description: "GS1 element string or DataMatrix content (gives GTIN, batch and expiry)" }) @IsOptional() @IsString() @MaxLength(120) gs1?: string;
  @ApiPropertyOptional({ example: "Amul Taaza Toned Milk 500 ml" }) @IsOptional() @Transform(trim) @IsString() @MaxLength(200) name?: string;
  @ApiProperty({ example: 2 }) @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001) @Max(100_000) qty: number;
  @ApiProperty({ example: 28, description: "Rupees per unit, including GST" }) @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(10_000_000) unitPrice: number;
  @ApiPropertyOptional({ example: 5, description: "Defaults to the GST table rate for the item's HSN" }) @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100) gstPct?: number;
  @ApiPropertyOptional({ description: "Rupees off this line" }) @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) discount?: number;
  @ApiPropertyOptional({ example: "TZ2611B" }) @IsOptional() @Transform(trim) @IsString() @MaxLength(40) batch?: string;
  @ApiPropertyOptional({ example: "2026-12-04" }) @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) expiry?: string;
}
export class ImportPaymentDto {
  @ApiProperty({ enum: PAYMENT_METHODS }) @IsIn(PAYMENT_METHODS) method: PaymentMethod;
  @ApiProperty({ example: 185, description: "Rupees" }) @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) amount: number;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(40) reference?: string;
}
export class ImportCustomerDto {
  @ApiPropertyOptional({ example: "+919845012345" }) @IsOptional() @IsString() @MaxLength(20) mobile?: string;
}
export class ImportBuyerDto {
  @ApiProperty({ example: "29AAGCS4410M1Z8" }) @Transform(trim) @IsString() @MaxLength(15) gstin: string;
  @ApiProperty() @Transform(trim) @IsString() @MaxLength(120) name: string;
}
export class ImportTotalsDto {
  @ApiProperty({ example: 185, description: "Amount charged, rupees" }) @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) gross: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsNumber() net?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsNumber() tax?: number;
}
export class ImportDto {
  @ApiProperty({ example: "KRM/25-26/000482", description: "Your bill's unique id. Sending it again never creates a second bill." })
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(64) externalTxnId: string;
  @ApiPropertyOptional({ example: "RSP", description: "Our store code; defaults to the connection's store" }) @IsOptional() @Transform(trim) @IsString() @MaxLength(6) storeCode?: string;
  @ApiPropertyOptional({ description: "Invoice number printed on the bill; defaults to externalTxnId" }) @IsOptional() @Transform(trim) @IsString() @MaxLength(40) invoiceNo?: string;
  @ApiProperty({ example: "2026-12-01T18:42:10+05:30" }) @IsISO8601() billedAt: string;
  @ApiPropertyOptional({ type: ImportCustomerDto }) @IsOptional() @ValidateNested() @Type(() => ImportCustomerDto) customer?: ImportCustomerDto;
  @ApiPropertyOptional({ type: ImportBuyerDto, description: "For B2B bills" }) @IsOptional() @ValidateNested() @Type(() => ImportBuyerDto) buyer?: ImportBuyerDto;
  @ApiProperty({ type: [ImportLineDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(300) @ValidateNested({ each: true }) @Type(() => ImportLineDto) lines: ImportLineDto[];
  @ApiPropertyOptional({ description: "Rupees off the whole bill" }) @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) billDiscount?: number;
  @ApiPropertyOptional({ type: [ImportPaymentDto] }) @IsOptional() @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => ImportPaymentDto) payments?: ImportPaymentDto[];
  @ApiPropertyOptional({ type: ImportTotalsDto }) @IsOptional() @ValidateNested() @Type(() => ImportTotalsDto) totals?: ImportTotalsDto;
}

/** Validates after field mapping, so a POS can use its own names. Unknown fields are dropped, not refused. */
async function parseImport(raw: unknown): Promise<ImportDto> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new AppError(400, "VALIDATION_FAILED", "Send the bill as a JSON object.");
  const dto = plainToInstance(ImportDto, raw);
  const errors = await validate(dto, { whitelist: true, forbidUnknownValues: false });
  if (errors.length) throw validationException(errors);
  dto.lines.forEach((l, i) => {
    if (!l.gtin && !l.itemCode && !l.gs1 && !l.name) throw fieldError(`lines.${i}.itemCode`, "Each line needs a gtin, itemCode, gs1 or name.");
  });
  return dto;
}

/* ================================================================ signed requests */

export interface InboundAuth { connectionId: string; tenantId: string; fieldMapping: FieldMapping; defaultStoreId: string | null }
const USABLE = new Set(["TRIAL", "ACTIVE", "PAST_DUE"]);

/**
 * Integration requests carry an API key, a timestamp and an HMAC-SHA256 signature of
 * "<timestamp>.<raw body>" made with the connection's secret (FR-INT-01). The window is 5
 * minutes, so a captured request can't be replayed later.
 */
@Injectable()
export class InboundAuthService {
  constructor(private readonly db: DbService, private readonly secrets: IntegrationSecrets, private readonly redis: RedisService, @Inject(CONFIG) private readonly config: AppConfig) {}

  async verify(req: Request & { rawBody?: Buffer }): Promise<InboundAuth> {
    const key = String(req.headers["x-se-key"] ?? "");
    const ts = String(req.headers["x-se-timestamp"] ?? "");
    const sig = String(req.headers["x-se-signature"] ?? "");
    const denied = () => new AppError(401, "INTEGRATION_AUTH_FAILED", "The API key, timestamp or signature is wrong. See the integration guide.");
    if (!key.startsWith("sk_") || key.length > 100) throw denied();
    const [c] = await this.db.prisma.$queryRaw<{
      id: string; tenant_id: string; secret_enc: string; ip_allowlist: string[] | null; field_mapping: FieldMapping; default_store_id: string | null;
      is_active: boolean; tenant_status: string; offering: string;
    }[]>`SELECT * FROM integration_connection_by_key(${sha256(key)})`;
    if (!c || !c.is_active) throw denied();
    if (!USABLE.has(c.tenant_status)) throw new AppError(403, "TENANT_INACTIVE", "This business account is not active.");
    if (c.offering === "POS") throw new AppError(403, "OFFERING_NOT_INCLUDED", "This business's plan doesn't include the integration module.");
    if (!ipAllowed(req.ip, c.ip_allowlist ?? [])) throw new AppError(403, "IP_NOT_ALLOWED", `Requests from ${req.ip} aren't on this connection's allowlist.`);
    const t = Number(ts);
    if (!/^\d{9,11}$/.test(ts) || Math.abs(Date.now() / 1000 - t) > SIGNATURE_WINDOW_SEC) {
      throw new AppError(401, "SIGNATURE_EXPIRED", `X-SE-Timestamp must be the current Unix time in seconds (within ${SIGNATURE_WINDOW_SEC / 60} minutes). Check the POS clock.`);
    }
    if (SecretBox.isUnset(c.secret_enc) || !signatureMatches(this.secrets.open(c.secret_enc), ts, req.rawBody ?? Buffer.alloc(0), sig)) throw denied();
    await this.redis.hit(`int:rl:${c.id}`, this.config.integrations.requestsPerMinute, 60, "Too many requests for this connection. Slow down and retry.");
    return { connectionId: c.id, tenantId: c.tenant_id, fieldMapping: c.field_mapping ?? {}, defaultStoreId: c.default_store_id };
  }
}

/* ================================================================ imports */

type ImportRow = Prisma.ImportedTransactionGetPayload<{ include: { connection: true } }>;
interface Resolved { tenantProductId: string; name: string; batchNo?: string; expiry?: string; gtin?: string }
const CLAIMABLE: ImportStatus[] = ["RECEIVED", "RETRYING", "PROCESSING"];

function errorText(e: unknown): string {
  if (e instanceof AppError) {
    const errs = (e.extra.errors as { field: string; message: string }[] | undefined) ?? [];
    return errs.length ? `${e.message} ${errs.map((x) => `${x.field}: ${x.message}`).join("; ")}` : e.message;
  }
  return `Internal error: ${(e as Error).message ?? String(e)}`;
}

@Injectable()
export class ImportsService {
  constructor(
    private readonly db: DbService, private readonly queue: IntegrationQueue, private readonly webhooks: WebhooksService,
    private readonly ledger: StockLedger, private readonly audit: AuditService, private readonly planner: ReminderPlanner, @Inject(CONFIG) private readonly config: AppConfig,
  ) {
    queue.register("import", (id, tenantId) => this.process(id, tenantId));
  }

  /* ---------------------------------------------------------------- receiving (UC-05) */

  private summary(r: { id: string; externalTxnId: string; status: string; saleId: string | null; result: unknown; lastError: string | null; receivedAt: Date; processedAt: Date | null }) {
    return { importId: r.id, externalTxnId: r.externalTxnId, status: r.status, saleId: r.saleId, result: r.result, error: r.lastError, receivedAt: r.receivedAt, processedAt: r.processedAt };
  }

  /** 202 for a new bill, 200 with the original result for a repeat (FR-INT-03), 409 if a repeat differs. */
  async receive(auth: InboundAuth, idempotencyKey: string | undefined, raw: Buffer, body: unknown): Promise<{ status: number; body: object }> {
    if (!idempotencyKey || !/^[\x21-\x7e]{1,128}$/.test(idempotencyKey)) {
      throw new AppError(400, "IDEMPOTENCY_KEY_REQUIRED", "Send an Idempotency-Key header (1 to 128 visible characters) with every bill, and the same key when you retry it.");
    }
    const dto = await parseImport(applyFieldMapping(body, auth.fieldMapping));
    const hash = sha256(raw);
    const { tenantId, connectionId } = auth;

    const repeat = async () => {
      const prior = await this.db.as({ tenantId }, (tx) => tx.importedTransaction.findFirst({
        where: { connectionId, OR: [{ idempotencyKey }, { externalTxnId: dto.externalTxnId }] }, orderBy: { receivedAt: "asc" },
      }));
      if (!prior) return null;
      if (prior.payloadHash !== hash) {
        const which = prior.idempotencyKey === idempotencyKey ? "this Idempotency-Key" : `externalTxnId ${dto.externalTxnId}`;
        throw new AppError(409, "IDEMPOTENCY_CONFLICT", `A different bill was already sent with ${which}. Use a new key for a new bill; resend a bill exactly as it was first sent.`, { importId: prior.id });
      }
      return { status: 200, body: { ...this.summary(prior), duplicate: true } };
    };
    const seen = await repeat();
    if (seen) return seen;

    let row;
    try {
      row = await this.db.as({ tenantId }, async (tx) => {
        let storeId = auth.defaultStoreId;
        if (dto.storeCode) {
          const store = await tx.store.findFirst({ where: { code: dto.storeCode.toUpperCase(), isActive: true }, select: { id: true } });
          if (!store) throw fieldError("storeCode", `There's no active store with code ${dto.storeCode} in this business.`);
          storeId = store.id;
        }
        if (!storeId) throw fieldError("storeCode", "Send storeCode, or set a default store on this connection.");
        await tx.integrationConnection.updateMany({ where: { id: connectionId, OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: new Date(Date.now() - 60_000) } }] }, data: { lastUsedAt: new Date() } });
        return tx.importedTransaction.create({
          data: { tenantId, connectionId, externalTxnId: dto.externalTxnId, idempotencyKey, payloadHash: hash, payload: JSON.parse(JSON.stringify(dto)) as Prisma.InputJsonValue, storeId },
        });
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        const again = await repeat(); // two copies raced; the other one won
        if (again) return again;
      }
      throw e;
    }
    await this.queue.add("import", row.id, tenantId);
    return { status: 202, body: this.summary(row) };
  }

  async status(auth: InboundAuth, q: { externalTxnId?: string; importId?: string }) {
    if (!q.externalTxnId && !q.importId) throw fieldError("externalTxnId", "Give externalTxnId or importId.");
    const row = await this.db.as({ tenantId: auth.tenantId }, (tx) => tx.importedTransaction.findFirst({
      where: { connectionId: auth.connectionId, ...(q.importId ? { id: q.importId } : { externalTxnId: q.externalTxnId }) },
    }));
    if (!row) throw Problems.notFound("Bill");
    return this.summary(row);
  }

  /* ---------------------------------------------------------------- processing (worker) */

  /** One attempt at importing a bill. Locked, so a duplicate job or a sweep can't run it twice. */
  async process(id: string, tenantId: string) {
    let deliveries: (string | null)[] = [];
    try {
      deliveries = await this.db.as({ tenantId }, async (tx) => {
        const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM imported_transactions WHERE id = ${id}::uuid FOR UPDATE SKIP LOCKED`;
        if (!locked.length) return [];
        const imp = await tx.importedTransaction.findUnique({ where: { id }, include: { connection: true } });
        if (!imp || !CLAIMABLE.includes(imp.status)) return [];
        if (imp.nextAttemptAt && imp.nextAttemptAt.getTime() > Date.now() + 1000) return [];

        const r = await this.importBill(tx, imp);
        if (r.kind === "needs-mapping") {
          await tx.importedTransaction.update({
            where: { id }, data: { status: "NEEDS_MAPPING", attempts: { increment: 1 }, nextAttemptAt: null, lastError: r.message },
          });
          return [];
        }
        await tx.importedTransaction.update({
          where: { id }, data: { status: "COMPLETED", attempts: { increment: 1 }, nextAttemptAt: null, lastError: null, saleId: r.result.saleId, result: r.result as object, processedAt: new Date() },
        });
        return [await this.webhooks.record(tx, tenantId, imp.connectionId, "import.completed", { importId: id, externalTxnId: imp.externalTxnId, ...r.result })];
      });
    } catch (e) {
      deliveries = await this.failed(id, tenantId, e);
    }
    await this.webhooks.send(deliveries, tenantId);
  }

  /** A problem in the bill itself goes straight to the dead-letter list; anything else is retried with backoff. */
  private async failed(id: string, tenantId: string, e: unknown): Promise<(string | null)[]> {
    const permanent = e instanceof AppError && e.getStatus() < 500;
    return this.db.as({ tenantId }, async (tx) => {
      await tx.$queryRaw`SELECT id FROM imported_transactions WHERE id = ${id}::uuid FOR UPDATE`;
      const imp = await tx.importedTransaction.findUnique({ where: { id } });
      if (!imp || !CLAIMABLE.includes(imp.status)) return [];
      const attempts = imp.attempts + 1;
      const dead = permanent || attempts >= IMPORT_MAX_ATTEMPTS;
      const delay = importRetryDelayMs(attempts) * this.config.integrations.retryScale;
      const message = errorText(e).slice(0, 1000);
      await tx.importedTransaction.update({
        where: { id }, data: { status: dead ? "DEAD" : "RETRYING", attempts, lastError: message, nextAttemptAt: dead ? null : new Date(Date.now() + delay) },
      });
      if (!dead) {
        await this.queue.add("import", id, tenantId, { delayMs: delay, attempt: attempts });
        return [];
      }
      return [await this.webhooks.record(tx, tenantId, imp.connectionId, "import.failed", {
        importId: id, externalTxnId: imp.externalTxnId, code: e instanceof AppError ? e.code : "INTERNAL", error: message, attempts,
      })];
    });
  }

  /** Item matching (FR-INT-04): GTIN or GS1, then SKU/PLU/alias, then this connection's manual mappings. */
  private async resolveItems(tx: Tx, imp: ImportRow, dto: ImportDto) {
    const resolved: (Resolved | "ignored" | null)[] = [];
    const unknown: { key: string; line: ImportLineDto }[] = [];
    for (const l of dto.lines) {
      const gs1 = l.gs1 ? parseGs1(l.gs1) : null;
      const gtin = normalizeGtin(gs1?.gtin ?? l.gtin ?? "") ?? undefined;
      const batchNo = l.batch ?? gs1?.batch;
      const expiry = l.expiry ?? gs1?.expiry ?? gs1?.bestBefore;
      let tp: { id: string; product: { name: string } } | null = null;
      if (gtin) tp = await tx.tenantProduct.findFirst({ where: { product: { gtin } }, select: { id: true, product: { select: { name: true } } } });
      if (!tp && l.itemCode) {
        const code = l.itemCode;
        tp = await tx.tenantProduct.findFirst({ where: { OR: [{ sku: code }, { plu: code }, { aliases: { has: code } }] }, select: { id: true, product: { select: { name: true } } } });
      }
      const key = externalItemKey({ itemCode: l.itemCode, gtin: gtin ?? l.gtin, gs1: l.gs1, name: l.name });
      if (!tp) {
        const m = await tx.itemMapping.findUnique({ where: { connectionId_externalKey: { connectionId: imp.connectionId, externalKey: key } }, include: { tenantProduct: { include: { product: true } } } });
        if (m?.status === "IGNORED") { resolved.push("ignored"); continue; }
        if (m?.status === "MAPPED" && m.tenantProduct) tp = { id: m.tenantProduct.id, product: { name: m.tenantProduct.product.name } };
      }
      if (!tp) { resolved.push(null); unknown.push({ key, line: l }); continue; }
      resolved.push({ tenantProductId: tp.id, name: tp.product.name, batchNo, expiry, gtin });
    }
    return { resolved, unknown };
  }

  private async importBill(tx: Tx, imp: ImportRow): Promise<
    | { kind: "needs-mapping"; message: string }
    | { kind: "done"; result: { saleId: string; invoiceNo: string; totalPaise: number; issues: { code: string; message: string }[]; warnings: string[]; householdItems: number } }
  > {
    const tenantId = imp.tenantId;
    const dto = plainToInstance(ImportDto, imp.payload as object);
    const { resolved, unknown } = await this.resolveItems(tx, imp, dto);

    if (unknown.length) {
      const now = new Date();
      for (const u of unknown) {
        await tx.itemMapping.upsert({
          where: { connectionId_externalKey: { connectionId: imp.connectionId, externalKey: u.key } },
          create: { tenantId, connectionId: imp.connectionId, externalKey: u.key, sampleName: u.line.name ?? null, sampleLine: JSON.parse(JSON.stringify(u.line)) as object },
          update: { seenCount: { increment: 1 }, lastSeenAt: now, ...(u.line.name ? { sampleName: u.line.name } : {}) },
        });
      }
      const names = unknown.map((u) => u.line.name ?? u.line.itemCode ?? u.line.gtin ?? u.line.gs1).slice(0, 5).join(", ");
      return { kind: "needs-mapping", message: `${unknown.length} item${unknown.length === 1 ? "" : "s"} not matched to your catalogue: ${names}. Map ${unknown.length === 1 ? "it" : "them"} in Integrations → Item mapping.` };
    }

    const store = await tx.store.findUnique({ where: { id: imp.storeId! } });
    if (!store) throw new AppError(422, "STORE_GONE", "The bill's store no longer exists.");
    const warnings: string[] = [];
    const issues: Issue[] = [];
    const now = new Date();
    let billedAt = new Date(dto.billedAt);
    if (billedAt > now) billedAt = now;
    const billDay = istDay(billedAt);

    const invoiceNo = (dto.invoiceNo ?? dto.externalTxnId).slice(0, 40);
    const taken = await tx.sale.findFirst({ where: { storeId: store.id, invoiceNo }, select: { id: true } });
    if (taken) throw new AppError(409, "INVOICE_NO_TAKEN", `Invoice number ${invoiceNo} is already used by another bill at ${store.code}. Send a unique invoiceNo.`);

    let customerMobile: string | null = null;
    if (dto.customer?.mobile) {
      customerMobile = normalizeIndianMobile(dto.customer.mobile);
      if (!customerMobile) warnings.push(`Customer mobile ${dto.customer.mobile} isn't a valid Indian mobile; the bill was kept without it.`);
    }
    let buyer: { gstin: string; name: string } | null = null;
    if (dto.buyer) {
      const g = dto.buyer.gstin.toUpperCase();
      if (isValidGstin(g)) buyer = { gstin: g, name: dto.buyer.name };
      else warnings.push(`Buyer GSTIN ${dto.buyer.gstin} isn't valid; the bill was recorded as B2C.`);
    }

    // Lines we track. Items the retailer chose to ignore (carry bags, services) stay out of stock and tax totals.
    const rates = await loadTaxRates(tx);
    const kept = dto.lines.map((l, i) => ({ l, r: resolved[i]! })).filter((x): x is { l: ImportLineDto; r: Resolved } => x.r !== "ignored");
    if (!kept.length) throw new AppError(422, "NOTHING_TO_IMPORT", "Every item on this bill is set to be ignored.");
    const ignoredPaise = dto.lines.reduce((a, l, i) => a + (resolved[i] === "ignored" ? Math.max(0, Math.round(rupeesToPaise(l.unitPrice) * l.qty) - rupeesToPaise(l.discount ?? 0)) : 0), 0);
    const listings = await tx.tenantProduct.findMany({ where: { id: { in: kept.map((k) => k.r.tenantProductId) } }, include: { product: true } });
    const lines = kept.map(({ l, r }, i) => {
      const lst = listings.find((x) => x.id === r.tenantProductId)!;
      const rate = gstFor(rates, lst, billDay);
      const gstPct = l.gstPct ?? rate;
      if (l.gstPct !== undefined && l.gstPct !== rate) issues.push(issue("GST_RATE_CHANGED", { line: i, product: r.name, charged: l.gstPct, rate }, `: ${r.name} ${l.gstPct}% vs ${rate}%`));
      const line = { tenantProductId: lst.id, qty: round3(l.qty), unitPaise: rupeesToPaise(l.unitPrice), gstPct, discountPaise: rupeesToPaise(l.discount ?? 0) || undefined };
      const problem = saleLineProblem(line, lst.product.uom);
      if (problem) throw fieldError(`lines.${dto.lines.indexOf(l)}.qty`, `${r.name}: ${problem}`);
      return { ...line, lst, r };
    });

    const supplyState = placeOfSupply(store.stateCode, buyer?.gstin);
    const calc = computeSale(lines, { billDiscountPaise: rupeesToPaise(dto.billDiscount ?? 0) || undefined, sellerState: store.stateCode, supplyState });
    const t = { ...calc.totals };
    // The POS's own total is what the customer paid. Within a rupee it's just rounding; beyond that, flag it.
    if (dto.totals) {
      const charged = rupeesToPaise(dto.totals.gross) - ignoredPaise;
      const exact = t.payable - t.roundOff;
      if (Math.abs(charged - exact) <= 100) { t.roundOff = charged - exact; t.payable = charged; }
      else issues.push(issue("TOTAL_MISMATCH", { pos: charged, computed: t.payable }, `: POS ₹${(charged / 100).toFixed(2)}, items add up to ₹${(t.payable / 100).toFixed(2)}`));
    }
    const paid = (dto.payments ?? []).reduce((a, p) => a + rupeesToPaise(p.amount), 0);
    if (dto.payments?.length && paid !== t.payable + ignoredPaise) issues.push(issue("PAYMENT_MISMATCH", { paid, total: t.payable }));

    // Stock: the batch the POS reported first, then FEFO.
    const batches = await tx.batch.findMany({
      where: { OR: lines.filter((x) => x.r.batchNo).map((x) => ({ tenantProductId: x.tenantProductId, batchNo: x.r.batchNo! })) },
      select: { id: true, tenantProductId: true, batchNo: true },
    });
    const { lineIds, allocations } = await allocateFefo(tx, store.id, lines.map((x) => ({
      tenantProductId: x.tenantProductId, qty: x.qty, name: x.r.name,
      batchId: batches.find((b) => b.tenantProductId === x.tenantProductId && b.batchNo === x.r.batchNo)?.id,
    })), billDay, false, issues);

    const sale = await tx.sale.create({
      data: {
        id: randomUUID(), tenantId, storeId: store.id, invoiceNo, source: "IMPORT", connectionId: imp.connectionId, externalTxnId: imp.externalTxnId,
        customerMobile, buyerGstin: buyer?.gstin ?? null, buyerName: buyer?.name ?? null, supplyState,
        grossPaise: t.gross, discountPaise: t.discount, taxablePaise: t.taxable, cgstPaise: t.cgst, sgstPaise: t.sgst, igstPaise: t.igst,
        roundOffPaise: t.roundOff, totalPaise: t.payable, billedAt,
      },
    });
    await tx.saleLine.createMany({
      data: lines.map((x, i) => {
        const r = calc.lines[i]!;
        return {
          id: lineIds[i]!, tenantId, saleId: sale.id, lineNo: i + 1, tenantProductId: x.tenantProductId, qty: x.qty, mrpPaise: x.lst.mrpPaise,
          unitPaise: x.unitPaise, discountPaise: r.discount, gstPct: x.gstPct, hsnCode: x.lst.product.hsnCode,
          taxablePaise: r.taxable, cgstPaise: r.cgst, sgstPaise: r.sgst, igstPaise: r.igst, totalPaise: r.total,
          reportedBatchNo: x.r.batchNo ?? null, reportedExpiry: toDate(x.r.expiry),
        };
      }),
    });
    if (allocations.length) await tx.saleAllocation.createMany({ data: allocations.map((a) => ({ tenantId, ...a })) });
    // Same fixed lock order as till sales (pos/sales.ts), so imports and tills never deadlock.
    const ordered = [...allocations].sort((x, y) => x.batchId.localeCompare(y.batchId) || x.locationId.localeCompare(y.locationId));
    for (const a of ordered) {
      await this.ledger.move(tx, { tenantId, batchId: a.batchId, locationId: a.locationId, type: "SALE", qty: -a.qty, refType: "SALE", refId: sale.id, actorId: null });
    }
    if (dto.payments?.length) {
      await tx.payment.createMany({ data: dto.payments.map((p) => ({ tenantId, saleId: sale.id, method: p.method, amountPaise: rupeesToPaise(p.amount), reference: p.reference ?? null })) });
    }
    if (issues.length) {
      await tx.syncIssue.createMany({ data: issues.map((i) => ({ tenantId, storeId: store.id, saleId: sale.id, code: i.code, message: i.message, detail: (i.detail ?? {}) as object })) });
    }
    // The customer's household gets the items, with the reported or batch expiry, if they've consented to this retailer.
    const householdItems = customerMobile ? await linkToHousehold(tx, sale.id, this.planner) : 0;
    await emit(tx, tenantId, "sale.completed", {
      saleId: sale.id, storeId: store.id, invoiceNo, source: "IMPORT", customerMobile, totalPaise: t.payable, billedAt: billedAt.toISOString(),
      lines: lines.map((x, i) => ({
        tenantProductId: x.tenantProductId, qty: x.qty, reportedBatchNo: x.r.batchNo ?? null, reportedExpiry: x.r.expiry ?? null,
        batches: allocations.filter((a) => a.saleLineId === lineIds[i]).map((a) => ({ batchId: a.batchId, qty: a.qty })),
      })),
    });
    return { kind: "done", result: { saleId: sale.id, invoiceNo, totalPaise: t.payable, issues: issues.map((i) => ({ code: i.code, message: i.message })), warnings, householdItems } };
  }

  /* ---------------------------------------------------------------- monitor (portal) */

  async list(q: ImportsQuery) {
    tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const rows = await tx.importedTransaction.findMany({
        where: {
          ...(q.connectionId ? { connectionId: q.connectionId } : {}), ...(q.status ? { status: q.status } : {}),
          ...(q.q ? { externalTxnId: { contains: q.q, mode: "insensitive" as const } } : {}),
        },
        include: { connection: { select: { name: true } } }, orderBy: { receivedAt: "desc" }, take: 200,
      });
      return rows.map((r) => ({
        id: r.id, externalTxnId: r.externalTxnId, connection: { id: r.connectionId, name: r.connection.name }, status: r.status, attempts: r.attempts,
        error: r.lastError, saleId: r.saleId, receivedAt: r.receivedAt, processedAt: r.processedAt, nextAttemptAt: r.nextAttemptAt,
        totalPaise: (r.result as { totalPaise?: number } | null)?.totalPaise ?? null, lines: ((r.payload as { lines?: unknown[] }).lines ?? []).length,
      }));
    });
  }

  async get(id: string) {
    tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const r = await tx.importedTransaction.findUnique({ where: { id }, include: { connection: { select: { name: true } } } });
      if (!r) throw Problems.notFound("Import");
      const deliveries = await tx.webhookDelivery.findMany({ where: { connectionId: r.connectionId, payload: { path: ["importId"], equals: id } }, orderBy: { createdAt: "asc" } });
      return {
        id: r.id, externalTxnId: r.externalTxnId, idempotencyKey: r.idempotencyKey, connection: { id: r.connectionId, name: r.connection.name }, status: r.status,
        attempts: r.attempts, error: r.lastError, saleId: r.saleId, result: r.result, payload: r.payload, receivedAt: r.receivedAt, processedAt: r.processedAt, nextAttemptAt: r.nextAttemptAt,
        deliveries: deliveries.map((d) => ({ id: d.id, event: d.event, status: d.status, attempts: d.attempts, lastStatusCode: d.lastStatusCode, error: d.lastError, createdAt: d.createdAt, deliveredAt: d.deliveredAt })),
      };
    });
  }

  /** Replay from the monitor (FR-INT-06): failed, retrying or waiting bills go back on the queue now. */
  async replay(dto: ReplayDto) {
    const tenantId = tenantIdOrThrow();
    const ids = await this.db.tx(async (tx) => {
      const rows = await tx.importedTransaction.findMany({
        where: { status: { in: ["DEAD", "RETRYING", "NEEDS_MAPPING"] }, ...(dto.ids?.length ? { id: { in: dto.ids } } : {}), ...(dto.connectionId ? { connectionId: dto.connectionId } : {}), ...(dto.ids?.length ? {} : { status: "DEAD" as const }) },
        select: { id: true }, take: 500,
      });
      if (!rows.length) return [];
      await tx.importedTransaction.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { status: "RECEIVED", attempts: 0, nextAttemptAt: null } });
      await this.audit.write(tx, { tenantId, action: "integration.import.replay", entity: "imported_transaction", entityId: rows[0]!.id, after: { count: rows.length } });
      return rows.map((r) => r.id);
    });
    for (const id of ids) await this.queue.add("import", id, tenantId, { attempt: `replay${Date.now()}` });
    return { queued: ids.length };
  }

  /* ---------------------------------------------------------------- item mapping (FR-INT-04) */

  async mappings(status: "PENDING" | "MAPPED" | "IGNORED" | undefined) {
    tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const rows = await tx.itemMapping.findMany({
        where: status ? { status } : {}, include: { connection: { select: { name: true } }, tenantProduct: { include: { product: { select: { name: true } } } } },
        orderBy: [{ status: "asc" }, { lastSeenAt: "desc" }], take: 300,
      });
      const waiting = await tx.importedTransaction.groupBy({ by: ["connectionId"], where: { status: "NEEDS_MAPPING" }, _count: { _all: true } });
      return rows.map((m) => ({
        id: m.id, connection: { id: m.connectionId, name: m.connection.name }, externalKey: m.externalKey, sampleName: m.sampleName, sampleLine: m.sampleLine,
        status: m.status, product: m.tenantProduct ? { id: m.tenantProduct.id, name: m.tenantProduct.product.name } : null, seenCount: m.seenCount,
        firstSeenAt: m.firstSeenAt, lastSeenAt: m.lastSeenAt, billsWaiting: waiting.find((w) => w.connectionId === m.connectionId)?._count._all ?? 0,
      }));
    });
  }

  /** Map an unknown item to a catalogue listing (or ignore it), then retry the bills that were waiting for it. */
  async resolveMapping(id: string, dto: ResolveMappingDto) {
    const tenantId = tenantIdOrThrow();
    const p = currentRequest()?.principal;
    if (!dto.ignore && !dto.tenantProductId) throw fieldError("tenantProductId", "Choose the product this item is, or ignore it.");
    const ids = await this.db.tx(async (tx) => {
      const m = await tx.itemMapping.findUnique({ where: { id } });
      if (!m) throw Problems.notFound("Item mapping");
      if (dto.tenantProductId && !(await tx.tenantProduct.count({ where: { id: dto.tenantProductId } }))) throw fieldError("tenantProductId", "That product isn't in your catalogue.");
      await tx.itemMapping.update({
        where: { id },
        data: dto.ignore
          ? { status: "IGNORED", tenantProductId: null, mappedBy: p?.kind === "staff" ? p.userId : null, mappedAt: new Date() }
          : { status: "MAPPED", tenantProductId: dto.tenantProductId!, mappedBy: p?.kind === "staff" ? p.userId : null, mappedAt: new Date() },
      });
      await this.audit.write(tx, { tenantId, action: "integration.mapping.resolve", entity: "item_mapping", entityId: id, before: { status: m.status }, after: dto });
      const waiting = await tx.importedTransaction.findMany({ where: { connectionId: m.connectionId, status: "NEEDS_MAPPING" }, select: { id: true }, take: 1000 });
      if (waiting.length) await tx.importedTransaction.updateMany({ where: { id: { in: waiting.map((w) => w.id) } }, data: { status: "RECEIVED", nextAttemptAt: null } });
      return waiting.map((w) => w.id);
    });
    // A bill that still has other unknown items simply goes back to "needs mapping".
    for (const w of ids) await this.queue.add("import", w, tenantId, { attempt: `map${Date.now()}` });
    return { id, retried: ids.length };
  }
}

export class ImportsQuery {
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() connectionId?: string;
  @ApiPropertyOptional({ enum: IMPORT_STATUSES }) @IsOptional() @IsIn(IMPORT_STATUSES) status?: ImportStatus;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(64) q?: string;
}
export class ReplayDto {
  @ApiPropertyOptional({ type: [String], description: "Specific bills; without ids, every failed bill (of the connection, if given)" }) @IsOptional() @IsArray() @ArrayMaxSize(500) @IsUUID("all", { each: true }) ids?: string[];
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() connectionId?: string;
}
export class ResolveMappingDto {
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() tenantProductId?: string;
  @ApiPropertyOptional({ description: "Don't track this item (carry bags, services)" }) @IsOptional() @IsBoolean() ignore?: boolean;
}
export class MappingsQuery {
  @ApiPropertyOptional({ enum: ["PENDING", "MAPPED", "IGNORED"] }) @IsOptional() @IsIn(["PENDING", "MAPPED", "IGNORED"]) status?: "PENDING" | "MAPPED" | "IGNORED";
}
export class StatusQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(64) externalTxnId?: string;
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() importId?: string;
}
export class LookupQuery {
  @ApiProperty({ example: "8901262150040", description: "GTIN, GS1 string, or your item code" }) @Transform(trim) @IsString() @MinLength(1) @MaxLength(120) code: string;
}

/* ================================================================ the API a POS calls */

type RawRequest = Request & { rawBody?: Buffer };

@ApiTags("integration (for POS vendors)")
@ApiSecurity("integration-key")
@ApiHeader({ name: "X-SE-Key", required: true, description: "The connection's API key (sk_live_…)" })
@ApiHeader({ name: "X-SE-Timestamp", required: true, description: "Unix time in seconds; must be within 5 minutes" })
@ApiHeader({ name: "X-SE-Signature", required: true, description: "sha256=<hex HMAC-SHA256 of \"<timestamp>.<raw body>\" with the connection secret>" })
@SkipThrottle()
@Controller("integrations")
export class IntegrationApiController {
  constructor(private readonly auth: InboundAuthService, private readonly imports: ImportsService, private readonly db: DbService) {}

  @Public() @Post("transactions")
  @ApiHeader({ name: "Idempotency-Key", required: true, description: "Same key for every retry of the same bill" })
  @ApiOperation({ summary: "Send a completed bill: 202 Accepted (processed in the background), 200 for a repeat, 409 if a repeat differs" })
  @ApiBody({ type: ImportDto, description: "Field names can be your own if the connection has a field mapping" })
  // Validated after the connection's field mapping is applied, so not through the global pipe.
  async transactions(@Req() req: RawRequest, @Res({ passthrough: true }) res: Response) {
    const a = await this.auth.verify(req);
    const out = await this.imports.receive(a, req.headers["idempotency-key"] as string | undefined, req.rawBody ?? Buffer.alloc(0), req.body);
    res.status(out.status);
    return out.body;
  }

  @Public() @Get("transactions")
  @ApiOperation({ summary: "Where a bill is: RECEIVED, NEEDS_MAPPING, RETRYING, COMPLETED or DEAD" })
  async status(@Req() req: RawRequest, @Query() q: StatusQuery) {
    return this.imports.status(await this.auth.verify(req), q);
  }

  @Public() @Get("products")
  @ApiOperation({ summary: "Is this item in the retailer's catalogue? (GTIN, GS1 string or item code)" })
  async products(@Req() req: RawRequest, @Query() q: LookupQuery) {
    const a = await this.auth.verify(req);
    const gs1 = q.code.startsWith("(") || q.code.startsWith("01") ? parseGs1(q.code) : null;
    const gtin = normalizeGtin(gs1?.gtin ?? q.code);
    return this.db.as({ tenantId: a.tenantId }, async (tx) => {
      const tp = await tx.tenantProduct.findFirst({
        where: gtin ? { product: { gtin } } : { OR: [{ sku: q.code }, { plu: q.code }, { aliases: { has: q.code } }] },
        include: { product: true },
      });
      if (!tp) return { found: false };
      return {
        found: true, id: tp.id, name: tp.product.name, gtin: tp.product.gtin, sku: tp.sku, hsnCode: tp.product.hsnCode, uom: tp.product.uom,
        mrpPaise: tp.mrpPaise, sellPaise: tp.sellPaise, gstOverridePct: num(tp.gstOverridePct), isActive: tp.isActive,
      };
    });
  }

  @Public() @Get("health")
  @ApiOperation({ summary: "Check the key and signature, and the server clock" })
  async health(@Req() req: RawRequest) {
    const a = await this.auth.verify(req);
    return { ok: true, connectionId: a.connectionId, serverTime: new Date().toISOString() };
  }
}

/* ================================================================ monitor (portal) */

@ApiTags("integrations")
@Controller("integrations")
export class IntegrationMonitorController {
  constructor(private readonly imports: ImportsService) {}

  @Get("imports") @RequirePermissions("integrations.manage")
  @ApiOperation({ summary: "Bills received from external POS systems" })
  list(@Query() q: ImportsQuery) { return this.imports.list(q); }

  @Get("imports/:id") @RequirePermissions("integrations.manage")
  get(@Param("id", ParseUUIDPipe) id: string) { return this.imports.get(id); }

  @Post("imports/replay") @HttpCode(200) @RequirePermissions("integrations.manage")
  @ApiOperation({ summary: "Queue failed bills again (dead-letter replay)" })
  replay(@Body() dto: ReplayDto) { return this.imports.replay(dto); }

  @Get("mappings") @RequirePermissions("integrations.manage")
  @ApiOperation({ summary: "Items a POS sent that didn't match the catalogue" })
  mappings(@Query() q: MappingsQuery) { return this.imports.mappings(q.status); }

  @Post("mappings/:id") @HttpCode(200) @RequirePermissions("integrations.manage")
  @ApiOperation({ summary: "Map an item to a product, or ignore it; bills waiting for it are retried" })
  resolve(@Param("id", ParseUUIDPipe) id: string, @Body() dto: ResolveMappingDto) { return this.imports.resolveMapping(id, dto); }

}
