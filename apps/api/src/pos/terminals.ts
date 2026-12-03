import { createHash, randomBytes } from "node:crypto";
import { Body, Controller, Get, Headers, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Put, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import { IsBoolean, IsOptional, IsString, IsUUID, Length, MaxLength } from "class-validator";
import type { Tx } from "@smartexpiry/db";
import {
  DEFAULT_OFFLINE_HOURS, INVOICE_BLOCK_SIZE, ROLE_PERMISSIONS, normalizeIndianMobile, pinProblem, resolveTaxRate, terminalCode, type TaxRateRow,
} from "@smartexpiry/shared";
import { DbService } from "../db/db.service.js";
import { AuditService, PasswordService } from "../common/infra.js";
import { AppError, Problems } from "../common/problem.js";
import { currentStaff } from "../common/context.js";
import { Public, RequirePermissions } from "../auth/decorators.js";
import { assertStoreInScope, fieldError, loadTaxRates, num, scopedStores, tenantIdOrThrow, todayIst, ymd } from "../catalogue/common.js";

const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);
export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

export class TerminalCreateDto {
  @ApiProperty({ format: "uuid" }) @IsUUID() storeId: string;
  @ApiProperty({ example: "Counter 1" }) @Transform(trim) @IsString() @Length(2, 40) name: string;
}
export class TerminalUpdateDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @Length(2, 40) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}
export class TerminalQuery {
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() storeId?: string;
}
export class SnapshotQuery {
  @ApiProperty({ format: "uuid" }) @IsUUID() storeId: string;
}
export class PinDto {
  @ApiProperty({ example: "2580" }) @IsString() @Length(4, 6) pin: string;
  @ApiProperty({ description: "Your sign-in password, to confirm it's you" }) @IsString() @MaxLength(200) password: string;
}
export class MobileQuery {
  @ApiProperty({ example: "9845012345" }) @IsString() @MaxLength(20) mobile: string;
}

/** Tax-inclusive GST rate for a listing today: the store's override, else the HSN rate. */
export function gstFor(rates: readonly TaxRateRow[], listing: { gstOverridePct: unknown; product: { hsnCode: string | null } }, on: string): number {
  const o = num(listing.gstOverridePct as never);
  if (o != null) return o;
  return listing.product.hsnCode ? resolveTaxRate(rates, listing.product.hsnCode, on)?.ratePct ?? 0 : 0;
}

/**
 * Terminals, the till's working set (session, invoice-number blocks, catalogue snapshot),
 * cashier PINs and customer lookup. FR-POS-06/07/08.
 */
