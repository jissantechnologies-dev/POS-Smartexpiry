import { Body, Controller, Get, HttpCode, Injectable, Patch, Post, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { IsIn, IsOptional, IsString, Length } from "class-validator";
import { Transform } from "class-transformer";
import { Audience, CurrentPrincipal } from "../auth/decorators.js";
import { OtpService } from "../auth/otp.service.js";
import type { CustomerPrincipal } from "../common/context.js";
import { ymd, num } from "../catalogue/common.js";
import { DbService } from "../db/db.service.js";
import { fromRaise } from "./common.js";

const LOCALES = ["en-IN", "hi-IN", "kn-IN", "ta-IN", "ml-IN", "te-IN"] as const;

export class CustomerUpdateDto {
  @ApiPropertyOptional({ example: "Priya Menon" }) @IsOptional() @Transform(({ value }) => (typeof value === "string" ? value.trim() : value)) @IsString() @Length(1, 80) name?: string;
  @ApiPropertyOptional({ enum: LOCALES }) @IsOptional() @IsIn(LOCALES) locale?: string;
}
export class EraseDto {
  @ApiProperty({ example: "123456", description: "The code from POST /me/erase/code" }) @IsString() @Length(4, 8) code: string;
}

@Injectable()
export class CustomerService {
  constructor(private readonly db: DbService, private readonly otp: OtpService) {}

  /** DPDP: everything we hold about the signed-in customer, as one JSON document. */
  async export(customerId: string) {
    return this.db.tx(async (tx) => {
      const me = await tx.customer.findUniqueOrThrow({ where: { id: customerId } });
      const households = await tx.household.findMany({
        where: { members: { some: { customerId } } },
        include: {
          members: { where: { customerId } },
          items: { include: { events: { orderBy: { at: "asc" } }, changes: { orderBy: { at: "asc" } } }, orderBy: { createdAt: "asc" } },
        },
      });
      const consents = await tx.retailerConsent.findMany({ where: { customerId } });
      const consentLog = await tx.consentEvent.findMany({ where: { customerId }, orderBy: { at: "asc" } });
      const shops = new Map((await tx.$queryRaw<{ tenant_id: string; name: string }[]>`SELECT tenant_id, name FROM my_retailers()`).map((r) => [r.tenant_id, r.name]));
      const purchases = await tx.$queryRaw<unknown[]>`SELECT * FROM my_purchases(200)`;
      const inbox = await tx.notification.findMany({ where: { customerId, channel: "IN_APP" }, orderBy: { createdAt: "asc" } });
      const devices = await tx.deviceToken.findMany({ where: { customerId }, select: { platform: true, provider: true, createdAt: true, lastSeenAt: true, disabledAt: true } });
      return {
        exportedAt: new Date().toISOString(),
        profile: { mobile: me.mobile, name: me.name, language: me.locale, joined: me.createdAt, email: me.email, emailVerifiedAt: me.emailVerifiedAt },
        reminderSettings: { remindAt: me.remindAt, quietStart: me.quietStart, quietEnd: me.quietEnd, emailReminders: me.emailReminders },
        devices,
        notifications: inbox.map((n) => ({ kind: n.kind, title: n.title, body: n.body, at: n.createdAt, readAt: n.readAt })),
        households: households.map((h) => ({
          name: h.name, yourRole: h.members[0]?.role, yourReminderDays: h.members[0]?.remindDays,
          items: h.items.map((i) => ({
            name: i.name, brand: i.brand, gtin: i.gtin, qty: num(i.qty), uom: i.uom, storage: i.storage, status: i.status,
            expiryDate: ymd(i.expiryDate), expirySource: i.expirySource, purchasedAt: i.purchasedAt, pricePaise: i.pricePaise,
            boughtAt: i.tenantId ? (shops.get(i.tenantId) ?? null) : null,
            history: i.events.map((e) => ({ kind: e.kind, qty: num(e.qty), at: e.at })),
            expiryChanges: i.changes.map((c) => ({ from: ymd(c.oldDate), to: ymd(c.newDate), source: c.source, reason: c.reason, at: c.at })),
          })),
        })),
        consents: consents.map((c) => ({ shop: shops.get(c.tenantId) ?? c.tenantId, purpose: c.purpose, channel: c.channel, grantedAt: c.grantedAt, revokedAt: c.revokedAt })),
        consentLog: consentLog.map((e) => ({ shop: shops.get(e.tenantId) ?? e.tenantId, action: e.action, channel: e.channel, at: e.at })),
        purchases,
      };
    });
  }

  async eraseCode(customerId: string) {
    const c = await this.db.tx((tx) => tx.customer.findUniqueOrThrow({ where: { id: customerId }, select: { mobile: true } }));
    const r = await this.otp.issue("ACCOUNT_DELETE", c.mobile);
    return { sent: true, ...r };
  }

  /** DPDP erasure: needs a fresh code to the customer's phone. See erase_me() for what happens to shared households. */
  async erase(customerId: string, code: string) {
    const c = await this.db.tx((tx) => tx.customer.findUniqueOrThrow({ where: { id: customerId }, select: { mobile: true } }));
    await this.otp.verify("ACCOUNT_DELETE", c.mobile, code);
    await this.db.tx(async (tx) => {
      try { await tx.$executeRaw`SELECT erase_me()`; } catch (e) { throw fromRaise(e); }
    });
  }
}

/** Customer app profile (/api/v1/me), data export and erasure. Households, items and consent live alongside. */
@ApiTags("customer")
@ApiBearerAuth()
@Audience("customer")
@Controller("me")
export class CustomerController {
  constructor(private readonly db: DbService, private readonly svc: CustomerService) {}

  @Get() @ApiOperation({ summary: "Signed-in customer's profile" })
  get(@CurrentPrincipal() p: CustomerPrincipal) {
    return this.db.tx((tx) => tx.customer.findUniqueOrThrow({
      where: { id: p.customerId }, select: { id: true, mobile: true, name: true, locale: true, defaultHouseholdId: true, createdAt: true },
    }));
  }

  @Patch() @ApiOperation({ summary: "Update name or language" })
  update(@CurrentPrincipal() p: CustomerPrincipal, @Body() dto: CustomerUpdateDto) {
    return this.db.tx((tx) => tx.customer.update({
      where: { id: p.customerId }, data: { name: dto.name, locale: dto.locale },
      select: { id: true, mobile: true, name: true, locale: true, defaultHouseholdId: true, createdAt: true },
    }));
  }

  @Get("export") @ApiOperation({ summary: "Download everything we hold about you (DPDP Act)" })
  async export(@CurrentPrincipal() p: CustomerPrincipal, @Res({ passthrough: true }) res: Response) {
    res.setHeader("Content-Disposition", `attachment; filename="smartexpiry-my-data-${new Date().toISOString().slice(0, 10)}.json"`);
    return this.svc.export(p.customerId);
  }

  @Post("erase/code") @HttpCode(200) @ApiOperation({ summary: "Text a code to confirm deleting your account" })
  eraseCode(@CurrentPrincipal() p: CustomerPrincipal) { return this.svc.eraseCode(p.customerId); }

  @Post("erase") @HttpCode(204) @ApiOperation({ summary: "Delete your account and data (DPDP). Shared households keep their items." })
  async erase(@CurrentPrincipal() p: CustomerPrincipal, @Body() dto: EraseDto) { await this.svc.erase(p.customerId, dto.code); }
}
