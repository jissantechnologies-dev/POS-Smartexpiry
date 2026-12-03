import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { CONSENT_PURPOSE, normalizeIndianMobile, type ConsentChannel } from "@smartexpiry/shared";
import { Type } from "class-transformer";
import { IsInt, IsOptional, IsString, IsUUID, Length, Max, Min } from "class-validator";
import { Audience, RequirePermissions } from "../auth/decorators.js";
import { OtpService } from "../auth/otp.service.js";
import { assertStoreInScope, fieldError, tenantIdOrThrow } from "../catalogue/common.js";
import { AuditService } from "../common/infra.js";
import { currentStaff } from "../common/context.js";
import { AppError, Problems } from "../common/problem.js";
import { DbService } from "../db/db.service.js";
import { ReminderPlanner } from "../notify/planner.js";
import { currentCustomer, mobileHash } from "./common.js";

export class GrantDto {
  @ApiPropertyOptional({ default: 30, description: "Also link this shop's bills from the last N days (0-90); unexpired items join the household" })
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(90) linkRecentDays?: number;
}
export class PurchasesQuery {
  @ApiPropertyOptional({ default: 50 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}
export class TillConsentCodeDto {
  @ApiProperty({ example: "98450 12345" }) @IsString() @Length(10, 16) mobile: string;
}
export class TillConsentDto {
  @ApiProperty({ example: "98450 12345" }) @IsString() @Length(10, 16) mobile: string;
  @ApiProperty({ example: "123456", description: "The code the customer received by SMS and read out" }) @IsString() @Length(4, 8) code: string;
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() storeId?: string;
}

interface RetailerRow {
  tenant_id: string; name: string; city: string | null; visits: bigint; last_visit: Date | null;
  channel: ConsentChannel | null; granted_at: Date | null; revoked_at: Date | null;
}
const retailerView = (r: RetailerRow) => ({
  tenantId: r.tenant_id, name: r.name, city: r.city, visits: Number(r.visits), lastVisit: r.last_visit,
  linked: !!r.channel && !r.revoked_at, channel: r.channel, grantedAt: r.granted_at, revokedAt: r.revoked_at,
});

/** FR-APP-07, UC-11: which shops may link bills to the household. DPDP: one purpose, logged, revocable. */
@Injectable()
export class ConsentsService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly planner: ReminderPlanner) {}

  async retailers() {
    return this.db.tx(async (tx) => {
      const rows = await tx.$queryRaw<RetailerRow[]>`SELECT * FROM my_retailers()`;
      return { purpose: CONSENT_PURPOSE, retailers: rows.map(retailerView) };
    });
  }

  async grant(tenantId: string, dto: GrantDto) {
    const me = currentCustomer().customerId;
    return this.db.tx(async (tx) => {
      const rows = await tx.$queryRaw<RetailerRow[]>`SELECT * FROM my_retailers() WHERE tenant_id = ${tenantId}::uuid`;
      // In the app you can link a shop your number has been billed at; elsewhere it's the till (code) or the store QR.
      if (!rows[0]) throw Problems.notFound("Shop");
      const c = await tx.customer.findUniqueOrThrow({ where: { id: me }, select: { mobile: true } });
      const existing = await tx.retailerConsent.findUnique({ where: { customerId_tenantId: { customerId: me, tenantId } } });
      let changed = true;
      if (!existing) await tx.retailerConsent.create({ data: { customerId: me, tenantId, channel: "APP" } });
      else if (existing.revokedAt) {
        await tx.retailerConsent.update({ where: { id: existing.id }, data: { channel: "APP", grantedAt: new Date(), revokedAt: null, grantedBy: null, storeId: null } });
      } else changed = false;
      if (changed) {
        await tx.consentEvent.create({ data: { customerId: me, mobileHash: mobileHash(c.mobile), tenantId, action: "GRANTED", channel: "APP", actorType: "CUSTOMER", actorId: me } });
        await this.audit.write(tx, { tenantId: null, action: "consent.granted", entity: "retailer_consent", entityId: tenantId, after: { channel: "APP" } });
      }
      const [r] = await tx.$queryRaw<{ n: number }[]>`SELECT link_my_purchases(${tenantId}::uuid, ${dto.linkRecentDays ?? 30}::int) AS n`;
      if (r?.n) await this.planner.planOwn(tx);
      return { tenantId, linked: true, itemsAdded: r?.n ?? 0 };
    });
  }

