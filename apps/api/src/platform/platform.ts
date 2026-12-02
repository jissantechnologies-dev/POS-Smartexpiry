import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min, MaxLength } from "class-validator";
import type { Prisma, TenantStatus } from "@smartexpiry/db";
import { PLANS, type PlanCode } from "@smartexpiry/shared";
import { DbService } from "../db/db.service.js";
import { AuditService } from "../common/infra.js";
import { AppError, Problems } from "../common/problem.js";
import { RequirePermissions } from "../auth/decorators.js";
import { currentStaff } from "../common/context.js";

const STATUSES = ["PENDING", "TRIAL", "ACTIVE", "PAST_DUE", "SUSPENDED", "REJECTED"] as const;
const ACTIONS = ["approve", "reject", "suspend", "reactivate", "mark_past_due"] as const;
type StatusAction = (typeof ACTIONS)[number];

export class ListQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) q?: string;
  @ApiPropertyOptional({ enum: STATUSES }) @IsOptional() @IsIn(STATUSES as unknown as string[]) status?: TenantStatus;
  @ApiPropertyOptional() @IsOptional() @IsUUID() cursor?: string;
  @ApiPropertyOptional({ default: 50 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}

export class AuditQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() tenantId?: string;
  @ApiPropertyOptional({ description: "id of the last row from the previous page" }) @IsOptional() @Type(() => Number) @IsInt() cursor?: number;
  @ApiPropertyOptional({ default: 50 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}

export class StatusChangeDto {
  @ApiProperty({ enum: ACTIONS }) @IsIn(ACTIONS as unknown as string[]) action: StatusAction;
  @ApiPropertyOptional({ description: "Required for reject and suspend; shown to the retailer" })
  @IsOptional() @IsString() @Length(3, 300) reason?: string;
}

export class SubscriptionUpdateDto {
  @ApiPropertyOptional({ enum: Object.keys(PLANS) }) @IsOptional() @IsIn(Object.keys(PLANS)) plan?: PlanCode;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(1000) storeLimit?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(10000) userLimit?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(10000) terminalLimit?: number;
  @ApiPropertyOptional({ description: "Per store per month, paise" }) @IsOptional() @IsInt() @Min(0) pricePaise?: number;
  @ApiPropertyOptional() @IsOptional() @IsDateString() trialEndsAt?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() currentPeriodEnd?: string;
  @ApiPropertyOptional({ enum: ["PILOT", "SHARED", "ENTERPRISE"] }) @IsOptional() @IsIn(["PILOT", "SHARED", "ENTERPRISE"]) hostingTier?: "PILOT" | "SHARED" | "ENTERPRISE";
}

/** Allowed lifecycle moves (FR-TEN-01, FR-TEN-03). */
const TRANSITIONS: Record<StatusAction, { from: TenantStatus[]; needsReason?: boolean }> = {
  approve: { from: ["PENDING"] },
  reject: { from: ["PENDING"], needsReason: true },
  suspend: { from: ["TRIAL", "ACTIVE", "PAST_DUE"], needsReason: true },
  reactivate: { from: ["SUSPENDED", "PAST_DUE", "REJECTED"] },
  mark_past_due: { from: ["ACTIVE"] },
};

const DAY = 86_400_000;

@Injectable()
export class PlatformService {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  async overview() {
    return this.db.tx(async (tx) => {
      const byStatus = await tx.tenant.groupBy({ by: ["status"], _count: { _all: true } });
      const paying = await tx.tenant.findMany({
        where: { status: { in: ["ACTIVE", "PAST_DUE"] } },
        select: { subscription: { select: { pricePaise: true } }, _count: { select: { stores: { where: { isActive: true } } } } },
      });
      return {
        tenantsByStatus: Object.fromEntries(byStatus.map((r) => [r.status, r._count._all])),
        stores: await tx.store.count({ where: { isActive: true } }),
        staffUsers: (await tx.userRole.findMany({ where: { tenantId: { not: null } }, distinct: ["userId"], select: { userId: true } })).length,
        customers: await tx.customer.count(),
        /** Contracted monthly recurring revenue, paise, excl. GST. */
        mrrPaise: paying.reduce((s, t) => s + (t.subscription?.pricePaise ?? 0) * t._count.stores, 0),
      };
    });
  }

  async listTenants(q: ListQuery) {
    const limit = q.limit ?? 50;
    const where: Prisma.TenantWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.q ? { OR: [{ legalName: { contains: q.q, mode: "insensitive" } }, { gstin: { contains: q.q.toUpperCase() } }, { city: { contains: q.q, mode: "insensitive" } }] } : {}),
    };
    return this.db.tx(async (tx) => {
      const rows = await tx.tenant.findMany({
        where, take: limit + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        include: { subscription: true, _count: { select: { stores: true } } },
      });
      const users = await tx.userRole.groupBy({ by: ["tenantId"], where: { tenantId: { in: rows.map((r) => r.id) } }, _count: { userId: true } });
      const page = rows.slice(0, limit);
      return {
        items: page.map((t) => ({
          id: t.id, legalName: t.legalName, gstin: t.gstin, city: t.city, offering: t.offering, hostingTier: t.hostingTier,
          status: t.status, statusReason: t.statusReason, createdAt: t.createdAt, approvedAt: t.approvedAt,
          contact: { name: t.contactName, email: t.contactEmail, phone: t.contactPhone },
          stores: t._count.stores, roleAssignments: users.find((u) => u.tenantId === t.id)?._count.userId ?? 0,
          subscription: t.subscription,
        })),
        nextCursor: rows.length > limit ? page[page.length - 1]!.id : null,
      };
    });
  }

  async getTenant(id: string) {
    return this.db.tx(async (tx) => {
      const t = await tx.tenant.findUnique({
        where: { id },
        include: { subscription: true, stores: { orderBy: { createdAt: "asc" } }, roles: { include: { user: { select: { id: true, name: true, email: true, mobile: true, isActive: true, lastLoginAt: true } } } } },
      });
      if (!t) throw Problems.notFound("Retailer");
      const audit = await tx.auditLog.findMany({ where: { tenantId: id }, orderBy: { id: "desc" }, take: 20 });
      return { ...t, audit: audit.map((a) => ({ ...a, id: Number(a.id) })) };
    });
  }

  async changeStatus(id: string, dto: StatusChangeDto) {
    const rule = TRANSITIONS[dto.action];
    if (rule.needsReason && !dto.reason?.trim()) {
      throw new AppError(400, "VALIDATION_FAILED", "Give a reason; the retailer will see it.", { errors: [{ field: "reason", message: "Required" }] });
    }
    const result = await this.db.tx(async (tx) => {
      const t = await tx.tenant.findUnique({ where: { id }, include: { subscription: true } });
      if (!t) throw Problems.notFound("Retailer");
      if (!rule.from.includes(t.status)) {
        throw new AppError(409, "INVALID_TRANSITION", `A ${t.status.toLowerCase().replace("_", " ")} retailer can't be moved with "${dto.action.replace("_", " ")}".`);
      }
      const now = new Date();
      const trialOpen = t.subscription?.trialEndsAt && t.subscription.trialEndsAt > now;
      let next: TenantStatus;
      const data: Prisma.TenantUpdateInput = { statusReason: dto.reason?.trim() ?? null };
      switch (dto.action) {
        case "approve": {
          const pilot = t.hostingTier === "PILOT";
          next = pilot ? "TRIAL" : "ACTIVE";
          data.approvedAt = now;
          data.approvedBy = currentStaff().userId;
          await tx.subscription.update({
            where: { tenantId: id },
            data: pilot ? { trialEndsAt: new Date(now.getTime() + (PLANS.PILOT.trialDays ?? 90) * DAY) } : { currentPeriodEnd: new Date(now.getTime() + 30 * DAY) },
          });
          break;
        }
        case "reject": next = "REJECTED"; break;
        case "suspend": next = "SUSPENDED"; break;
        case "mark_past_due": next = "PAST_DUE"; break;
        case "reactivate": next = trialOpen ? "TRIAL" : "ACTIVE"; data.statusReason = null; break;
      }
      data.status = next;
      const updated = await tx.tenant.update({ where: { id }, data, include: { subscription: true } });
      await this.audit.write(tx, {
        tenantId: id, action: `tenant.${dto.action}`, entity: "tenant", entityId: id,
        before: { status: t.status }, after: { status: next, reason: dto.reason ?? null },
      });
      return updated;
    });
    return result;
  }

  async updateSubscription(id: string, dto: SubscriptionUpdateDto) {
    return this.db.tx(async (tx) => {
      const before = await tx.subscription.findUnique({ where: { tenantId: id } });
      if (!before) throw Problems.notFound("Subscription");
      const spec = dto.plan ? PLANS[dto.plan] : null;
      const after = await tx.subscription.update({
        where: { tenantId: id },
        data: {
          ...(spec ? { plan: spec.code, storeLimit: spec.storeLimit, userLimit: spec.userLimit, terminalLimit: spec.terminalLimit, pricePaise: spec.pricePaise } : {}),
          ...(dto.storeLimit !== undefined ? { storeLimit: dto.storeLimit } : {}),
          ...(dto.userLimit !== undefined ? { userLimit: dto.userLimit } : {}),
          ...(dto.terminalLimit !== undefined ? { terminalLimit: dto.terminalLimit } : {}),
          ...(dto.pricePaise !== undefined ? { pricePaise: dto.pricePaise } : {}),
          ...(dto.trialEndsAt ? { trialEndsAt: new Date(dto.trialEndsAt) } : {}),
          ...(dto.currentPeriodEnd ? { currentPeriodEnd: new Date(dto.currentPeriodEnd) } : {}),
        },
      });
      if (dto.hostingTier) await tx.tenant.update({ where: { id }, data: { hostingTier: dto.hostingTier } });
      await this.audit.write(tx, { tenantId: id, action: "subscription.update", entity: "subscription", entityId: after.id, before, after: { ...after, hostingTier: dto.hostingTier } });
      return after;
    });
  }

  async auditLog(q: AuditQuery) {
    const limit = q.limit ?? 50;
    return this.db.tx(async (tx) => {
      const rows = await tx.auditLog.findMany({
        where: { ...(q.tenantId ? { tenantId: q.tenantId } : {}), ...(q.cursor ? { id: { lt: BigInt(q.cursor) } } : {}) },
        orderBy: { id: "desc" }, take: limit + 1,
      });
      return serializeAudit(rows, limit);
    });
  }
}

