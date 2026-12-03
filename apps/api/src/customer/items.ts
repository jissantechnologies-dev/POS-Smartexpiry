import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Put, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import type { HouseholdItem, Tx } from "@smartexpiry/db";
import {
  STORAGE_AREAS, classifyCode, daysUntil, inventoryBucket, remainingQty, usedPct,
  type ExpirySource, type StorageArea, type WasteSummary,
} from "@smartexpiry/shared";
import { Transform, Type } from "class-transformer";
import { IsIn, IsInt, IsISO8601, IsNumber, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min } from "class-validator";
import { Audience } from "../auth/decorators.js";
import { addDays, fieldError, num, toDate, todayIst, ymd } from "../catalogue/common.js";
import { AppError, Problems } from "../common/problem.js";
import { DbService } from "../db/db.service.js";
import { ReminderPlanner } from "../notify/planner.js";
import { currentCustomer, todayDate } from "./common.js";

const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);
const CUSTOMER_SOURCES = ["GS1", "OCR_CONFIRMED", "MANUAL"] as const;
const UOMS = ["PCS", "KG", "L"] as const;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class ItemsQuery {
  @ApiPropertyOptional({ format: "uuid", description: "Defaults to the household the app is open on" }) @IsOptional() @IsUUID() householdId?: string;
  @ApiPropertyOptional({ enum: ["ACTIVE", "HISTORY"], default: "ACTIVE" }) @IsOptional() @IsIn(["ACTIVE", "HISTORY"]) view?: "ACTIVE" | "HISTORY";
}
export class LookupQuery {
  @ApiProperty({ example: "8901262150040", description: "Whatever the camera read: EAN/UPC, GS1 DataMatrix or text" }) @IsString() @Length(1, 120) code: string;
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() householdId?: string;
}
export class AddItemDto {
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() householdId?: string;
  @ApiPropertyOptional({ example: "(01)08901058000290(17)270331(10)MG25K05", description: "The scanned code; a GS1 code fills expiry and batch" })
  @IsOptional() @IsString() @MaxLength(120) code?: string;
  @ApiProperty({ example: "Maggi Masala Noodles 280 g" }) @Transform(trim) @IsString() @Length(1, 200) name: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(80) brand?: string;
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001) @Max(10_000) qty?: number;
  @ApiPropertyOptional({ enum: UOMS, default: "PCS" }) @IsOptional() @IsIn(UOMS) uom?: (typeof UOMS)[number];
  @ApiPropertyOptional({ enum: STORAGE_AREAS }) @IsOptional() @IsIn(STORAGE_AREAS) storage?: StorageArea;
  @ApiPropertyOptional({ example: "2027-03-31", description: "Leave out to save it as 'expiry needed'" }) @IsOptional() @Matches(DATE) expiryDate?: string;
  @ApiPropertyOptional({ enum: CUSTOMER_SOURCES, description: "Required with expiryDate. OCR dates must have been confirmed by the user." })
  @IsOptional() @IsIn(CUSTOMER_SOURCES) expirySource?: (typeof CUSTOMER_SOURCES)[number];
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(40) batchNo?: string;
  @ApiPropertyOptional({ description: "What you paid, paise" }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10_000_000) pricePaise?: number;
  @ApiPropertyOptional({ example: "2026-12-01" }) @IsOptional() @IsISO8601() purchasedAt?: string;
}
export class UpdateItemDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @Length(1, 200) name?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001) @Max(10_000) qty?: number;
  @ApiPropertyOptional({ enum: STORAGE_AREAS }) @IsOptional() @IsIn(STORAGE_AREAS) storage?: StorageArea;
}
export class UseDto {
  @ApiPropertyOptional({ description: "How much; leave out for all of it" }) @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001) qty?: number;
}
export class ExpiryDto {
  @ApiProperty({ example: "2027-03-31" }) @Matches(DATE) date: string;
  @ApiProperty({ enum: CUSTOMER_SOURCES }) @IsIn(CUSTOMER_SOURCES) source: (typeof CUSTOMER_SOURCES)[number];
  @ApiPropertyOptional({ example: "Pack says 31 Mar" }) @IsOptional() @Transform(trim) @IsString() @MaxLength(200) reason?: string;
}
export class SummaryQuery {
  @ApiPropertyOptional({ example: "2026-11" }) @IsOptional() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/) month?: string;
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() householdId?: string;
}

function storageFor(category: string | null | undefined): StorageArea {
  const c = (category ?? "").toLowerCase();
  if (/frozen|ice cream/.test(c)) return "FREEZER";
  if (/dairy|milk|vegetable|fruit|meat|fish|egg/.test(c)) return "FRIDGE";
  return "PANTRY";
}

