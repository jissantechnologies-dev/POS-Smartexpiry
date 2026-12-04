import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { Prisma } from "@smartexpiry/db";
import { INVITE_TTL_DAYS, MAX_HOUSEHOLD_MEMBERS, normalizeIndianMobile } from "@smartexpiry/shared";
import { Transform } from "class-transformer";
import { ArrayMaxSize, IsArray, IsBoolean, IsInt, IsOptional, IsString, Length, Max, Min } from "class-validator";
import { Audience } from "../auth/decorators.js";
import { SmsSender } from "../notify/channels.js";
import { NotificationService } from "../notify/notifications.js";
import { ReminderPlanner } from "../notify/planner.js";
import { countBy, fieldError } from "../catalogue/common.js";
import { AppError, Problems } from "../common/problem.js";
import { DbService } from "../db/db.service.js";
import { currentCustomer, fromRaise, maskMobile } from "./common.js";

const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);
const MAX_HOUSEHOLDS = 5;

export class HouseholdNameDto {
  @ApiProperty({ example: "Menon home" }) @Transform(trim) @IsString() @Length(1, 60) name: string;
}
export class MemberSettingsDto {
  @ApiPropertyOptional({ example: [3, 1], description: "Remind me this many days before expiry (0 = on the day)" })
  @IsOptional() @IsArray() @ArrayMaxSize(4) @IsInt({ each: true }) @Min(0, { each: true }) @Max(30, { each: true }) remindDays?: number[];
  @ApiPropertyOptional() @IsOptional() @IsBoolean() notifyPush?: boolean;
  @ApiPropertyOptional({ description: "One morning summary instead of a message per item" }) @IsOptional() @IsBoolean() dailyDigest?: boolean;
}
export class InviteDto {
  @ApiProperty({ example: "98450 12346" }) @IsString() @Length(10, 16) mobile: string;
  @ApiPropertyOptional({ example: "Arjun" }) @IsOptional() @Transform(trim) @IsString() @Length(1, 80) name?: string;
}

/** Households and family sharing (FR-APP-06, UC-10). Row-level security limits every query to the caller's households. */
@Injectable()
export class HouseholdsService {
  constructor(private readonly db: DbService, private readonly sms: SmsSender, private readonly planner: ReminderPlanner, private readonly notifications: NotificationService) {}

  async list() {
    const me = currentCustomer().customerId;
    return this.db.tx(async (tx) => {
      const c = await tx.customer.findUniqueOrThrow({ where: { id: me }, select: { defaultHouseholdId: true } });
      const hs = await tx.household.findMany({
        where: { members: { some: { customerId: me } } },
        include: {
          members: { include: { customer: { select: { id: true, name: true, mobile: true } } }, orderBy: { joinedAt: "asc" } },
          invites: { where: { status: "PENDING", expiresAt: { gt: new Date() } }, orderBy: { createdAt: "desc" } },
        },
        orderBy: { createdAt: "asc" },
      });
      const activeGrouped = await tx.householdItem.groupBy({ by: ["householdId"], where: { householdId: { in: hs.map((h) => h.id) }, status: "ACTIVE" }, _count: { _all: true } });
      const active = countBy(activeGrouped, "householdId");
      return hs.map((h) => ({
        id: h.id, name: h.name, isDefault: h.id === c.defaultHouseholdId, isOwner: h.ownerId === me, activeItems: active.get(h.id) ?? 0,
        members: h.members.map((m) => ({
          customerId: m.customerId, name: m.customer.name, role: m.role, joinedAt: m.joinedAt, isMe: m.customerId === me,
          mobile: m.customerId === me ? m.customer.mobile : maskMobile(m.customer.mobile),
          ...(m.customerId === me ? { remindDays: m.remindDays, notifyPush: m.notifyPush, dailyDigest: m.dailyDigest } : {}),
        })),
        invites: h.invites.map((i) => ({ id: i.id, mobile: maskMobile(i.mobile), name: i.name, createdAt: i.createdAt, expiresAt: i.expiresAt })),
      }));
    });
  }

  /** Another household, e.g. parents' home. Becomes the one the app opens on. */
  async create(dto: HouseholdNameDto) {
    const me = currentCustomer().customerId;
    return this.db.tx(async (tx) => {
      const n = await tx.householdMember.count({ where: { customerId: me } });
      if (n >= MAX_HOUSEHOLDS) throw new AppError(409, "HOUSEHOLD_LIMIT", `You can be in up to ${MAX_HOUSEHOLDS} households.`);
      const h = await tx.household.create({ data: { name: dto.name, ownerId: me } });
      await tx.householdMember.create({ data: { householdId: h.id, customerId: me, role: "OWNER" } });
      await tx.customer.update({ where: { id: me }, data: { defaultHouseholdId: h.id } });
      return { id: h.id, name: h.name };
    });
  }