  async revoke(tenantId: string) {
    const me = currentCustomer().customerId;
    return this.db.tx(async (tx) => {
      const existing = await tx.retailerConsent.findUnique({ where: { customerId_tenantId: { customerId: me, tenantId } } });
      if (!existing || existing.revokedAt) return { tenantId, linked: false, billsUnlinked: 0 };
      const c = await tx.customer.findUniqueOrThrow({ where: { id: me }, select: { mobile: true } });
      await tx.retailerConsent.update({ where: { id: existing.id }, data: { revokedAt: new Date() } });
      await tx.consentEvent.create({ data: { customerId: me, mobileHash: mobileHash(c.mobile), tenantId, action: "REVOKED", channel: existing.channel, actorType: "CUSTOMER", actorId: me } });
      await this.audit.write(tx, { tenantId: null, action: "consent.revoked", entity: "retailer_consent", entityId: tenantId });
      const [r] = await tx.$queryRaw<{ n: number }[]>`SELECT unlink_my_purchases(${tenantId}::uuid) AS n`;
      return { tenantId, linked: false, billsUnlinked: r?.n ?? 0 };
    });
  }

  async purchases(q: PurchasesQuery) {
    return this.db.tx(async (tx) => {
      const rows = await tx.$queryRaw<{
        sale_id: string; tenant_id: string; retailer: string; store: string; city: string | null; invoice_no: string; billed_at: Date; total_paise: number;
        items: { name: string; qty: string | number; totalPaise: number }[];
      }[]>`SELECT * FROM my_purchases(${q.limit ?? 50}::int)`;
      return rows.map((r) => ({
        saleId: r.sale_id, tenantId: r.tenant_id, retailer: r.retailer, store: r.store, city: r.city, invoiceNo: r.invoice_no,
        billedAt: r.billed_at, totalPaise: r.total_paise, items: r.items.map((i) => ({ ...i, qty: Number(i.qty) })),
      }));
    });
  }

  async log() {
    const me = currentCustomer().customerId;
    return this.db.tx(async (tx) => {
      const names = new Map((await tx.$queryRaw<RetailerRow[]>`SELECT * FROM my_retailers()`).map((r) => [r.tenant_id, r.name]));
      const rows = await tx.consentEvent.findMany({ where: { customerId: me }, orderBy: { at: "desc" }, take: 100 });
      return rows.map((e) => ({ action: e.action, retailer: names.get(e.tenantId) ?? "A shop", channel: e.channel, by: e.actorType, at: e.at }));
    });
  }
}

/** FR-POS-08 at the till: the customer proves they agree by reading out a code sent to their phone. */
@Injectable()
export class TillConsentService {
  constructor(private readonly db: DbService, private readonly otp: OtpService, private readonly audit: AuditService) {}