/** No date further out than packs are made for, and nothing absurdly old. */
function dateProblem(date: string): string | null {
  const t = todayIst();
  if (date < addDays(t, -730)) return "That date is more than two years ago.";
  if (date > addDays(t, 365 * 15)) return "That date is more than 15 years away. Check the year.";
  return null;
}

/** Household inventory (FR-APP-02/04/05/08, UC-06). Row-level security limits every query to the caller's households. */
@Injectable()
export class ItemsService {
  constructor(private readonly db: DbService, private readonly planner: ReminderPlanner) {}

  /** The household asked for if the caller is a member of it; otherwise the one the app is open on. */
  private async household(tx: Tx, requested?: string): Promise<{ id: string; name: string }> {
    const me = currentCustomer().customerId;
    if (requested) {
      const h = await tx.household.findFirst({ where: { id: requested, members: { some: { customerId: me } } }, select: { id: true, name: true } });
      if (!h) throw Problems.notFound("Household");
      return h;
    }
    const [r] = await tx.$queryRaw<{ id: string }[]>`SELECT ensure_my_household() AS id`;
    return tx.household.findUniqueOrThrow({ where: { id: r!.id }, select: { id: true, name: true } });
  }

  /** Names of shops the caller has bought from (tenants are invisible to customers under RLS). */
  private async shops(tx: Tx): Promise<Map<string, string>> {
    const rows = await tx.$queryRaw<{ tenant_id: string; name: string }[]>`SELECT tenant_id, name FROM my_retailers()`;
    return new Map(rows.map((r) => [r.tenant_id, r.name]));
  }

  private view(i: HouseholdItem, shops: Map<string, string>, today = todayDate()) {
    const expiry = ymd(i.expiryDate);
    return {
      id: i.id, householdId: i.householdId, name: i.name, brand: i.brand, gtin: i.gtin, qty: num(i.qty)!, uom: i.uom, storage: i.storage,
      status: i.status, statusAt: i.statusAt, expiryDate: expiry, expirySource: i.expirySource, bucket: inventoryBucket(expiry, today),
      daysLeft: expiry ? daysUntil(expiry, today) : null, batchNo: i.batchNo, purchasedAt: i.purchasedAt, pricePaise: i.pricePaise,
      boughtAt: i.tenantId ? (shops.get(i.tenantId) ?? "A linked shop") : null, linked: !!i.saleId,
    };
  }

  async list(q: ItemsQuery) {
    return this.db.tx(async (tx) => {
      const h = await this.household(tx, q.householdId);
      const history = q.view === "HISTORY";
      const items = await tx.householdItem.findMany({
        where: { householdId: h.id, status: history ? { not: "ACTIVE" } : "ACTIVE" },
        orderBy: history ? [{ statusAt: "desc" }] : [{ expiryDate: { sort: "asc", nulls: "first" } }, { name: "asc" }],
        take: history ? 200 : 1000,
      });
      const shops = await this.shops(tx);
      const today = todayDate();
      return { household: h, items: items.map((i) => this.view(i, shops, today)) };
    });
  }

  async get(id: string) {
    return this.db.tx(async (tx) => {
      const i = await tx.householdItem.findUnique({
        where: { id },
        include: { events: { orderBy: { at: "desc" }, take: 50 }, changes: { orderBy: { at: "desc" }, take: 20 } },
      });
      if (!i) throw Problems.notFound("Item");
      const actors = [...new Set([i.addedBy, ...i.events.map((e) => e.actorId), ...i.changes.map((c) => c.actorId)].filter((x): x is string => !!x))];
      const people = new Map((await tx.customer.findMany({ where: { id: { in: actors } }, select: { id: true, name: true } })).map((c) => [c.id, c.name ?? "A member"]));
      return {
        ...this.view(i, await this.shops(tx)),
        addedBy: i.addedBy ? (people.get(i.addedBy) ?? null) : null,
        events: i.events.map((e) => ({ kind: e.kind, qty: num(e.qty), valuePaise: e.valuePaise, daysLeft: e.daysLeft, by: e.actorId ? (people.get(e.actorId) ?? null) : null, at: e.at })),
        expiryChanges: i.changes.map((c) => ({ from: ymd(c.oldDate), to: ymd(c.newDate), source: c.source, reason: c.reason, by: c.actorId ? (people.get(c.actorId) ?? null) : null, at: c.at })),
        // Phase 9: the caller's own upcoming reminders for this item (each member has their own).
        myReminders: (await tx.reminder.findMany({ where: { itemId: id, customerId: currentCustomer().customerId, status: "PENDING" }, orderBy: { dueAt: "asc" }, select: { dueAt: true, kind: true } })),
      };
    });
  }

