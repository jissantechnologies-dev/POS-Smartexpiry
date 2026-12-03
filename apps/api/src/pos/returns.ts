import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Length, Max, MaxLength, Min, ValidateNested } from "class-validator";
import type { Tx } from "@smartexpiry/db";
import { PAYMENT_METHODS, creditNoteNumber, expectedCash, returnAmounts, round3, storeScope, type PaymentMethod } from "@smartexpiry/shared";
import { DbService } from "../db/db.service.js";
import { AuditService, PasswordService, RedisService } from "../common/infra.js";
import { AppError, Problems } from "../common/problem.js";
import { currentStaff } from "../common/context.js";
import { RequirePermissions } from "../auth/decorators.js";
import { PrincipalService } from "../auth/principal.service.js";
import { StockLedger, assertStoreInScope, emit, fieldError, num, scopedStores, tenantIdOrThrow } from "../catalogue/common.js";
import { StockOpsService } from "../inventory/stock-ops.js";

const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);

export class ReturnLineDto {
  @ApiProperty({ format: "uuid" }) @IsUUID() saleLineId: string;
  @ApiProperty({ example: 1 }) @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001) @Max(100_000) qty: number;
  @ApiProperty({ description: "true: back on the shelf in its original batch; false: written off as damaged" }) @IsBoolean() restock: boolean;
}
export class ApproverDto {
  @ApiProperty({ format: "uuid" }) @IsUUID() userId: string;
  @ApiProperty() @IsString() @Length(4, 6) pin: string;
}
export class ReturnDto {
  @ApiProperty({ format: "uuid" }) @IsUUID() saleId: string;
  @ApiProperty({ example: "Pack damaged" }) @Transform(trim) @IsString() @Length(3, 200) reason: string;
  @ApiProperty({ type: [ReturnLineDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(300) @ValidateNested({ each: true }) @Type(() => ReturnLineDto) lines: ReturnLineDto[];
  @ApiProperty({ enum: PAYMENT_METHODS }) @IsIn(PAYMENT_METHODS) refundMethod: PaymentMethod;
  @ApiPropertyOptional({ description: "UPI or card refund reference" }) @IsOptional() @Transform(trim) @IsString() @MaxLength(30) refundReference?: string;
  @ApiPropertyOptional({ format: "uuid", description: "The till's open shift; required for cash refunds" }) @IsOptional() @IsUUID() shiftId?: string;
  @ApiPropertyOptional({ type: ApproverDto, description: "Manager's PIN when a cashier makes the refund" }) @IsOptional() @ValidateNested() @Type(() => ApproverDto) approver?: ApproverDto;
}
export class ShiftOpenDto {
  @ApiProperty({ format: "uuid" }) @IsUUID() terminalId: string;
  @ApiProperty({ example: 200000, description: "Cash in the drawer at the start" }) @IsInt() @Min(0) @Max(100_000_000) openingFloatPaise: number;
}
export class ShiftCloseDto {
  @ApiProperty({ example: 845000, description: "Cash counted in the drawer" }) @IsInt() @Min(0) @Max(1_000_000_000) countedCashPaise: number;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(300) note?: string;
}
export class ShiftQuery {
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() storeId?: string;
  @ApiPropertyOptional({ enum: ["OPEN", "CLOSED"] }) @IsOptional() @IsIn(["OPEN", "CLOSED"]) status?: "OPEN" | "CLOSED";
}
export class IssueQuery {
  @ApiPropertyOptional({ enum: ["open", "all"], default: "open" }) @IsOptional() @IsIn(["open", "all"]) status?: "open" | "all";
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() storeId?: string;
}
export class ResolveDto {
  @ApiProperty({ example: "Counted the shelf and adjusted stock" }) @Transform(trim) @IsString() @Length(3, 300) resolution: string;
}

const PIN_FAILS = 5;
const PIN_WINDOW_SEC = 900;

/** Checks a PIN with a per-user lockout. Shared by till sign-in and manager approvals. */
export async function verifyPin(redis: RedisService, passwords: PasswordService, user: { id: string; posPinHash: string | null } | null, pin: string, userIdForKey: string) {
  const key = `pin:fail:${userIdForKey}`;
  if (Number(await redis.client.get(key) ?? 0) >= PIN_FAILS) {
    const ttl = await redis.client.ttl(key);
    throw Problems.tooMany("Too many wrong PINs. Wait 15 minutes or sign in with the password.", ttl > 0 ? ttl : PIN_WINDOW_SEC);
  }
  if (!user?.posPinHash || !(await passwords.verify(user.posPinHash, pin))) {
    await redis.client.multi().incr(key).expire(key, PIN_WINDOW_SEC).exec();
    throw new AppError(401, "INVALID_PIN", "That PIN isn't right.");
  }
  await redis.client.del(key);
}

/** Next credit note number for a store, KRM-CN-000001. */
async function nextCreditNote(tx: Tx, tenantId: string, storeCode: string) {
  const [row] = await tx.$queryRaw<{ seq: number }[]>`
    INSERT INTO doc_sequences (tenant_id, key, next) VALUES (${tenantId}::uuid, ${`CN/${storeCode}`}, 2)
    ON CONFLICT (tenant_id, key) DO UPDATE SET next = doc_sequences.next + 1
    RETURNING next - 1 AS seq`;
  return creditNoteNumber(storeCode, row!.seq);
}

/**
 * Returns against the original invoice, as credit notes (FR-POS-05). Stock goes back to the
 * batch it was sold from, or is written off as wastage. Refunds over a cashier's head need a
 * manager's PIN.
 */
@Injectable()
export class ReturnsService {
  constructor(
    private readonly db: DbService, private readonly ledger: StockLedger, private readonly stockOps: StockOpsService, private readonly audit: AuditService,
    private readonly redis: RedisService, private readonly passwords: PasswordService, private readonly principals: PrincipalService,
  ) {}

  async create(dto: ReturnDto) {
    const tenantId = tenantIdOrThrow();
    const p = currentStaff();
    const head = await this.db.tx((tx) => tx.sale.findUnique({ where: { id: dto.saleId }, select: { storeId: true, source: true } }));
    if (!head) throw Problems.notFound("Invoice");
    if (head.source === "IMPORT") throw new AppError(409, "IMPORTED_SALE", "This bill came from your other POS. Record the return in that POS.");
    assertStoreInScope(head.storeId, "pos.bill");

    // Approval: managers refund on their own authority; a cashier needs a manager's PIN.
    let approvedBy: string | null = null;
    const own = scopedStores("sales.refund");
    if (own !== null && !own.includes(head.storeId)) {
      if (!dto.approver) throw new AppError(403, "APPROVAL_REQUIRED", "A manager needs to approve this refund with their PIN.");
      if (dto.approver.userId === p.userId) throw new AppError(403, "APPROVAL_REQUIRED", "Someone else must approve your refund.");
      const approver = await this.principals.loadStaff(dto.approver.userId, tenantId, "approval");
      const scope = approver && storeScope(approver.assignments, tenantId, "sales.refund");
      if (!approver || !(scope === "ALL" || scope!.includes(head.storeId))) throw new AppError(403, "APPROVAL_REQUIRED", "That person can't approve refunds at this store.");
      const u = await this.db.tx((tx) => tx.user.findUnique({ where: { id: dto.approver!.userId }, select: { id: true, posPinHash: true } }));
      await verifyPin(this.redis, this.passwords, u, dto.approver.pin, dto.approver.userId);
      approvedBy = dto.approver.userId;
    }

    return this.db.tx(async (tx) => {
      const sale = await tx.sale.findUniqueOrThrow({
        where: { id: dto.saleId },
        include: { store: true, lines: { include: { allocations: { orderBy: { id: "asc" } }, returnLines: true, tenantProduct: { include: { product: true } } } }, returns: true },
      });
      let shiftId: string | null = null;
      if (dto.shiftId) {
        const shift = await tx.shift.findUnique({ where: { id: dto.shiftId } });
        if (!shift || shift.status !== "OPEN" || shift.storeId !== sale.storeId) throw fieldError("shiftId", "Refund from an open shift at this store.");
        shiftId = shift.id;
      }
      if (dto.refundMethod === "CASH" && !shiftId) throw new AppError(409, "NO_OPEN_SHIFT", "Cash refunds come out of a till drawer: refund from the POS with a shift open.");
      if (dto.refundMethod !== "CASH" && !dto.refundReference) throw fieldError("refundReference", "Enter the UPI or card refund reference.");
      if (new Set(dto.lines.map((l) => l.saleLineId)).size !== dto.lines.length) throw fieldError("lines", "List each item once.");

      const sum = (rs: { qty: unknown; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; totalPaise: number }[]) => ({
        qty: round3(rs.reduce((a, r) => a + num(r.qty as never)!, 0)),
        taxable: rs.reduce((a, r) => a + r.taxablePaise, 0), cgst: rs.reduce((a, r) => a + r.cgstPaise, 0),
        sgst: rs.reduce((a, r) => a + r.sgstPaise, 0), igst: rs.reduce((a, r) => a + r.igstPaise, 0), total: rs.reduce((a, r) => a + r.totalPaise, 0),
      });
      const lines = dto.lines.map((l, i) => {
        const sl = sale.lines.find((x) => x.id === l.saleLineId);
        if (!sl) throw fieldError(`lines.${i}.saleLineId`, "That item isn't on this invoice.");
        const left = round3(num(sl.qty)! - num(sl.returnedQty)!);
        if (l.qty > left + 1e-9) throw fieldError(`lines.${i}.qty`, left > 0 ? `Only ${left} left to return on this line.` : "Already fully returned.");
        if (sl.tenantProduct.product.uom === "PCS" && !Number.isInteger(l.qty)) throw fieldError(`lines.${i}.qty`, "Return whole pieces.");
        const line = { qty: num(sl.qty)!, taxable: sl.taxablePaise, cgst: sl.cgstPaise, sgst: sl.sgstPaise, igst: sl.igstPaise, total: sl.totalPaise };
        const amounts = returnAmounts(line, sum(sl.returnLines), round3(l.qty));
        return { dto: l, sl, amounts };
      });
      const t = lines.reduce((a, l) => ({
        taxable: a.taxable + l.amounts.taxable, cgst: a.cgst + l.amounts.cgst, sgst: a.sgst + l.amounts.sgst, igst: a.igst + l.amounts.igst, total: a.total + l.amounts.total,
      }), { taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 });
      // The last return of a bill refunds exactly what is left of what was paid, rounding included.
      const everything = sale.lines.every((sl) => {
        const r = lines.find((l) => l.sl.id === sl.id);
        return Math.abs(num(sl.qty)! - num(sl.returnedQty)! - (r ? r.dto.qty : 0)) < 1e-9;
      });
      const refunded = sale.returns.reduce((a, r) => a + r.totalPaise, 0);
      const refund = everything ? sale.totalPaise - refunded : Math.round(t.total / 100) * 100;
      if (refund <= 0) throw fieldError("lines", "Nothing to refund on these items.");

      const number = await nextCreditNote(tx, tenantId, sale.store.code);
      const ret = await tx.saleReturn.create({
        data: {
          tenantId, storeId: sale.storeId, saleId: sale.id, number, shiftId, reason: dto.reason, taxablePaise: t.taxable, cgstPaise: t.cgst,
          sgstPaise: t.sgst, igstPaise: t.igst, roundOffPaise: refund - t.total, totalPaise: refund, createdBy: p.userId, approvedBy,
        },
      });
      await tx.saleReturnLine.createMany({
        data: lines.map((l) => ({
          tenantId, returnId: ret.id, saleLineId: l.sl.id, qty: round3(l.dto.qty), restock: l.dto.restock,
          taxablePaise: l.amounts.taxable, cgstPaise: l.amounts.cgst, sgstPaise: l.amounts.sgst, igstPaise: l.amounts.igst, totalPaise: l.amounts.total,
        })),
      });

      // Stock: back into the batches it was sold from, latest allocation first.
      const writeOff: { batchId: string; locationId: string; qty: number }[] = [];
      for (const l of lines) {
        await tx.saleLine.updateMany({ where: { id: l.sl.id }, data: { returnedQty: { increment: round3(l.dto.qty) } } });
        const returnedBefore = num(l.sl.returnedQty)!;
        let skip = returnedBefore;
        let left = round3(l.dto.qty);
        for (const a of [...l.sl.allocations].reverse()) {
          const aq = num(a.qty)!;
          const avail = round3(Math.max(0, aq - skip));
          skip = round3(Math.max(0, skip - aq));
          if (avail <= 0 || left <= 0) continue;
          const take = round3(Math.min(avail, left));
          left = round3(left - take);
          await this.ledger.move(tx, { tenantId, batchId: a.batchId, locationId: a.locationId, type: "RETURN", qty: take, refType: "CN", refId: ret.id, reason: dto.reason, actorId: p.userId });
          if (!l.dto.restock) writeOff.push({ batchId: a.batchId, locationId: a.locationId, qty: take });
        }
      }
      let wastage: { number: string; valuePaise: number } | null = null;
      if (writeOff.length) {
        const batches = await tx.batch.findMany({ where: { id: { in: writeOff.map((w) => w.batchId) } }, include: { tenantProduct: true } });
        const cost = (id: string) => { const b = batches.find((x) => x.id === id)!; return b.costPaise ?? b.tenantProduct.costPaise ?? 0; };
        wastage = await this.stockOps.postAdjustment(tx, tenantId, sale.store, "WASTAGE", "DAMAGED",
          writeOff.map((w) => ({ ...w, qty: -w.qty, unitCostPaise: cost(w.batchId) })), `Returned on ${number}`);
      }

      await tx.payment.createMany({
        data: [{ tenantId, returnId: ret.id, shiftId, method: dto.refundMethod, amountPaise: -refund, reference: dto.refundReference ?? null }],
      });
      await this.audit.write(tx, {
        tenantId, action: "sale.return", entity: "sale_return", entityId: ret.id,
        after: { number, invoiceNo: sale.invoiceNo, refund, method: dto.refundMethod, approvedBy, lines: dto.lines },
      });
      await emit(tx, tenantId, "sale.returned", { saleId: sale.id, returnId: ret.id, number, refundPaise: refund, lines: dto.lines });
      return { id: ret.id, number, invoiceNo: sale.invoiceNo, totalPaise: refund, roundOffPaise: refund - t.total, approvedBy, wastage };
    });
  }
}

/** Shifts: opening float, cash count, variance (FR-POS-06). */
@Injectable()
export class ShiftsService {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  async open(dto: ShiftOpenDto) {
    const tenantId = tenantIdOrThrow();
    const p = currentStaff();
    return this.db.tx(async (tx) => {
      const t = await tx.terminal.findUnique({ where: { id: dto.terminalId } });
      if (!t) throw Problems.notFound("Terminal");
      assertStoreInScope(t.storeId, "pos.bill");
      if (!t.isActive) throw new AppError(409, "TERMINAL_INACTIVE", "This terminal has been switched off by a manager.");
      const open = await tx.shift.findFirst({ where: { terminalId: t.id, status: "OPEN" } });
      if (open) throw new AppError(409, "SHIFT_OPEN", "A shift is already open on this terminal. Close it first.", { shiftId: open.id });
      const s = await tx.shift.create({ data: { tenantId, storeId: t.storeId, terminalId: t.id, cashierId: p.userId, openingFloatPaise: dto.openingFloatPaise } });
      await this.audit.write(tx, { tenantId, action: "shift.open", entity: "shift", entityId: s.id, after: { terminal: t.code, float: dto.openingFloatPaise } });
      return { id: s.id, openedAt: s.openedAt, openingFloatPaise: s.openingFloatPaise, cashierId: p.userId, cashier: p.name };
    });
  }

  /** Cashiers close and see their own shifts; managers any at their stores. */
  private canSee(s: { storeId: string; cashierId: string }) {
    const p = currentStaff();
    const managed = scopedStores("sales.read");
    return s.cashierId === p.userId || managed === null || managed.includes(s.storeId);
  }

  async report(tx: Tx, id: string) {
    const s = await tx.shift.findUnique({ where: { id }, include: { terminal: { select: { code: true, name: true } }, store: { select: { id: true, code: true, name: true } } } });
    if (!s) return null;
    const payments = await tx.payment.findMany({ where: { shiftId: id }, select: { method: true, amountPaise: true, saleId: true } });
    const sales = await tx.sale.aggregate({ where: { shiftId: id }, _count: true, _sum: { totalPaise: true, discountPaise: true }, _max: { billedAt: true } });
    const offline = await tx.sale.count({ where: { shiftId: id, offline: true } });
    const returns = await tx.saleReturn.aggregate({ where: { shiftId: id }, _count: true, _sum: { totalPaise: true } });
    const users = await tx.user.findMany({ where: { id: { in: [s.cashierId, ...(s.closedBy ? [s.closedBy] : [])] } }, select: { id: true, name: true } });
    const by = (m: string, sale: boolean) => payments.filter((x) => x.method === m && (sale ? x.saleId !== null : x.saleId === null)).reduce((a, x) => a + Math.abs(x.amountPaise), 0);
    const tenders = PAYMENT_METHODS.map((m) => ({ method: m, takenPaise: by(m, true), refundedPaise: by(m, false) }));
    const cash = tenders.find((x) => x.method === "CASH")!;
    const expected = s.expectedCashPaise ?? expectedCash(s.openingFloatPaise, cash.takenPaise, cash.refundedPaise);
    return {
      id: s.id, status: s.status, store: s.store, terminal: s.terminal, openedAt: s.openedAt, closedAt: s.closedAt, note: s.note,
      cashierId: s.cashierId, cashier: users.find((u) => u.id === s.cashierId)?.name ?? null, closedBy: users.find((u) => u.id === s.closedBy)?.name ?? null,
      openingFloatPaise: s.openingFloatPaise, bills: sales._count, offlineBills: offline, salesPaise: sales._sum.totalPaise ?? 0, discountPaise: sales._sum.discountPaise ?? 0,
      returns: returns._count, refundsPaise: returns._sum.totalPaise ?? 0, tenders,
      expectedCashPaise: expected, countedCashPaise: s.countedCashPaise, variancePaise: s.variancePaise,
    };
  }

  async get(id: string) {
    tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const r = await this.report(tx, id);
      if (!r || !this.canSee({ storeId: r.store.id, cashierId: r.cashierId })) throw Problems.notFound("Shift");
      return r;
    });
  }

  async close(id: string, dto: ShiftCloseDto) {
    const tenantId = tenantIdOrThrow();
    const p = currentStaff();
    return this.db.tx(async (tx) => {
      const s = await tx.shift.findUnique({ where: { id } });
      if (!s || !this.canSee(s)) throw Problems.notFound("Shift");
      if (s.status !== "OPEN") throw new AppError(409, "SHIFT_CLOSED", "This shift is already closed.");
      const before = (await this.report(tx, id))!;
      const variance = dto.countedCashPaise - before.expectedCashPaise;
      const done = await tx.shift.updateMany({
        where: { id, status: "OPEN" },
        data: { status: "CLOSED", closedAt: new Date(), closedBy: p.userId, countedCashPaise: dto.countedCashPaise, expectedCashPaise: before.expectedCashPaise, variancePaise: variance, note: dto.note ?? null },
      });
      if (!done.count) throw new AppError(409, "SHIFT_CLOSED", "This shift is already closed.");
      await this.audit.write(tx, { tenantId, action: "shift.close", entity: "shift", entityId: id, after: { expected: before.expectedCashPaise, counted: dto.countedCashPaise, variance } });
      if (variance !== 0) await emit(tx, tenantId, "shift.variance", { shiftId: id, storeId: s.storeId, variancePaise: variance });
      return (await this.report(tx, id))!;
    });
  }

  async list(q: ShiftQuery) {
    tenantIdOrThrow();
    const p = currentStaff();
    const managed = scopedStores("sales.read");
    const mine = managed !== null && managed.length === 0;
    const stores = q.storeId ? [q.storeId] : managed;
    if (q.storeId && managed && !mine && !managed.includes(q.storeId)) throw Problems.forbidden("This store isn't one of yours.");
    return this.db.tx(async (tx) => {
      const rows = await tx.shift.findMany({
        where: { ...(mine ? { cashierId: p.userId } : stores ? { storeId: { in: stores } } : {}), ...(q.status ? { status: q.status } : {}) },
        include: { terminal: { select: { code: true } }, store: { select: { id: true, code: true } } }, orderBy: { openedAt: "desc" }, take: 100,
      });
      const users = await tx.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.cashierId))] } }, select: { id: true, name: true } });
      const totals = await tx.sale.groupBy({ by: ["shiftId"], where: { shiftId: { in: rows.map((r) => r.id) } }, _count: { _all: true }, _sum: { totalPaise: true } });
      return rows.map((s) => {
        const t = totals.find((x) => x.shiftId === s.id);
        return {
          id: s.id, status: s.status, store: s.store, terminal: s.terminal.code, cashier: users.find((u) => u.id === s.cashierId)?.name ?? null,
          openedAt: s.openedAt, closedAt: s.closedAt, bills: t?._count._all ?? 0, salesPaise: t?._sum.totalPaise ?? 0, variancePaise: s.variancePaise,
        };
      });
    });
  }
}