  async sendCode(dto: TillConsentCodeDto) {
    const tenantId = tenantIdOrThrow();
    const mobile = normalizeIndianMobile(dto.mobile);
    if (!mobile) throw fieldError("mobile", "Enter a valid 10-digit Indian mobile number.");
    const shop = await this.db.tx((tx) => tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { legalName: true } }));
    const r = await this.otp.issue("CONSENT", mobile, {
      key: "otp_consent_store", vars: { store: shop.legalName },
      text: `{code} is your code to let ${shop.legalName} add your bills to your SmartExpiry household, for expiry reminders. Share it with the cashier only if you agree.`,
    });
    return { sent: true, ...r };
  }

  async confirm(dto: TillConsentDto) {
    const p = currentStaff();
    const tenantId = tenantIdOrThrow();
    const mobile = normalizeIndianMobile(dto.mobile);
    if (!mobile) throw fieldError("mobile", "Enter a valid 10-digit Indian mobile number.");
    if (dto.storeId) assertStoreInScope(dto.storeId, "pos.bill");
    await this.otp.verify("CONSENT", mobile, dto.code);
    return this.db.tx(async (tx) => {
      // The code proves the number: create the shopper if they're new (they get a household to sign in to later).
      const [u] = await tx.$queryRaw<{ id: string }[]>`SELECT customer_upsert(${mobile}, NULL::text) AS id`;
      const customerId = u!.id;
      const existing = await tx.retailerConsent.findUnique({ where: { customerId_tenantId: { customerId, tenantId } } });
      const data = { channel: "POS_OTP" as const, grantedBy: p.userId, storeId: dto.storeId ?? null, grantedAt: new Date(), revokedAt: null };
      if (!existing) await tx.retailerConsent.create({ data: { customerId, tenantId, ...data } });
      else if (existing.revokedAt) await tx.retailerConsent.update({ where: { id: existing.id }, data });
      if (!existing || existing.revokedAt) {
        await tx.consentEvent.create({ data: { customerId, mobileHash: mobileHash(mobile), tenantId, action: "GRANTED", channel: "POS_OTP", actorType: "STAFF", actorId: p.userId } });
        await this.audit.write(tx, { tenantId, action: "consent.granted", entity: "retailer_consent", entityId: customerId, after: { channel: "POS_OTP", storeId: dto.storeId ?? null } });
      }
      const c = await tx.customer.findUnique({ where: { id: customerId }, select: { name: true } });
      return { mobile, linked: true, name: c?.name ?? null };
    });
  }
}

@ApiTags("customer")
@ApiBearerAuth()
@Audience("customer")
@Controller("me")
export class ConsentsController {
  constructor(private readonly svc: ConsentsService) {}

  @Get("retailers") @ApiOperation({ summary: "Shops your number has been billed at, and which may link bills to your household" })
  retailers() { return this.svc.retailers(); }

  @Post("retailers/:tenantId/consent") @HttpCode(200) @ApiOperation({ summary: "Let this shop link your bills (and, optionally, recent ones)" })
  grant(@Param("tenantId", ParseUUIDPipe) tenantId: string, @Body() dto: GrantDto) { return this.svc.grant(tenantId, dto); }

  @Delete("retailers/:tenantId/consent") @ApiOperation({ summary: "Revoke (UC-11): future bills don't link; past bills are unlinked; your items stay" })
  revoke(@Param("tenantId", ParseUUIDPipe) tenantId: string) { return this.svc.revoke(tenantId); }

  @Get("purchases") @ApiOperation({ summary: "Bills linked to you, from shops you've consented to" })
  purchases(@Query() q: PurchasesQuery) { return this.svc.purchases(q); }

  @Get("consents/log") @ApiOperation({ summary: "Every consent you gave or withdrew" })
  log() { return this.svc.log(); }
}

@ApiTags("pos")
@ApiBearerAuth()
@Controller("pos/consents")
export class TillConsentController {
  constructor(private readonly svc: TillConsentService) {}

  @Post("code") @HttpCode(200) @RequirePermissions("pos.bill")
  @ApiOperation({ summary: "Text the customer a code to link this shop's bills to their SmartExpiry household" })
  code(@Body() dto: TillConsentCodeDto) { return this.svc.sendCode(dto); }

  @Post() @HttpCode(200) @RequirePermissions("pos.bill")
  @ApiOperation({ summary: "Record the customer's consent with the code they read out" })
  confirm(@Body() dto: TillConsentDto) { return this.svc.confirm(dto); }
}