  /** What a scanned code is: the product, a GS1 expiry and batch, and what this household called it last time. */
  async lookup(q: LookupQuery) {
    const code = classifyCode(q.code);
    const gtin = code.kind === "gtin" ? code.gtin : code.kind === "gs1" ? (code.gtin ?? null) : null;
    return this.db.tx(async (tx) => {
      const h = await this.household(tx, q.householdId);
      const product = gtin ? await tx.product.findUnique({ where: { gtin } }) : null;
      const previous = gtin ? await tx.householdItem.findFirst({ where: { householdId: h.id, gtin }, orderBy: { createdAt: "desc" } }) : null;
      const gs1 = code.kind === "gs1" ? code.data : null;
      return {
        kind: code.kind, gtin,
        gs1: gs1 ? { expiry: gs1.expiry ?? null, bestBefore: gs1.bestBefore ?? null, mfgDate: gs1.mfgDate ?? null, batch: gs1.batch ?? null } : null,
        product: product ? {
          id: product.id, name: product.name, brand: product.brand, netQuantity: product.netQuantity, category: product.category,
          uom: product.uom, typicalShelfLifeDays: product.typicalShelfLifeDays,
        } : null,
        previous: previous ? { name: previous.name, brand: previous.brand, storage: previous.storage } : null,
        suggestedStorage: previous?.storage ?? storageFor(product?.category),
      };
    });
  }

  async add(dto: AddItemDto) {
    const me = currentCustomer().customerId;
    const code = dto.code ? classifyCode(dto.code) : null;
    const gs1 = code?.kind === "gs1" ? code.data : null;
    const gtin = code?.kind === "gtin" ? code.gtin : code?.kind === "gs1" ? (code.gtin ?? null) : null;
    const gs1Date = gs1?.expiry ?? gs1?.bestBefore ?? null;

    let expiry: string | null = dto.expiryDate ?? null;
    let source: ExpirySource | null = dto.expirySource ?? null;
    if (!expiry && gs1Date) { expiry = gs1Date; source = "GS1"; }
    if (expiry && !source) throw fieldError("expirySource", "Say where the date came from: GS1, OCR_CONFIRMED or MANUAL.");
    if (!expiry && source) throw fieldError("expiryDate", "Give the date, or leave the source out.");
    if (source === "GS1" && expiry !== gs1Date) throw fieldError("expirySource", "Only a date read from the scanned GS1 code can be marked GS1.");
    const problem = expiry ? dateProblem(expiry) : null;
    if (problem) throw fieldError("expiryDate", problem);

    return this.db.tx(async (tx) => {
      const h = await this.household(tx, dto.householdId);
      const product = gtin ? await tx.product.findUnique({ where: { gtin }, select: { id: true, category: true, uom: true } }) : null;
      const qty = dto.qty ?? 1;
      const item = await tx.householdItem.create({
        data: {
          householdId: h.id, productId: product?.id ?? null, gtin, name: dto.name, brand: dto.brand ?? null,
          batchNo: dto.batchNo ?? gs1?.batch ?? null, purchasedAt: dto.purchasedAt ? new Date(dto.purchasedAt) : new Date(),
          expiryDate: toDate(expiry), expirySource: source, qty, uom: dto.uom ?? product?.uom ?? "PCS",
          storage: dto.storage ?? storageFor(product?.category), pricePaise: dto.pricePaise ?? null, addedBy: me,
        },
      });
      await tx.itemEvent.create({ data: { itemId: item.id, householdId: h.id, kind: "ADDED", qty, valuePaise: dto.pricePaise ?? null, actorId: me } });
      await this.planner.planOwn(tx);
      return this.view(item, new Map());
    });
  }

  async update(id: string, dto: UpdateItemDto) {
    const me = currentCustomer().customerId;
    return this.db.tx(async (tx) => {
      const i = await this.active(tx, id);
      const moved = dto.storage && dto.storage !== i.storage;
      const out = await tx.householdItem.update({ where: { id }, data: { name: dto.name, qty: dto.qty, storage: dto.storage } });
      if (moved) await tx.itemEvent.create({ data: { itemId: id, householdId: i.householdId, kind: "MOVED", actorId: me } });
      await this.planner.planOwn(tx);
      return this.view(out, await this.shops(tx));
    });
  }