@Injectable()
export class TerminalsService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly passwords: PasswordService) {}

  private view(t: { id: string; code: string; name: string; isActive: boolean; pairedAt: Date | null; lastSeenAt: Date | null; store: { id: string; code: string; name: string } }) {
    return { id: t.id, code: t.code, name: t.name, isActive: t.isActive, paired: !!t.pairedAt, pairedAt: t.pairedAt, lastSeenAt: t.lastSeenAt, store: t.store };
  }

  async list(q: TerminalQuery) {
    tenantIdOrThrow();
    const stores = q.storeId ? (assertStoreInScope(q.storeId, "pos.bill"), [q.storeId]) : scopedStores("pos.bill");
    return this.db.tx(async (tx) => {
      const rows = await tx.terminal.findMany({
        where: stores ? { storeId: { in: stores } } : {},
        include: { store: { select: { id: true, code: true, name: true } } }, orderBy: [{ storeId: "asc" }, { code: "asc" }],
      });
      return rows.map((t) => this.view(t));
    });
  }

  private newToken() {
    const token = `se_term_${randomBytes(32).toString("base64url")}`;
    return { token, hash: hashToken(token) };
  }

  /** Adds a till and pairs it with the browser that asked. The device token is shown once. */
  async create(dto: TerminalCreateDto) {
    const tenantId = tenantIdOrThrow();
    assertStoreInScope(dto.storeId, "terminals.manage");
    return this.db.tx(async (tx) => {
      const store = await tx.store.findUnique({ where: { id: dto.storeId } });
      if (!store?.isActive) throw fieldError("storeId", "Choose an active store.");
      const sub = await tx.subscription.findUnique({ where: { tenantId } });
      const active = await tx.terminal.count({ where: { isActive: true } });
      if (sub && active >= sub.terminalLimit) {
        throw new AppError(409, "PLAN_LIMIT", `Your plan allows ${sub.terminalLimit} billing terminal${sub.terminalLimit === 1 ? "" : "s"}. Deactivate one or upgrade.`);
      }
      const used = new Set((await tx.terminal.findMany({ where: { storeId: store.id }, select: { code: true } })).map((t) => t.code));
      let code: string | null = null;
      for (let i = 0; code === null || used.has(code); i++) {
        code = terminalCode(i);
        if (code === null) throw new AppError(409, "TERMINAL_CODES_USED", "This store has used all 35 terminal codes.");
      }
      const { token, hash } = this.newToken();
      const t = await tx.terminal.create({
        data: { tenantId, storeId: store.id, code, name: dto.name, deviceTokenHash: hash, pairedAt: new Date() },
        include: { store: { select: { id: true, code: true, name: true } } },
      });
      await this.audit.write(tx, { tenantId, action: "terminal.create", entity: "terminal", entityId: t.id, after: { code, name: dto.name, storeId: store.id } });
      return { terminal: this.view(t), deviceToken: token };
    });
  }

  /** Pairs an existing till with this browser (new PC, cleared storage). The old token stops working. */
  async pair(id: string) {
    const tenantId = tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const t = await tx.terminal.findUnique({ where: { id } });
      if (!t) throw Problems.notFound("Terminal");
      assertStoreInScope(t.storeId, "terminals.manage");
      if (!t.isActive) throw new AppError(409, "TERMINAL_INACTIVE", "This terminal is switched off. Reactivate it first.");
      const { token, hash } = this.newToken();
      const u = await tx.terminal.update({ where: { id }, data: { deviceTokenHash: hash, pairedAt: new Date() }, include: { store: { select: { id: true, code: true, name: true } } } });
      await this.audit.write(tx, { tenantId, action: "terminal.pair", entity: "terminal", entityId: id });
      return { terminal: this.view(u), deviceToken: token };
    });
  }

  async update(id: string, dto: TerminalUpdateDto) {
    const tenantId = tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const t = await tx.terminal.findUnique({ where: { id } });
      if (!t) throw Problems.notFound("Terminal");
      assertStoreInScope(t.storeId, "terminals.manage");
      if (dto.isActive === false) {
        const open = await tx.shift.count({ where: { terminalId: id, status: "OPEN" } });
        if (open) throw new AppError(409, "SHIFT_OPEN", "Close the open shift on this terminal first.");
      }
      if (dto.isActive === true && !t.isActive) {
        const sub = await tx.subscription.findUnique({ where: { tenantId } });
        if (sub && (await tx.terminal.count({ where: { isActive: true } })) >= sub.terminalLimit) throw new AppError(409, "PLAN_LIMIT", "Your plan's terminal limit is reached.");
      }
      const u = await tx.terminal.update({
        where: { id }, include: { store: { select: { id: true, code: true, name: true } } },
        // Switching a terminal off also unpairs it.
        data: { name: dto.name, isActive: dto.isActive, ...(dto.isActive === false ? { deviceTokenHash: null, pairedAt: null } : {}) },
      });
      await this.audit.write(tx, { tenantId, action: "terminal.update", entity: "terminal", entityId: id, before: { name: t.name, isActive: t.isActive }, after: dto });
      return this.view(u);
    });
  }

  private async terminalInScope(tx: Tx, id: string) {
    const t = await tx.terminal.findUnique({ where: { id }, include: { store: true } });
    if (!t) throw Problems.notFound("Terminal");
    assertStoreInScope(t.storeId, "pos.bill");
    if (!t.isActive) throw new AppError(409, "TERMINAL_INACTIVE", "This terminal has been switched off by a manager.");
    return t;
  }

  /** What a till needs to start: who and where it is, its open shift and its invoice-number blocks. */
  async session(id: string) {
    const tenantId = tenantIdOrThrow();
    const p = currentStaff();
    return this.db.tx(async (tx) => {
      const t = await this.terminalInScope(tx, id);
      const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { legalName: true, gstin: true, settings: true } });
      const shift = await tx.shift.findFirst({ where: { terminalId: id, status: "OPEN" } });
      const cashier = shift ? await tx.user.findUnique({ where: { id: shift.cashierId }, select: { name: true } }) : null;
      const blocks = await tx.invoiceBlock.findMany({ where: { terminalId: id }, orderBy: { startNo: "asc" } });
      const last = await tx.$queryRaw<{ n: number | null }[]>`
        SELECT max(substring(invoice_no from '(\\d{6})$')::int) AS n FROM sales WHERE terminal_id = ${id}::uuid`;
      await tx.terminal.update({ where: { id }, data: { lastSeenAt: new Date() } });
      const settings = (tenant.settings ?? {}) as { offlineHours?: number };
      const user = await tx.user.findUnique({ where: { id: p.userId }, select: { posPinHash: true } });
      return {
        terminal: { id: t.id, code: t.code, name: t.name },
        store: {
          id: t.store.id, code: t.store.code, name: t.store.name, address: t.store.address, city: t.store.city, pincode: t.store.pincode,
          stateCode: t.store.stateCode, gstin: t.store.gstin ?? tenant.gstin,
        },
        seller: { legalName: tenant.legalName },
        shift: shift && { id: shift.id, cashierId: shift.cashierId, cashier: cashier?.name ?? null, openedAt: shift.openedAt, openingFloatPaise: shift.openingFloatPaise },
        blocks: blocks.map((b) => ({ startNo: b.startNo, endNo: b.endNo })),
        lastSyncedNo: last[0]?.n ?? 0,
        offlineHours: settings.offlineHours ?? DEFAULT_OFFLINE_HOURS,
        me: { id: p.userId, name: p.name, hasPin: !!user?.posPinHash, canRefund: (scopedStores("sales.refund") ?? [t.storeId]).includes(t.storeId) },
      };
    });
  }

  /**
   * Reserves the next block of invoice numbers for a till that is running low. A till may hold
   * at most two unused blocks, so a lost PC can't swallow the series.
   */
  async reserveBlock(id: string) {
    const tenantId = tenantIdOrThrow();
    const p = currentStaff();
    return this.db.tx(async (tx) => {
      await this.terminalInScope(tx, id);
      const last = await tx.$queryRaw<{ n: number | null }[]>`
        SELECT max(substring(invoice_no from '(\\d{6})$')::int) AS n FROM sales WHERE terminal_id = ${id}::uuid`;
      const used = last[0]?.n ?? 0;
      const unused = await tx.invoiceBlock.count({ where: { terminalId: id, endNo: { gt: used } } });
      if (unused < 2) {
        // Row lock on the terminal serialises two browsers asking at once.
        const [row] = await tx.$queryRaw<{ next_invoice_no: number }[]>`SELECT next_invoice_no FROM terminals WHERE id = ${id}::uuid FOR UPDATE`;
        const start = row!.next_invoice_no;
        const end = Math.min(999_999, start + INVOICE_BLOCK_SIZE - 1);
        if (start > 999_999) throw new AppError(409, "INVOICE_SERIES_EXHAUSTED", "This terminal has used its whole invoice series. Add a new terminal.");
        await tx.invoiceBlock.create({ data: { tenantId, terminalId: id, startNo: start, endNo: end, issuedBy: p.userId } });
        await tx.terminal.update({ where: { id }, data: { nextInvoiceNo: end + 1 } });
      }
      const blocks = await tx.invoiceBlock.findMany({ where: { terminalId: id }, orderBy: { startNo: "asc" } });
      return { blocks: blocks.map((b) => ({ startNo: b.startNo, endNo: b.endNo })), lastSyncedNo: used };
    });
  }

  /**
   * The store's sellable catalogue with batches on hand, for billing from local cache
   * (scan-to-line under 150 ms, and offline). Expired batches are included so the till can warn.
   */
  async snapshot(q: SnapshotQuery) {
    tenantIdOrThrow();
    assertStoreInScope(q.storeId, "pos.bill");
    return this.db.tx(async (tx) => {
      const today = todayIst();
      const rates = await loadTaxRates(tx);
      const listings = await tx.tenantProduct.findMany({ where: { isActive: true }, include: { product: true } });
      const levels = await tx.stockLevel.findMany({
        where: { location: { storeId: q.storeId }, qty: { gt: 0 } },
        include: { batch: { select: { id: true, batchNo: true, expiryDate: true, tenantProductId: true } } },
      });
      const byListing = new Map<string, Map<string, { batchId: string; batchNo: string; expiryDate: string | null; qty: number }>>();
      for (const l of levels) {
        const m = byListing.get(l.batch.tenantProductId) ?? new Map();
        const b = m.get(l.batchId) ?? { batchId: l.batchId, batchNo: l.batch.batchNo, expiryDate: ymd(l.batch.expiryDate), qty: 0 };
        b.qty = Math.round((b.qty + num(l.qty)!) * 1000) / 1000;
        m.set(l.batchId, b);
        byListing.set(l.batch.tenantProductId, m);
      }
      return {
        storeId: q.storeId, asOf: new Date().toISOString(), today,
        items: listings.map((l) => ({
          listingId: l.id, name: l.product.name, brand: l.product.brand, uom: l.product.uom, gtin: l.product.gtin, sku: l.sku, plu: l.plu,
          aliases: l.aliases, hsnCode: l.product.hsnCode, mrpPaise: l.mrpPaise, sellPaise: l.sellPaise, gstPct: gstFor(rates, l, today),
          batches: [...(byListing.get(l.id)?.values() ?? [])].sort((a, b) => (a.expiryDate ?? "9999").localeCompare(b.expiryDate ?? "9999")),
        })),
      };
    });
  }

  /** FR-POS-08: is this mobile on SmartExpiry, and has it shopped here before? */
  async lookupCustomer(q: MobileQuery) {
    tenantIdOrThrow();
    const mobile = normalizeIndianMobile(q.mobile);
    if (!mobile) throw fieldError("mobile", "Enter a valid 10-digit Indian mobile number.");
    const stores = scopedStores("pos.bill");
    return this.db.tx(async (tx) => {
      // Visible only if they've consented to this retailer: a till can't learn who else uses SmartExpiry.
      const customer = await tx.customer.findUnique({ where: { mobile }, select: { name: true } });
      const agg = await tx.sale.aggregate({
        where: { customerMobile: mobile, ...(stores ? { storeId: { in: stores } } : {}) }, _count: true, _max: { billedAt: true },
      });
      return { mobile, linked: !!customer, name: customer?.name ?? null, visits: agg._count, lastVisit: agg._max.billedAt };
    });
  }

  /** Sets the signed-in user's PIN for quick sign-in on shared tills (FR-POS-06). */
  async setPin(dto: PinDto) {
    const p = currentStaff();
    const problem = pinProblem(dto.pin);
    if (problem) throw fieldError("pin", problem);
    return this.db.as({ userId: p.userId, tenantId: p.tenantId }, async (tx) => {
      const u = await tx.user.findUniqueOrThrow({ where: { id: p.userId }, select: { passwordHash: true } });
      if (!(await this.passwords.verify(u.passwordHash, dto.password))) throw fieldError("password", "That isn't your current password.");
      await tx.user.update({ where: { id: p.userId }, data: { posPinHash: await this.passwords.hash(dto.pin) } });
      await this.audit.write(tx, { tenantId: p.tenantId, action: "user.pin.set", entity: "user", entityId: p.userId, actorId: p.userId });
    });
  }

  /** The lock screen of a paired till: who can sign in here with a PIN. */
  async terminalStaff(deviceToken: string | undefined) {
    const t = await this.byDeviceToken(deviceToken);
    return this.db.as({ tenantId: t.tenant_id }, async (tx) => {
      const term = await tx.terminal.findUniqueOrThrow({ where: { id: t.id }, include: { store: { select: { code: true, name: true } } } });
      const billing = (Object.keys(ROLE_PERMISSIONS) as (keyof typeof ROLE_PERMISSIONS)[]).filter((r) => ROLE_PERMISSIONS[r].includes("pos.bill"));
      const roles = await tx.userRole.findMany({
        where: { tenantId: t.tenant_id, role: { in: billing }, OR: [{ storeId: null }, { storeId: t.store_id }] },
        include: { user: { select: { id: true, name: true, isActive: true, posPinHash: true } } },
      });
      const staff = new Map<string, { id: string; name: string; role: string }>();
      for (const r of roles) if (r.user.isActive && r.user.posPinHash && !staff.has(r.userId)) staff.set(r.userId, { id: r.userId, name: r.user.name, role: r.role });
      return { terminal: { id: term.id, code: term.code, name: term.name, store: term.store }, staff: [...staff.values()].sort((a, b) => a.name.localeCompare(b.name)) };
    });
  }

  async byDeviceToken(deviceToken: string | undefined) {
    if (!deviceToken) throw new AppError(401, "TERMINAL_NOT_PAIRED", "This browser isn't set up as a till.");
    const [t] = await this.db.global((tx) => tx.$queryRaw<{ id: string; tenant_id: string; store_id: string; is_active: boolean }[]>`
      SELECT * FROM pos_terminal_by_token(${hashToken(deviceToken)})`);
    if (!t || !t.is_active) throw new AppError(401, "TERMINAL_NOT_PAIRED", "This till isn't paired any more. Ask a manager to set it up again.");
    return t;
  }
}