/** Conflicts found when offline bills synced (UC-04), for managers to review and close. */
@Injectable()
export class SyncIssuesService {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  async list(q: IssueQuery) {
    tenantIdOrThrow();
    const stores = q.storeId ? (assertStoreInScope(q.storeId, "sales.read"), [q.storeId]) : scopedStores("sales.read");
    return this.db.tx(async (tx) => {
      const rows = await tx.syncIssue.findMany({
        where: { ...(stores ? { storeId: { in: stores } } : {}), ...(q.status === "all" ? {} : { resolvedAt: null }) },
        include: { sale: { select: { id: true, invoiceNo: true, billedAt: true, offline: true, store: { select: { code: true } } } } },
        orderBy: { createdAt: "desc" }, take: 300,
      });
      return rows.map((i) => ({
        id: i.id, code: i.code, message: i.message, detail: i.detail, createdAt: i.createdAt, resolvedAt: i.resolvedAt, resolution: i.resolution,
        sale: { id: i.sale.id, invoiceNo: i.sale.invoiceNo, billedAt: i.sale.billedAt, offline: i.sale.offline, store: i.sale.store.code },
      }));
    });
  }

  async resolve(id: string, dto: ResolveDto) {
    const tenantId = tenantIdOrThrow();
    const p = currentStaff();
    return this.db.tx(async (tx) => {
      const i = await tx.syncIssue.findUnique({ where: { id } });
      if (!i) throw Problems.notFound("Issue");
      assertStoreInScope(i.storeId, "sales.refund");
      if (i.resolvedAt) throw new AppError(409, "ISSUE_RESOLVED", "Already resolved.");
      await tx.syncIssue.updateMany({ where: { id, resolvedAt: null }, data: { resolvedAt: new Date(), resolvedBy: p.userId, resolution: dto.resolution } });
      await this.audit.write(tx, { tenantId, action: "sync_issue.resolve", entity: "sync_issue", entityId: id, after: { code: i.code, resolution: dto.resolution } });
      return { id, resolved: true };
    });
  }
}