  /** FR-APP-05: used up or thrown away, in full or in part. Either way, reminders stop once nothing is left. */
  async use(id: string, kind: "CONSUMED" | "DISCARDED", dto: UseDto) {
    const me = currentCustomer().customerId;
    return this.db.tx(async (tx) => {
      const i = await this.active(tx, id);
      const have = num(i.qty)!;
      const used = dto.qty ?? have;
      if (used > have + 0.0005) throw fieldError("qty", `Only ${have} left.`);
      const left = remainingQty(have, used);
      const value = await this.valueOf(tx, i, used);
      const expiry = ymd(i.expiryDate);
      // Using everything changes the status and keeps the quantity, so "undo" can put it back as it was.
      const out = await tx.householdItem.update({
        where: { id },
        data: left > 0 ? { qty: left } : { status: kind, statusAt: new Date() },
      });
      await tx.itemEvent.create({
        data: { itemId: id, householdId: i.householdId, kind, qty: used, valuePaise: value, daysLeft: expiry ? daysUntil(expiry, todayDate()) : null, actorId: me },
      });
      await this.planner.planOwn(tx);
      return this.view(out, await this.shops(tx));
    });
  }

  /** Gone without being used or wasted (given away, a duplicate entry). Not counted in the summary. */
  async remove(id: string) {
    const me = currentCustomer().customerId;
    return this.db.tx(async (tx) => {
      const i = await this.active(tx, id);
      const out = await tx.householdItem.update({ where: { id }, data: { status: "REMOVED", statusAt: new Date() } });
      await tx.itemEvent.create({ data: { itemId: id, householdId: i.householdId, kind: "REMOVED", qty: i.qty, actorId: me } });
      await this.planner.planOwn(tx);
      return this.view(out, await this.shops(tx));
    });
  }

  /** Undo: back on the shelf. The summary drops the last use or discard. */
  async restore(id: string) {
    const me = currentCustomer().customerId;
    return this.db.tx(async (tx) => {
      const i = await tx.householdItem.findUnique({ where: { id } });
      if (!i) throw Problems.notFound("Item");
      if (i.status === "ACTIVE") throw new AppError(409, "ITEM_ACTIVE", "This item is already on the shelf.");
      const out = await tx.householdItem.update({ where: { id }, data: { status: "ACTIVE", statusAt: new Date() } });
      await tx.itemEvent.create({ data: { itemId: id, householdId: i.householdId, kind: "RESTORED", qty: i.qty, actorId: me } });
      await this.planner.planOwn(tx);
      return this.view(out, await this.shops(tx));
    });
  }

  async setExpiry(id: string, dto: ExpiryDto) {
    const me = currentCustomer().customerId;
    const problem = dateProblem(dto.date);
    if (problem) throw fieldError("date", problem);
    return this.db.tx(async (tx) => {
      const i = await this.active(tx, id);
      const out = await tx.householdItem.update({ where: { id }, data: { expiryDate: toDate(dto.date), expirySource: dto.source } });
      await tx.expiryChange.create({
        data: { itemId: id, householdId: i.householdId, oldDate: i.expiryDate, newDate: toDate(dto.date)!, source: dto.source, reason: dto.reason ?? null, actorId: me },
      });
      await tx.itemEvent.create({ data: { itemId: id, householdId: i.householdId, kind: "EXPIRY_CHANGED", actorId: me } });
      await this.planner.planOwn(tx);
      return this.view(out, await this.shops(tx));
    });
  }

  /** FR-APP-08: what the household ate, what it threw away, and what was saved close to expiry. */
  async summary(q: SummaryQuery): Promise<WasteSummary & { household: { id: string; name: string }; months: { month: string; consumedPaise: number; wastedPaise: number }[] }> {
    const month = q.month ?? todayIst().slice(0, 7);
    return this.db.tx(async (tx) => {
      const h = await this.household(tx, q.householdId);
      const [y, m] = month.split("-").map(Number) as [number, number];
      const from = new Date(Date.UTC(y, m - 6, 1)); // six months for the trend
      const to = new Date(Date.UTC(y, m, 1));
      const events = await tx.itemEvent.findMany({
        where: { householdId: h.id, kind: { in: ["CONSUMED", "DISCARDED", "RESTORED"] }, at: { gte: from, lt: to } },
        orderBy: { at: "asc" },
      });
      // A restore cancels the item's last use or discard.
      const kept: typeof events = [];
      for (const e of events) {
        if (e.kind === "RESTORED") {
          const idx = kept.map((k) => k.itemId).lastIndexOf(e.itemId);
          if (idx >= 0) kept.splice(idx, 1);
        } else kept.push(e);
      }
      const key = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(d).slice(0, 7);
      const inMonth = kept.filter((e) => key(e.at) === month);
      const agg = (rows: typeof kept) => ({ items: new Set(rows.map((r) => r.itemId)).size, valuePaise: rows.reduce((s, r) => s + (r.valuePaise ?? 0), 0) });
      const consumed = agg(inMonth.filter((e) => e.kind === "CONSUMED"));
      const wasted = agg(inMonth.filter((e) => e.kind === "DISCARDED"));
      const saved = agg(inMonth.filter((e) => e.kind === "CONSUMED" && e.daysLeft != null && e.daysLeft >= 0 && e.daysLeft <= 3));
      const months: { month: string; consumedPaise: number; wastedPaise: number }[] = [];
      for (let k = 5; k >= 0; k--) {
        const d = new Date(Date.UTC(y, m - 1 - k, 1));
        const mk = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
        const rows = kept.filter((e) => key(e.at) === mk);
        months.push({ month: mk, consumedPaise: agg(rows.filter((e) => e.kind === "CONSUMED")).valuePaise, wastedPaise: agg(rows.filter((e) => e.kind === "DISCARDED")).valuePaise });
      }
      return { household: h, month, consumed, wasted, savedNearExpiry: saved, usedPct: usedPct(consumed.valuePaise, wasted.valuePaise), months };
    });
  }