@ApiTags("pos")
@ApiBearerAuth()
@Controller("pos")
export class TerminalsController {
  constructor(private readonly svc: TerminalsService) {}

  @Get("terminals") @RequirePermissions("pos.bill")
  list(@Query() q: TerminalQuery) { return this.svc.list(q); }

  @Post("terminals") @RequirePermissions("terminals.manage")
  @ApiOperation({ summary: "Add a billing terminal and pair this browser with it (device token returned once)" })
  create(@Body() dto: TerminalCreateDto) { return this.svc.create(dto); }

  @Post("terminals/:id/pair") @HttpCode(200) @RequirePermissions("terminals.manage")
  @ApiOperation({ summary: "Pair this browser with an existing terminal; the previous browser is unpaired" })
  pair(@Param("id", ParseUUIDPipe) id: string) { return this.svc.pair(id); }

  @Patch("terminals/:id") @RequirePermissions("terminals.manage")
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: TerminalUpdateDto) { return this.svc.update(id, dto); }

  @Get("terminals/:id/session") @RequirePermissions("pos.bill")
  @ApiOperation({ summary: "Terminal, store, open shift and invoice-number blocks for the till" })
  session(@Param("id", ParseUUIDPipe) id: string) { return this.svc.session(id); }

  @Post("terminals/:id/blocks") @HttpCode(200) @RequirePermissions("pos.bill")
  @ApiOperation({ summary: "Reserve the next block of invoice numbers (for offline billing)" })
  reserve(@Param("id", ParseUUIDPipe) id: string) { return this.svc.reserveBlock(id); }

  @Get("snapshot") @RequirePermissions("pos.bill")
  @ApiOperation({ summary: "Sellable catalogue with prices, GST and batches on hand, cached by the till" })
  snapshot(@Query() q: SnapshotQuery) { return this.svc.snapshot(q); }

  @Get("customers/lookup") @RequirePermissions("pos.bill")
  lookup(@Query() q: MobileQuery) { return this.svc.lookupCustomer(q); }

  @Put("pin") @HttpCode(204) @RequirePermissions("pos.bill")
  @ApiOperation({ summary: "Set your 4-6 digit PIN for signing in on shared tills" })
  async setPin(@Body() dto: PinDto) { await this.svc.setPin(dto); }

  @Public() @Get("terminal/staff")
  @ApiHeader({ name: "x-terminal-token", required: true })
  @ApiOperation({ summary: "Lock screen of a paired till: staff who can sign in here with a PIN" })
  staff(@Headers("x-terminal-token") token?: string) { return this.svc.terminalStaff(token); }
}