@ApiTags("pos")
@ApiBearerAuth()
@Controller("pos")
export class PosOpsController {
  constructor(private readonly returns: ReturnsService, private readonly shifts: ShiftsService, private readonly issues: SyncIssuesService) {}

  @Post("returns") @RequirePermissions("pos.bill")
  @ApiOperation({ summary: "Return items against an invoice and issue a credit note (cashiers need a manager's PIN)" })
  createReturn(@Body() dto: ReturnDto) { return this.returns.create(dto); }

  @Post("shifts") @RequirePermissions("pos.bill")
  @ApiOperation({ summary: "Open a shift on a terminal with the opening float" })
  open(@Body() dto: ShiftOpenDto) { return this.shifts.open(dto); }

  @Get("shifts") @RequirePermissions("pos.bill")
  list(@Query() q: ShiftQuery) { return this.shifts.list(q); }

  @Get("shifts/:id") @RequirePermissions("pos.bill")
  @ApiOperation({ summary: "Shift report: bills, tenders, refunds, expected cash and variance" })
  get(@Param("id", ParseUUIDPipe) id: string) { return this.shifts.get(id); }

  @Post("shifts/:id/close") @HttpCode(200) @RequirePermissions("pos.bill")
  @ApiOperation({ summary: "Close a shift with the counted cash; returns the variance report" })
  close(@Param("id", ParseUUIDPipe) id: string, @Body() dto: ShiftCloseDto) { return this.shifts.close(id, dto); }

  @Get("sync-issues") @RequirePermissions("sales.read")
  listIssues(@Query() q: IssueQuery) { return this.issues.list(q); }

  @Post("sync-issues/:id/resolve") @HttpCode(200) @RequirePermissions("sales.refund")
  resolve(@Param("id", ParseUUIDPipe) id: string, @Body() dto: ResolveDto) { return this.issues.resolve(id, dto); }
}
