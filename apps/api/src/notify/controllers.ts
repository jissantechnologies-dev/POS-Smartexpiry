import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsOptional, IsString, Length, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested,
} from "class-validator";
import {
  NOTIFICATION_CHANNELS, NOTIFICATION_STATUSES, SNOOZE_OPTIONS, describeOffsets, ruleSetProblems, snoozeUntil, type SnoozeOption,
} from "@smartexpiry/shared";
import { Audience, CurrentPrincipal, RequirePermissions } from "../auth/decorators.js";
import type { CustomerPrincipal, StaffPrincipal } from "../common/context.js";
import { AuditService, RedisService } from "../common/infra.js";
import { AppError, Problems } from "../common/problem.js";
import { CONFIG, type AppConfig } from "../config.js";
import { DbService } from "../db/db.service.js";
import { fieldError } from "../catalogue/common.js";
import { maskMobile } from "../customer/common.js";
import { ChannelInfo, MailSender } from "./channels.js";
import { NotificationService } from "./notifications.js";
import { ReminderPlanner, asWorker } from "./planner.js";

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export class PreferencesDto {
  @ApiPropertyOptional({ example: "08:30", description: "When reminders go out, India time" }) @IsOptional() @Matches(HHMM, { message: "Use a time like 08:30." }) remindAt?: string;
  @ApiPropertyOptional({ example: "22:00", nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @Matches(HHMM, { message: "Use a time like 22:00." }) quietStart?: string | null;
  @ApiPropertyOptional({ example: "07:00", nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @Matches(HHMM, { message: "Use a time like 07:00." }) quietEnd?: string | null;
  @ApiPropertyOptional({ description: "Also email reminders (needs a verified email)" }) @IsOptional() @IsBoolean() emailReminders?: boolean;
}
export class EmailDto {
  @ApiProperty({ example: "priya@example.com" }) @IsEmail({}, { message: "Enter a valid email address." }) @MaxLength(160) email: string;
}
export class EmailCodeDto {
  @ApiProperty({ example: "123456" }) @IsString() @Length(6, 6) code: string;
}
export class DeviceDto {
  @ApiProperty({ example: "ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]" }) @IsString() @Length(10, 300) token: string;
  @ApiProperty({ enum: ["EXPO", "FCM"] }) @IsIn(["EXPO", "FCM"]) provider: "EXPO" | "FCM";
  @ApiProperty({ enum: ["ios", "android", "web"] }) @IsIn(["ios", "android", "web"]) platform: "ios" | "android" | "web";
}
export class DeviceRemoveDto {
  @ApiProperty() @IsString() @Length(10, 300) token: string;
}
export class InboxQuery {
  @ApiPropertyOptional({ description: "Older than this (ISO time), for paging" }) @IsOptional() @IsString() before?: string;
  @ApiPropertyOptional({ default: 30 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}
export class SnoozeDto {
  @ApiProperty({ enum: SNOOZE_OPTIONS.map((o) => o[0]) }) @IsIn(SNOOZE_OPTIONS.map((o) => o[0])) option: SnoozeOption;
}
export class RuleDto {
  @ApiProperty({ example: "8–30 days" }) @IsString() @Length(1, 60) label: string;
  @ApiProperty({ example: 192 }) @Type(() => Number) @IsInt() @Min(0) minShelfHrs: number;
  @ApiPropertyOptional({ example: 744, nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @Type(() => Number) @IsInt() @Min(1) maxShelfHrs: number | null;
  @ApiProperty({ example: [72, 24] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(4) @IsInt({ each: true }) @Min(0, { each: true }) offsetsHrs: number[];
}
export class RulesDto {
  @ApiProperty({ type: [RuleDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(12) @ValidateNested({ each: true }) @Type(() => RuleDto) rules: RuleDto[];
}
export class LogQuery {
  @ApiPropertyOptional({ enum: NOTIFICATION_CHANNELS }) @IsOptional() @IsIn(NOTIFICATION_CHANNELS) channel?: (typeof NOTIFICATION_CHANNELS)[number];
  @ApiPropertyOptional({ enum: NOTIFICATION_STATUSES }) @IsOptional() @IsIn(NOTIFICATION_STATUSES) status?: (typeof NOTIFICATION_STATUSES)[number];
  @ApiPropertyOptional({ default: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) limit?: number;
}

const prefsSelect = { remindAt: true, quietStart: true, quietEnd: true, email: true, emailVerifiedAt: true, emailReminders: true } as const;

@Injectable()
export class CustomerNotifyService {
  constructor(
    private readonly db: DbService,
    private readonly redis: RedisService,
    private readonly mail: MailSender,
    private readonly planner: ReminderPlanner,
    private readonly notifications: NotificationService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  async preferences(customerId: string) {
    return this.db.tx(async (tx) => {
      const c = await tx.customer.findUniqueOrThrow({ where: { id: customerId }, select: prefsSelect });
      const devices = await tx.deviceToken.count({ where: { customerId, disabledAt: null } });
      return this.view(c, devices);
    });
  }

  private view(c: { remindAt: string; quietStart: string | null; quietEnd: string | null; email: string | null; emailVerifiedAt: Date | null; emailReminders: boolean }, devices: number) {
    return { remindAt: c.remindAt, quietStart: c.quietStart, quietEnd: c.quietEnd, email: c.email, emailVerified: !!c.emailVerifiedAt, emailReminders: c.emailReminders, devices };
  }

  /** FR-REM-01: reminder time, quiet hours and channels. Pending reminders move in the same transaction. */
  async update(customerId: string, dto: PreferencesDto) {
    const quietGiven = dto.quietStart !== undefined || dto.quietEnd !== undefined;
    if (quietGiven && (dto.quietStart === null) !== (dto.quietEnd === null)) throw fieldError("quietEnd", "Give both ends of the quiet hours, or clear both.");
    if (dto.quietStart && dto.quietStart === dto.quietEnd) throw fieldError("quietEnd", "Quiet hours must end at a different time.");
    return this.db.tx(async (tx) => {
      const c = await tx.customer.findUniqueOrThrow({ where: { id: customerId }, select: prefsSelect });
      if (dto.emailReminders && !c.emailVerifiedAt) throw fieldError("emailReminders", "Add and verify an email address first.");
      const updated = await tx.customer.update({
        where: { id: customerId },
        data: {
          remindAt: dto.remindAt, emailReminders: dto.emailReminders,
          ...(quietGiven ? { quietStart: dto.quietStart ?? null, quietEnd: dto.quietEnd ?? null } : {}),
        },
        select: prefsSelect,
      });
      await this.planner.planOwn(tx);
      const devices = await tx.deviceToken.count({ where: { customerId, disabledAt: null } });
      return this.view(updated, devices);
    });
  }

  private digest(customerId: string, email: string, code: string) {
    return createHmac("sha256", this.config.jwtSecret).update(`email|${customerId}|${email}|${code}`).digest();
  }

  /** Sends a code to the address; it's saved only once the code comes back. */
  async startEmail(customerId: string, email: string) {
    const address = email.trim().toLowerCase();
    await this.redis.hit(`email:sends:${customerId}`, 5, 3600, "Too many codes sent. Try again in an hour.");
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    await this.redis.client.set(`email:verify:${customerId}`, JSON.stringify({ email: address, h: this.digest(customerId, address, code).toString("base64"), a: 0 }), "EX", 900);
    await this.mail.send({
      to: address, subject: `${code} is your SmartExpiry email code`,
      text: `Enter ${code} in the SmartExpiry app to confirm this email address for expiry reminders. The code lasts 15 minutes.\n\nIf you didn't ask for this, ignore this email.`,
    });
    return { sent: true, ...(this.config.otpDevEcho ? { devCode: code } : {}) };
  }

  async verifyEmail(customerId: string, code: string) {
    const key = `email:verify:${customerId}`;
    const raw = await this.redis.client.get(key);
    if (!raw) throw new AppError(400, "OTP_EXPIRED", "This code has expired. Ask for a new one.");
    const s = JSON.parse(raw) as { email: string; h: string; a: number };
    const ok = timingSafeEqual(Buffer.from(s.h, "base64"), this.digest(customerId, s.email, code));
    if (!ok) {
      if (s.a + 1 >= 5) await this.redis.client.del(key);
      else await this.redis.client.set(key, JSON.stringify({ ...s, a: s.a + 1 }), "KEEPTTL");
      throw new AppError(400, "OTP_INVALID", "That code isn't right.");
    }
    await this.redis.client.del(key);
    return this.db.tx(async (tx) => {
      const c = await tx.customer.update({ where: { id: customerId }, data: { email: s.email, emailVerifiedAt: new Date() }, select: prefsSelect });
      return this.view(c, await tx.deviceToken.count({ where: { customerId, disabledAt: null } }));
    });
  }

  async removeEmail(customerId: string) {
    return this.db.tx(async (tx) => {
      const c = await tx.customer.update({ where: { id: customerId }, data: { email: null, emailVerifiedAt: null, emailReminders: false }, select: prefsSelect });
      return this.view(c, await tx.deviceToken.count({ where: { customerId, disabledAt: null } }));
    });
  }

  /** A phone that signed in. A token that belonged to another account (shared phone) moves to this one. */
  async registerDevice(customerId: string, dto: DeviceDto) {
    await this.db.as({ customerId, worker: true }, (tx) => tx.deviceToken.upsert({
      where: { token: dto.token },
      create: { customerId, token: dto.token, provider: dto.provider, platform: dto.platform },
      update: { customerId, provider: dto.provider, platform: dto.platform, lastSeenAt: new Date(), disabledAt: null },
    }));
    return { registered: true };
  }

  async removeDevice(customerId: string, token: string) {
    await this.db.tx((tx) => tx.deviceToken.deleteMany({ where: { customerId, token } }));
  }

  /** The inbox: the in-app copy of every message. */
  async inbox(customerId: string, q: InboxQuery) {
    return this.db.tx(async (tx) => {
      const before = q.before ? new Date(q.before) : null;
      const rows = await tx.notification.findMany({
        where: { customerId, channel: "IN_APP", ...(before && !Number.isNaN(before.getTime()) ? { createdAt: { lt: before } } : {}) },
        orderBy: { createdAt: "desc" }, take: q.limit ?? 30,
      });
      const unread = await tx.notification.count({ where: { customerId, channel: "IN_APP", readAt: null } });
      return {
        unread,
        items: rows.map((n) => ({ id: n.id, groupId: n.groupId, kind: n.kind, title: n.title, body: n.body, data: n.data, itemId: n.itemId, createdAt: n.createdAt, readAt: n.readAt })),
      };
    });
  }

  /** Tapped (FR-REM-06 "opened"): every channel of that message, by any of its ids. */
  async opened(customerId: string, id: string) {
    return this.db.tx(async (tx) => {
      const n = await tx.notification.findFirst({ where: { id, customerId }, select: { groupId: true } });
      if (!n) throw Problems.notFound("Notification");
      const now = new Date();
      await tx.notification.updateMany({ where: { groupId: n.groupId, customerId, channel: "IN_APP", readAt: null }, data: { readAt: now } });
      await tx.notification.updateMany({ where: { groupId: n.groupId, customerId, openedAt: null }, data: { openedAt: now } });
      await tx.notification.updateMany({ where: { groupId: n.groupId, customerId, status: { in: ["SENT", "DELIVERED"] } }, data: { status: "OPENED" } });
      return { opened: true };
    });
  }

  async readAll(customerId: string) {
    const r = await this.db.tx((tx) => tx.notification.updateMany({ where: { customerId, channel: "IN_APP", readAt: null }, data: { readAt: new Date() } }));
    return { read: r.count };
  }

  /** UC-07: "remind me later". Pending reminders before then are dropped; this one comes back at the chosen time. */
  async snooze(customerId: string, itemId: string, option: SnoozeOption) {
    return this.db.tx(async (tx) => {
      const item = await tx.householdItem.findUnique({ where: { id: itemId }, select: { id: true, householdId: true, status: true, expiryDate: true } });
      if (!item) throw Problems.notFound("Item");
      if (item.status !== "ACTIVE") throw new AppError(409, "ITEM_NOT_ACTIVE", "This item is no longer on the shelf.");
      if (!item.expiryDate) throw new AppError(409, "EXPIRY_NEEDED", "Add the expiry date first; then reminders can be snoozed.");
      const c = await tx.customer.findUniqueOrThrow({ where: { id: customerId }, select: { remindAt: true, quietStart: true, quietEnd: true } });
      const until = snoozeUntil(option, c);
      await asWorker(tx, async () => {
        await tx.reminder.updateMany({ where: { itemId, customerId, status: "PENDING", dueAt: { lte: until } }, data: { status: "CANCELLED", statusReason: "snoozed" } });
        await tx.reminder.create({
          data: {
            itemId, householdId: item.householdId, customerId, kind: "SNOOZE", dedupeKey: `${itemId}:${customerId}:snooze:${until.toISOString()}`,
            expiryDate: item.expiryDate!, dueAt: until,
          },
        });
      });
      return { until };
    });
  }

  /** What's coming: the caller's pending reminders. */
  async upcoming(customerId: string) {
    return this.db.tx(async (tx) => {
      const rows = await tx.reminder.findMany({
        where: { customerId, status: "PENDING" }, orderBy: { dueAt: "asc" }, take: 100,
        include: { item: { select: { id: true, name: true, expiryDate: true } } },
      });
      return rows.map((r) => ({ id: r.id, itemId: r.itemId, name: r.item.name, expiryDate: r.item.expiryDate?.toISOString().slice(0, 10) ?? null, dueAt: r.dueAt, kind: r.kind, daysBefore: r.daysBefore }));
    });
  }

  test(customerId: string) {
    return this.notifications.test(customerId).then(() => ({ sent: true }));
  }
}

@ApiTags("customer")
@ApiBearerAuth()
@Audience("customer")
@Controller("me")
export class CustomerNotifyController {
  constructor(private readonly svc: CustomerNotifyService) {}

  @Get("preferences") @ApiOperation({ summary: "Reminder time, quiet hours, email and devices (FR-REM-01)" })
  preferences(@CurrentPrincipal() p: CustomerPrincipal) { return this.svc.preferences(p.customerId); }

  @Patch("preferences") @ApiOperation({ summary: "Change reminder time, quiet hours or email reminders; pending reminders move" })
  update(@CurrentPrincipal() p: CustomerPrincipal, @Body() dto: PreferencesDto) { return this.svc.update(p.customerId, dto); }

  @Post("email") @HttpCode(200) @ApiOperation({ summary: "Email a code to confirm an address for reminders" })
  email(@CurrentPrincipal() p: CustomerPrincipal, @Body() dto: EmailDto) { return this.svc.startEmail(p.customerId, dto.email); }

  @Post("email/verify") @HttpCode(200) @ApiOperation({ summary: "Confirm the address with the emailed code" })
  verifyEmail(@CurrentPrincipal() p: CustomerPrincipal, @Body() dto: EmailCodeDto) { return this.svc.verifyEmail(p.customerId, dto.code); }

  @Post("email/remove") @HttpCode(200) @ApiOperation({ summary: "Remove the email address (and email reminders)" })
  removeEmail(@CurrentPrincipal() p: CustomerPrincipal) { return this.svc.removeEmail(p.customerId); }

  @Post("devices") @HttpCode(200) @ApiOperation({ summary: "Register this phone for push notifications" })
  device(@CurrentPrincipal() p: CustomerPrincipal, @Body() dto: DeviceDto) { return this.svc.registerDevice(p.customerId, dto); }

  @Post("devices/remove") @HttpCode(204) @ApiOperation({ summary: "Stop push to this phone (sign-out)" })
  async removeDevice(@CurrentPrincipal() p: CustomerPrincipal, @Body() dto: DeviceRemoveDto) { await this.svc.removeDevice(p.customerId, dto.token); }

  @Get("notifications") @ApiOperation({ summary: "Inbox: every reminder and message, newest first, with the unread count" })
  inbox(@CurrentPrincipal() p: CustomerPrincipal, @Query() q: InboxQuery) { return this.svc.inbox(p.customerId, q); }

  @Post("notifications/read-all") @HttpCode(200) @ApiOperation({ summary: "Mark the inbox read" })
  readAll(@CurrentPrincipal() p: CustomerPrincipal) { return this.svc.readAll(p.customerId); }

  @Post("notifications/test") @HttpCode(200) @ApiOperation({ summary: "Send a test notification to your phones" })
  test(@CurrentPrincipal() p: CustomerPrincipal) { return this.svc.test(p.customerId); }

  @Post("notifications/:id/opened") @HttpCode(200) @ApiOperation({ summary: "The customer opened this message (push tap or inbox)" })
  opened(@CurrentPrincipal() p: CustomerPrincipal, @Param("id", ParseUUIDPipe) id: string) { return this.svc.opened(p.customerId, id); }

  @Post("items/:id/snooze") @HttpCode(200) @ApiOperation({ summary: "Remind me later (UC-07): this evening, tomorrow morning or in 2 days" })
  snooze(@CurrentPrincipal() p: CustomerPrincipal, @Param("id", ParseUUIDPipe) id: string, @Body() dto: SnoozeDto) { return this.svc.snooze(p.customerId, id, dto.option); }

  @Get("reminders") @ApiOperation({ summary: "Your upcoming reminders" })
  upcoming(@CurrentPrincipal() p: CustomerPrincipal) { return this.svc.upcoming(p.customerId); }
}

/* ------------------------------------------------------------------ Super Admin */

@Injectable()
export class NotifyAdminService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly planner: ReminderPlanner, private readonly channels: ChannelInfo) {}

  async rules() {
    return this.db.tx(async (tx) => {
      const rows = await tx.reminderRule.findMany({ orderBy: [{ version: "desc" }, { minShelfHrs: "asc" }] });
      const current = rows[0]?.version ?? 0;
      const versions = [...new Set(rows.map((r) => r.version))];
      const authors = new Map((await tx.user.findMany({ where: { id: { in: rows.map((r) => r.createdBy).filter((x): x is string => !!x) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
      return {
        current,
        versions: versions.map((v) => {
          const rs = rows.filter((r) => r.version === v);
          return {
            version: v, publishedAt: rs[0]!.createdAt, publishedBy: rs[0]!.createdBy ? (authors.get(rs[0]!.createdBy) ?? null) : null,
            rules: rs.map((r) => ({ label: r.label, minShelfHrs: r.minShelfHrs, maxShelfHrs: r.maxShelfHrs, offsetsHrs: r.offsetsHrs, schedule: describeOffsets(r.offsetsHrs) })),
          };
        }),
      };
    });
  }

  async publish(p: StaffPrincipal, dto: RulesDto) {
    const problems = ruleSetProblems(dto.rules.map((r) => ({ ...r, maxShelfHrs: r.maxShelfHrs ?? null })));
    if (problems.length) throw new AppError(400, "VALIDATION_FAILED", problems[0]!, { errors: problems.map((m) => ({ field: "rules", message: m })) });
    const version = await this.db.tx(async (tx) => {
      const [r] = await tx.$queryRaw<{ v: number }[]>`SELECT reminder_rules_publish(${JSON.stringify(dto.rules)}::jsonb, ${p.userId}::uuid) AS v`;
      await this.audit.write(tx, { tenantId: null, action: "reminder_rules.publish", entity: "reminder_rules", entityId: String(r!.v), after: { rules: dto.rules } });
      return r!.v;
    });
    this.planner.forgetRules();
    return { version };
  }

  /** FR-REM-06: the notification log with delivery health. */
  async log(q: LogQuery) {
    return this.db.tx(async (tx) => {
      const day = new Date(Date.now() - 86_400_000), week = new Date(Date.now() - 7 * 86_400_000);
      const rows = await tx.notification.findMany({
        where: { ...(q.channel ? { channel: q.channel } : {}), ...(q.status ? { status: q.status } : {}) },
        orderBy: { createdAt: "desc" }, take: q.limit ?? 100,
        include: { customer: { select: { mobile: true } } },
      });
      const stats = await tx.notification.groupBy({ by: ["channel", "status"], where: { createdAt: { gte: week } }, _count: { _all: true } });
      const lastDay = await tx.notification.groupBy({ by: ["channel", "status"], where: { createdAt: { gte: day } }, _count: { _all: true } });
      const pending = await tx.reminder.count({ where: { status: "PENDING" } });
      const dueSoon = await tx.reminder.count({ where: { status: "PENDING", dueAt: { lte: new Date(Date.now() + 86_400_000) } } });
      const overdue = await tx.reminder.count({ where: { status: "PENDING", dueAt: { lt: new Date(Date.now() - 10 * 60_000) } } });
      const flat = (g: typeof stats) => g.map((s) => ({ channel: s.channel, status: s.status, count: s._count._all }));
      return {
        providers: this.channels.describe(),
        reminders: { pending, dueIn24h: dueSoon, overdue },
        last24h: flat(lastDay), last7d: flat(stats),
        items: rows.map((n) => ({
          id: n.id, groupId: n.groupId, kind: n.kind, channel: n.channel, status: n.status, provider: n.provider, providerMsgId: n.providerMsgId,
          title: n.title, error: n.error, attempts: n.attempts, customer: maskMobile(n.customer.mobile),
          createdAt: n.createdAt, sentAt: n.sentAt, deliveredAt: n.deliveredAt, openedAt: n.openedAt,
        })),
      };
    });
  }
}

@ApiTags("platform")
@ApiBearerAuth()
@Controller("admin")
export class NotifyAdminController {
  constructor(private readonly svc: NotifyAdminService) {}

  @Get("reminder-rules") @RequirePermissions("platform.notifications.manage") @ApiOperation({ summary: "Reminder rules, every published version (FR-REM-01)" })
  rules() { return this.svc.rules(); }

  @Post("reminder-rules") @RequirePermissions("platform.notifications.manage") @ApiOperation({ summary: "Publish a new version; every dated item on a shelf is re-planned" })
  publish(@CurrentPrincipal() p: StaffPrincipal, @Body() dto: RulesDto) { return this.svc.publish(p, dto); }

  @Get("notifications") @RequirePermissions("platform.notifications.manage") @ApiOperation({ summary: "Notification log and delivery health (FR-REM-06)" })
  log(@Query() q: LogQuery) { return this.svc.log(q); }
}