  private async active(tx: Tx, id: string) {
    const i = await tx.householdItem.findUnique({ where: { id } });
    if (!i) throw Problems.notFound("Item");
    if (i.status !== "ACTIVE") throw new AppError(409, "ITEM_NOT_ACTIVE", "This item is no longer on the shelf. Undo first to change it.");
    return i;
  }

  /** Share of what was paid, by quantity against what was first added. */
  private async valueOf(tx: Tx, i: HouseholdItem, qty: number): Promise<number | null> {
    if (i.pricePaise == null) return null;
    const added = await tx.itemEvent.findFirst({ where: { itemId: i.id, kind: "ADDED" }, orderBy: { at: "asc" }, select: { qty: true } });
    const base = num(added?.qty) ?? num(i.qty)!;
    return base > 0 ? Math.round((i.pricePaise * qty) / base) : null;
  }
}

@ApiTags("customer")
@ApiBearerAuth()
@Audience("customer")
@Controller("me")
export class ItemsController {
  constructor(private readonly svc: ItemsService) {}

  @Get("items") @ApiOperation({ summary: "Household inventory: on the shelf (soonest expiry first) or history" })
  list(@Query() q: ItemsQuery) { return this.svc.list(q); }

  @Get("items/:id") @ApiOperation({ summary: "An item with its history and expiry changes" })
  get(@Param("id", ParseUUIDPipe) id: string) { return this.svc.get(id); }

  @Get("lookup") @ApiOperation({ summary: "What a scanned code is (FR-APP-02): product, GS1 expiry and batch, last name used" })
  lookup(@Query() q: LookupQuery) { return this.svc.lookup(q); }

  @Post("items") @ApiOperation({ summary: "Add an item (UC-06). Without a date it's saved as 'expiry needed'; no date is invented." })
  add(@Body() dto: AddItemDto) { return this.svc.add(dto); }

  @Patch("items/:id") @ApiOperation({ summary: "Rename, correct the quantity, or move (fridge, freezer, pantry)" })
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateItemDto) { return this.svc.update(id, dto); }

  @Post("items/:id/use") @HttpCode(200) @ApiOperation({ summary: "Used, in full or in part (FR-APP-05)" })
  use(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UseDto) { return this.svc.use(id, "CONSUMED", dto); }

  @Post("items/:id/discard") @HttpCode(200) @ApiOperation({ summary: "Thrown away, in full or in part" })
  discard(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UseDto) { return this.svc.use(id, "DISCARDED", dto); }

  @Post("items/:id/remove") @HttpCode(200) @ApiOperation({ summary: "Gone for another reason (not counted as used or wasted)" })
  remove(@Param("id", ParseUUIDPipe) id: string) { return this.svc.remove(id); }

  @Post("items/:id/restore") @HttpCode(200) @ApiOperation({ summary: "Undo: back on the shelf" })
  restore(@Param("id", ParseUUIDPipe) id: string) { return this.svc.restore(id); }

  @Put("items/:id/expiry") @ApiOperation({ summary: "Set or correct the expiry date; OCR dates only after the user confirmed them" })
  setExpiry(@Param("id", ParseUUIDPipe) id: string, @Body() dto: ExpiryDto) { return this.svc.setExpiry(id, dto); }

  @Get("summary") @ApiOperation({ summary: "Monthly use, waste and savings (FR-APP-08), with a six-month trend" })
  summary(@Query() q: SummaryQuery) { return this.svc.summary(q); }
}