  async rename(id: string, dto: HouseholdNameDto) {
    const me = currentCustomer().customerId;
    return this.db.tx(async (tx) => {
      const r = await tx.household.updateMany({ where: { id, ownerId: me }, data: { name: dto.name } });
      if (!r.count) throw Problems.forbidden("Only the household's owner can rename it.");
      return { id, name: dto.name };
    });
  }

  async setDefault(id: string) {
    const me = currentCustomer().customerId;
    return this.db.tx(async (tx) => {
      await this.member(tx, id, me);
      await tx.customer.update({ where: { id: me }, data: { defaultHouseholdId: id } });
      return { id };
    });
  }

  async settings(id: string, dto: MemberSettingsDto) {
    const me = currentCustomer().customerId;
    return this.db.tx(async (tx) => {
      await this.member(tx, id, me);
      const days = dto.remindDays ? [...new Set(dto.remindDays)].sort((a, b) => b - a) : undefined;
      const m = await tx.householdMember.update({
        where: { householdId_customerId: { householdId: id, customerId: me } },
        data: { remindDays: days, notifyPush: dto.notifyPush, dailyDigest: dto.dailyDigest },
      });
      await this.planner.planOwn(tx);
      return { remindDays: m.remindDays, notifyPush: m.notifyPush, dailyDigest: m.dailyDigest };
    });
  }

  async leave(id: string) {
    return this.db.tx(async (tx) => {
      try {
        const [r] = await tx.$queryRaw<{ next: string }[]>`SELECT household_leave(${id}::uuid) AS next`;
        return { defaultHouseholdId: r!.next };
      } catch (e) { throw fromRaise(e); }
    });
  }

  async removeMember(id: string, customerId: string) {
    return this.db.tx(async (tx) => {
      const r = await tx.householdMember.deleteMany({ where: { householdId: id, customerId } });
      if (!r.count) throw Problems.forbidden("Only the household's owner can remove members, and not themselves (leave instead).");
      // If this was their open household, they land on another one next time they sign in (app_ensure_household).
    });
  }

  async invite(id: string, dto: InviteDto) {
    const me = currentCustomer().customerId;
    const mobile = normalizeIndianMobile(dto.mobile);
    if (!mobile) throw fieldError("mobile", "Enter a valid 10-digit Indian mobile number.");
    const out = await this.db.tx(async (tx) => {
      const h = await tx.household.findFirst({
        where: { id, members: { some: { customerId: me } } },
        include: { members: { include: { customer: { select: { mobile: true, name: true } } } }, invites: { where: { status: "PENDING", expiresAt: { gt: new Date() } } } },
      });
      if (!h) throw Problems.notFound("Household");
      const self = h.members.find((m) => m.customerId === me)!;
      if (self.customer.mobile === mobile) throw fieldError("mobile", "That's your own number.");
      if (h.members.some((m) => m.customer.mobile === mobile)) throw fieldError("mobile", "They're already in this household.");
      if (h.members.length + h.invites.length >= MAX_HOUSEHOLD_MEMBERS) {
        throw new AppError(409, "HOUSEHOLD_FULL", `A household can have ${MAX_HOUSEHOLD_MEMBERS} members, counting pending invites.`);
      }
      try {
        const inv = await tx.householdInvite.create({
          data: {
            householdId: id, mobile, name: dto.name ?? null, householdName: h.name, inviterName: self.customer.name, invitedBy: me,
            expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000),
          },
        });
        return { inv, household: h.name, inviter: self.customer.name };
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
          throw new AppError(409, "INVITE_PENDING", "There's already a pending invite for this number.");
        }
        throw e;
      }
    });
    const inviter = out.inviter ?? "Someone";
    await this.sms.send(mobile, {
      key: "household_invite", vars: { inviter, household: out.household, days: String(INVITE_TTL_DAYS) },
      text: `${inviter} invited you to share "${out.household}" on SmartExpiry. Sign in to the app with this number to accept. The invite lasts ${INVITE_TTL_DAYS} days.`,
    });
    // Someone already on the app sees it in their inbox too.
    await this.notifications.inviteSent(mobile, inviter, out.household).catch(() => undefined);
    return { id: out.inv.id, mobile: maskMobile(mobile), name: out.inv.name, expiresAt: out.inv.expiresAt };
  }

  async cancelInvite(id: string, inviteId: string) {
    return this.db.tx(async (tx) => {
      const r = await tx.householdInvite.updateMany({ where: { id: inviteId, householdId: id, status: "PENDING" }, data: { status: "CANCELLED", respondedAt: new Date() } });
      if (!r.count) throw Problems.notFound("Invite");
    });
  }

  /** Invites to the caller's own number (the household name and inviter are snapshots: they can't see the household yet). */
  async myInvites() {
    const me = currentCustomer().customerId;
    return this.db.tx(async (tx) => {
      const c = await tx.customer.findUniqueOrThrow({ where: { id: me }, select: { mobile: true } });
      const rows = await tx.householdInvite.findMany({ where: { mobile: c.mobile, status: "PENDING", expiresAt: { gt: new Date() } }, orderBy: { createdAt: "desc" } });
      return rows.map((i) => ({ id: i.id, householdName: i.householdName, inviterName: i.inviterName, createdAt: i.createdAt, expiresAt: i.expiresAt }));
    });
  }

  async accept(inviteId: string) {
    return this.db.tx(async (tx) => {
      try {
        const [r] = await tx.$queryRaw<{ id: string }[]>`SELECT household_accept_invite(${inviteId}::uuid) AS id`;
        // The new member gets reminders for everything already on the shelf.
        await this.planner.planOwn(tx);
        return { householdId: r!.id };
      } catch (e) { throw fromRaise(e); }
    });
  }

  async decline(inviteId: string) {
    const me = currentCustomer().customerId;
    return this.db.tx(async (tx) => {
      const c = await tx.customer.findUniqueOrThrow({ where: { id: me }, select: { mobile: true } });
      const r = await tx.householdInvite.updateMany({ where: { id: inviteId, mobile: c.mobile, status: "PENDING" }, data: { status: "DECLINED", respondedAt: new Date() } });
      if (!r.count) throw Problems.notFound("Invite");
    });
  }

  private async member(tx: Prisma.TransactionClient, householdId: string, customerId: string) {
    const m = await tx.householdMember.findUnique({ where: { householdId_customerId: { householdId, customerId } } });
    if (!m) throw Problems.notFound("Household");
    return m;
  }
}