export function serializeAudit<R extends { id: bigint }>(rows: R[], limit: number) {
  const page = rows.slice(0, limit);
  return {
    items: page.map((r) => ({ ...r, id: Number(r.id) })),
    nextCursor: rows.length > limit ? Number(page[page.length - 1]!.id) : null,
  };
}

@ApiTags("platform")
@ApiBearerAuth()
@Controller("admin")
export class PlatformController {
  constructor(private readonly svc: PlatformService) {}

  @Get("overview") @RequirePermissions("platform.tenants.read")
  @ApiOperation({ summary: "Platform counts and contracted MRR" })
  overview() { return this.svc.overview(); }

  @Get("tenants") @RequirePermissions("platform.tenants.read")
  @ApiOperation({ summary: "List retailers (cursor pagination)" })
  list(@Query() q: ListQuery) { return this.svc.listTenants(q); }

  @Get("tenants/:id") @RequirePermissions("platform.tenants.read")
  get(@Param("id", ParseUUIDPipe) id: string) { return this.svc.getTenant(id); }

  @Post("tenants/:id/status") @HttpCode(200) @RequirePermissions("platform.tenants.manage")
  @ApiOperation({ summary: "Approve, reject, suspend, reactivate or mark a retailer past due" })
  status(@Param("id", ParseUUIDPipe) id: string, @Body() dto: StatusChangeDto) { return this.svc.changeStatus(id, dto); }

  @Patch("tenants/:id/subscription") @RequirePermissions("platform.subscriptions.manage")
  @ApiOperation({ summary: "Change plan, limits, price or dates" })
  subscription(@Param("id", ParseUUIDPipe) id: string, @Body() dto: SubscriptionUpdateDto) { return this.svc.updateSubscription(id, dto); }

  @Get("audit") @RequirePermissions("platform.audit.read")
  audit(@Query() q: AuditQuery) { return this.svc.auditLog(q); }
}