@ApiTags("customer")
@ApiBearerAuth()
@Audience("customer")
@Controller("me")
export class HouseholdsController {
  constructor(private readonly svc: HouseholdsService) {}

  @Get("households") @ApiOperation({ summary: "Your households, their members and pending invites" })
  list() { return this.svc.list(); }

  @Post("households") @ApiOperation({ summary: "Start another household (it becomes the one the app opens)" })
  create(@Body() dto: HouseholdNameDto) { return this.svc.create(dto); }

  @Patch("households/:id") @ApiOperation({ summary: "Rename (owner)" })
  rename(@Param("id", ParseUUIDPipe) id: string, @Body() dto: HouseholdNameDto) { return this.svc.rename(id, dto); }

  @Post("households/:id/default") @HttpCode(200) @ApiOperation({ summary: "Open this household; linked purchases go here" })
  setDefault(@Param("id", ParseUUIDPipe) id: string) { return this.svc.setDefault(id); }

  @Patch("households/:id/me") @ApiOperation({ summary: "Your own reminder settings in this household" })
  settings(@Param("id", ParseUUIDPipe) id: string, @Body() dto: MemberSettingsDto) { return this.svc.settings(id, dto); }

  @Post("households/:id/leave") @HttpCode(200) @ApiOperation({ summary: "Leave (an owner hands over to the longest-standing member)" })
  leave(@Param("id", ParseUUIDPipe) id: string) { return this.svc.leave(id); }

  @Delete("households/:id/members/:customerId") @HttpCode(204) @ApiOperation({ summary: "Remove a member (owner)" })
  async remove(@Param("id", ParseUUIDPipe) id: string, @Param("customerId", ParseUUIDPipe) customerId: string) { await this.svc.removeMember(id, customerId); }

  @Post("households/:id/invites") @ApiOperation({ summary: "Invite family by mobile (UC-10); they accept in the app" })
  invite(@Param("id", ParseUUIDPipe) id: string, @Body() dto: InviteDto) { return this.svc.invite(id, dto); }

  @Delete("households/:id/invites/:inviteId") @HttpCode(204) @ApiOperation({ summary: "Cancel a pending invite" })
  async cancel(@Param("id", ParseUUIDPipe) id: string, @Param("inviteId", ParseUUIDPipe) inviteId: string) { await this.svc.cancelInvite(id, inviteId); }

  @Get("invites") @ApiOperation({ summary: "Invites sent to your number" })
  myInvites() { return this.svc.myInvites(); }

  @Post("invites/:id/accept") @HttpCode(200) @ApiOperation({ summary: "Join the household" })
  accept(@Param("id", ParseUUIDPipe) id: string) { return this.svc.accept(id); }

  @Post("invites/:id/decline") @HttpCode(204) @ApiOperation({ summary: "Decline" })
  async decline(@Param("id", ParseUUIDPipe) id: string) { await this.svc.decline(id); }
}
