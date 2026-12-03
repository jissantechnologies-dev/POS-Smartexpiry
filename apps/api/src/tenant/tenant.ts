import { randomUUID } from "node:crypto";
import { Body, Controller, Delete, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min } from "class-validator";
import type { Prisma, Tx } from "@smartexpiry/db";
import {
  GST_STATES, STAFF_ROLES, canGrant, isValidGstin, passwordProblem, storeScope, type StaffRole,
} from "@smartexpiry/shared";
import { DbService } from "../db/db.service.js";
import { CONFIG, type AppConfig } from "../config.js";
import { esc, MailSender } from "../notify/channels.js";
import { AuditService, PasswordService } from "../common/infra.js";
import { AppError, Problems } from "../common/problem.js";
import { currentStaff } from "../common/context.js";
import { AllowInactiveTenant, RequirePermissions } from "../auth/decorators.js";
import { mobileOrThrow } from "../auth/auth.service.js";
import { serializeAudit } from "../platform/platform.js";

const STATE_CODES = GST_STATES.map(([c]) => c);
const TENANT_ROLES = STAFF_ROLES.filter((r) => r !== "SUPER_ADMIN");

// ------------------------------------------------------------------ DTOs

export class SettingsDto {
  @ApiPropertyOptional({ example: "{STORE}/{FY}/{SEQ:6}" })
  @IsOptional() @IsString() @Matches(/^[A-Z0-9{}:/\-_]{3,40}$/i, { message: "Use letters, digits and {STORE} {FY} {SEQ:n} placeholders." }) @Matches(/\{SEQ(:\d)?\}/, { message: "Include {SEQ} or {SEQ:n}." })
  invoiceFormat?: string;
  @ApiPropertyOptional({ enum: ["NONE", "NEAREST_RUPEE", "NEAREST_50_PAISE"] }) @IsOptional() @IsIn(["NONE", "NEAREST_RUPEE", "NEAREST_50_PAISE"]) rounding?: string;
  @ApiPropertyOptional({ enum: ["OFF", "WARN", "STRICT"], description: "What happens when a cashier picks a later batch" }) @IsOptional() @IsIn(["OFF", "WARN", "STRICT"]) fefo?: string;
  @ApiPropertyOptional({ description: "Hours a terminal may bill offline" }) @IsOptional() @IsInt() @Min(1) @Max(72) offlineHours?: number;
  @ApiPropertyOptional({ description: "Default reminder lead time for customers, days" }) @IsOptional() @IsInt() @Min(0) @Max(14) reminderLeadDays?: number;
  @ApiPropertyOptional({ type: [Number], example: [30, 15, 7], description: "Near-expiry alert windows in days (FR-INV-05)" })
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(4) @IsInt({ each: true }) @Min(1, { each: true }) @Max(180, { each: true }) alertWindows?: number[];
}

export class StoreCreateDto {
  @ApiProperty({ example: "BTM", description: "2-6 letters/digits, used in invoice numbers" }) @Matches(/^[A-Z0-9]{2,6}$/, { message: "Use 2 to 6 capital letters or digits." }) code: string;
  @ApiProperty({ example: "BTM Layout" }) @IsString() @Length(2, 80) name: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) address?: string;
  @ApiProperty({ example: "Bengaluru" }) @IsString() @Length(2, 60) city: string;
  @ApiProperty({ example: "29" }) @IsIn(STATE_CODES) stateCode: string;
  @ApiPropertyOptional({ example: "560076" }) @IsOptional() @Matches(/^[1-9]\d{5}$/, { message: "Enter a 6-digit PIN code." }) pincode?: string;
  @ApiPropertyOptional({ description: "Only if this store is separately registered" }) @IsOptional() @IsString() @Length(15, 15) gstin?: string;
}

export class StoreUpdateDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(2, 80) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) address?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(2, 60) city?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^[1-9]\d{5}$/, { message: "Enter a 6-digit PIN code." }) pincode?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(15, 15) gstin?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}

export class StaffCreateDto {
  @ApiProperty({ example: "Anil Kumar" }) @IsString() @Length(2, 80) name: string;
  @ApiProperty({ example: "9845000199" }) @IsString() @Length(10, 16) mobile: string;
  @ApiPropertyOptional({ example: "anil@freshmartstores.in" }) @IsOptional() @IsEmail({}, { message: "Enter a valid email." }) email?: string;
  @ApiPropertyOptional({ description: "Temporary password for a new login (12+ characters). Not used if the person already has a SmartExpiry login." })
  @IsOptional() @IsString() @Length(12, 128, { message: "Use 12 to 128 characters." }) password?: string;
  @ApiProperty({ enum: TENANT_ROLES }) @IsIn(TENANT_ROLES) role: StaffRole;
  @ApiPropertyOptional({ format: "uuid", description: "Required for store-scoped roles" }) @IsOptional() @IsUUID() storeId?: string;
}

export class RoleGrantDto {
  @ApiProperty({ enum: TENANT_ROLES }) @IsIn(TENANT_ROLES) role: StaffRole;
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() storeId?: string;
}

export class TenantAuditQuery {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() cursor?: number;
  @ApiPropertyOptional({ default: 50 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}

// ------------------------------------------------------------------ service

function tenantIdOrThrow(): string {
  const p = currentStaff();
  if (!p.tenantId) throw Problems.forbidden("Choose a business first.");
  return p.tenantId;
}

const fieldError = (field: string, message: string) =>
  new AppError(400, "VALIDATION_FAILED", message, { errors: [{ field, message }] });

@Injectable()
export class TenantService {
  constructor(
    private readonly db: DbService, private readonly audit: AuditService, private readonly passwords: PasswordService,
    private readonly mail: MailSender, @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  async profile() {
    const tenantId = tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const t = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, include: { subscription: true } });
      const [stores, users] = await Promise.all([
        tx.store.count({ where: { isActive: true } }),
        tx.userRole.findMany({ distinct: ["userId"], select: { userId: true } }),
      ]);
      return { ...t, usage: { stores, users: users.length } };
    });
  }

  async updateSettings(dto: SettingsDto) {
    const tenantId = tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const t = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } });
      const before = (t.settings ?? {}) as Record<string, unknown>;
      const after = { ...before, ...Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== undefined)) };
      const updated = await tx.tenant.update({ where: { id: tenantId }, data: { settings: after as Prisma.InputJsonValue } });
      await this.audit.write(tx, { tenantId, action: "tenant.settings.update", entity: "tenant", entityId: tenantId, before, after });
      return updated.settings;
    });
  }

  // ---------------------------------------------------------------- stores

  async listStores() {
    const p = currentStaff();
    const tenantId = tenantIdOrThrow();
    const scope = storeScope(p.assignments, tenantId, "stores.read");
    return this.db.tx(async (tx) => {
      const stores = await tx.store.findMany({
        where: scope === "ALL" ? {} : { id: { in: scope } },
        orderBy: [{ isActive: "desc" }, { createdAt: "asc" }],
        include: { _count: { select: { roles: true } } },
      });
      return stores.map(({ _count, ...s }) => ({ ...s, staff: _count.roles }));
    });
  }

  async createStore(dto: StoreCreateDto) {
    const tenantId = tenantIdOrThrow();
    if (dto.gstin && !isValidGstin(dto.gstin)) throw fieldError("gstin", "This GSTIN doesn't pass the checksum.");
    if (dto.gstin && dto.gstin.slice(0, 2) !== dto.stateCode) throw fieldError("gstin", "The GSTIN's state code doesn't match the store's state.");
    return this.db.tx(async (tx) => {
      const sub = await tx.subscription.findUnique({ where: { tenantId } });
      const active = await tx.store.count({ where: { isActive: true } });
      if (sub && active >= sub.storeLimit) {
        throw new AppError(409, "PLAN_LIMIT", `Your ${sub.plan.toLowerCase()} plan allows ${sub.storeLimit} store${sub.storeLimit === 1 ? "" : "s"}. Contact SmartExpiry to upgrade.`);
      }
      const store = await tx.store.create({
        data: {
          tenantId, code: dto.code, name: dto.name.trim(), address: dto.address?.trim() || null, city: dto.city.trim(),
          stateCode: dto.stateCode, pincode: dto.pincode ?? null, gstin: dto.gstin?.toUpperCase() ?? null,
          locations: { create: [{ name: "Shop floor" }, { name: "Back store", kind: "BACK_STORE" }] },
        },
      });
      await this.audit.write(tx, { tenantId, action: "store.create", entity: "store", entityId: store.id, after: store });
      return store;
    });
  }

  async updateStore(id: string, dto: StoreUpdateDto) {
    const tenantId = tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const before = await tx.store.findUnique({ where: { id } });
      if (!before) throw Problems.notFound("Store");
      if (dto.gstin && (!isValidGstin(dto.gstin) || dto.gstin.slice(0, 2) !== before.stateCode)) {
        throw fieldError("gstin", "Enter a valid GSTIN for this store's state.");
      }
      if (dto.isActive === true && !before.isActive) {
        const sub = await tx.subscription.findUnique({ where: { tenantId } });
        const active = await tx.store.count({ where: { isActive: true } });
        if (sub && active >= sub.storeLimit) throw new AppError(409, "PLAN_LIMIT", `Your plan allows ${sub.storeLimit} active stores.`);
      }
      const after = await tx.store.update({
        where: { id },
        data: {
          name: dto.name?.trim(), address: dto.address?.trim(), city: dto.city?.trim(), pincode: dto.pincode,
          gstin: dto.gstin?.toUpperCase(), isActive: dto.isActive,
        },
      });
      await this.audit.write(tx, { tenantId, action: "store.update", entity: "store", entityId: id, before, after });
      return after;
    });
  }

  // ---------------------------------------------------------------- staff

  async listStaff() {
    const p = currentStaff();
    const tenantId = tenantIdOrThrow();
    const scope = storeScope(p.assignments, tenantId, "users.read");
    return this.db.tx(async (tx) => {
      const roles = await tx.userRole.findMany({
        where: scope === "ALL" ? {} : { storeId: { in: scope } },
        include: {
          user: { select: { id: true, name: true, email: true, mobile: true, isActive: true, lastLoginAt: true } },
          store: { select: { id: true, code: true, name: true } },
        },
        orderBy: { createdAt: "asc" },
      });
      const byUser = new Map<string, { user: (typeof roles)[number]["user"]; roles: { id: string; role: StaffRole; store: { id: string; code: string; name: string } | null; canRemove: boolean }[] }>();
      for (const r of roles) {
        const entry = byUser.get(r.userId) ?? { user: r.user, roles: [] };
        entry.roles.push({ id: r.id, role: r.role, store: r.store, canRemove: canGrant(p.assignments, tenantId, r.role, r.storeId) && r.userId !== p.userId });
        byUser.set(r.userId, entry);
      }
      return [...byUser.values()].map((e) => ({ ...e.user, roles: e.roles, isYou: e.user.id === p.userId }));
    });
  }

  private async assertCanGrant(tx: Tx, tenantId: string, role: StaffRole, storeId: string | null) {
    const p = currentStaff();
    if (storeId && !(await tx.store.findFirst({ where: { id: storeId, isActive: true }, select: { id: true } }))) {
      throw fieldError("storeId", "Choose an active store in this business.");
    }
    if (!canGrant(p.assignments, tenantId, role, storeId)) {
      throw Problems.forbidden(storeId === null && ["STORE_MANAGER", "CASHIER", "INVENTORY_MANAGER"].includes(role)
        ? "Choose the store this person works at."
        : "You can't give this role.");
    }
  }

  private async assertUserLimit(tx: Tx, tenantId: string, addingUserId: string | null) {
    const sub = await tx.subscription.findUnique({ where: { tenantId } });
    if (!sub) return;
    const users = await tx.userRole.findMany({ distinct: ["userId"], select: { userId: true } });
    const already = addingUserId !== null && users.some((u) => u.userId === addingUserId);
    if (!already && users.length >= sub.userLimit) {
      throw new AppError(409, "PLAN_LIMIT", `Your plan allows ${sub.userLimit} staff logins. Remove someone or upgrade.`);
    }
  }

  /** Adds a person to the business. Reuses their login if they already have one (one identity, many employers). */
  async createStaff(dto: StaffCreateDto) {
    const p = currentStaff();
    const tenantId = tenantIdOrThrow();
    const mobile = mobileOrThrow(dto.mobile);
    const email = dto.email?.trim().toLowerCase() || null;
    const storeId = dto.storeId ?? null;

    const byMobile = await this.db.lookupLogin(mobile);
    const byEmail = email ? await this.db.lookupLogin(email) : null;
    if (byMobile && byEmail && byMobile.id !== byEmail.id) {
      throw new AppError(409, "LOGIN_CONFLICT", "That mobile and email belong to two different SmartExpiry logins.");
    }
    const existing = byMobile ?? byEmail;
    if (!existing) {
      if (!dto.password) throw fieldError("password", "Set a temporary password for this new login.");
      const weak = passwordProblem(dto.password);
      if (weak) throw fieldError("password", weak);
    }
    const passwordHash = existing ? null : await this.passwords.hash(dto.password!);

    const out = await this.db.tx(async (tx) => {
      await this.assertCanGrant(tx, tenantId, dto.role, storeId);
      await this.assertUserLimit(tx, tenantId, existing?.id ?? null);
      let userId = existing?.id;
      if (!userId) {
        userId = randomUUID();
        // createMany: no RETURNING, because the row isn't visible to this tenant until it has a role.
        await tx.user.createMany({ data: [{ id: userId, name: dto.name.trim(), mobile, email, passwordHash }] });
      }
      const dup = await tx.userRole.findFirst({ where: { userId, role: dto.role, storeId } });
      if (dup) throw new AppError(409, "ALREADY_ASSIGNED", "This person already has that role here.");
      const role = await tx.userRole.create({ data: { userId, tenantId, storeId, role: dto.role, createdBy: p.userId } });
      await this.audit.write(tx, {
        tenantId, action: "user.role.grant", entity: "user", entityId: userId,
        after: { role: dto.role, storeId, roleId: role.id, newLogin: !existing },
      });
      const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, name: true, email: true, mobile: true } });
      const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { legalName: true } });
      return { user, roleId: role.id, existingAccount: !!existing, shop: tenant.legalName };
    });
    // Phase 9: a welcome email with where to sign in. Never the password: the admin hands that over.
    if (out.user.email) {
      const link = `${this.config.notify.webUrl}/login`;
      const role = dto.role.replace(/_/g, " ").toLowerCase();
      await this.mail.send({
        to: out.user.email, subject: `You've been added to ${out.shop} on SmartExpiry`,
        text: `Hello ${out.user.name},

${out.shop} added you as ${role} on SmartExpiry.

Sign in at ${link} with this email or your mobile number.${out.existingAccount ? " Use your existing password." : " Your admin will give you a temporary password."}
`,
        html: `<p>Hello ${esc(out.user.name)},</p><p>${esc(out.shop)} added you as <b>${esc(role)}</b> on SmartExpiry.</p><p><a href="${esc(link)}">Sign in</a> with this email or your mobile number. ${out.existingAccount ? "Use your existing password." : "Your admin will give you a temporary password."}</p>`,
      }).catch(() => undefined);
    }
    const { shop: _shop, ...result } = out;
    return result;
  }

  async grantRole(userId: string, dto: RoleGrantDto) {
    const p = currentStaff();
    const tenantId = tenantIdOrThrow();
    const storeId = dto.storeId ?? null;
    return this.db.tx(async (tx) => {
      const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true } });
      if (!user) throw Problems.notFound("Staff member");
      await this.assertCanGrant(tx, tenantId, dto.role, storeId);
      const dup = await tx.userRole.findFirst({ where: { userId, role: dto.role, storeId } });
      if (dup) throw new AppError(409, "ALREADY_ASSIGNED", "This person already has that role here.");
      const role = await tx.userRole.create({ data: { userId, tenantId, storeId, role: dto.role, createdBy: p.userId } });
      await this.audit.write(tx, { tenantId, action: "user.role.grant", entity: "user", entityId: userId, after: { role: dto.role, storeId, roleId: role.id } });
      return role;
    });
  }

  /** Removes one role. The business always keeps at least one Retailer Admin. */
  async revokeRole(userId: string, roleId: string) {
    const p = currentStaff();
    const tenantId = tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const role = await tx.userRole.findFirst({ where: { id: roleId, userId } });
      if (!role) throw Problems.notFound("Role");
      if (userId === p.userId) throw Problems.forbidden("You can't remove your own role. Ask another admin.");
      if (!canGrant(p.assignments, tenantId, role.role, role.storeId)) throw Problems.forbidden("You can't remove this role.");
      if (role.role === "RETAILER_ADMIN") {
        const admins = await tx.userRole.count({ where: { role: "RETAILER_ADMIN" } });
        if (admins <= 1) throw new AppError(409, "LAST_ADMIN", "A business needs at least one Retailer Admin.");
      }
      await tx.userRole.delete({ where: { id: roleId } });
      await this.audit.write(tx, { tenantId, action: "user.role.revoke", entity: "user", entityId: userId, before: { role: role.role, storeId: role.storeId, roleId } });
    });
  }

  async auditLog(q: TenantAuditQuery) {
    const limit = q.limit ?? 50;
    return this.db.tx(async (tx) => {
      const rows = await tx.auditLog.findMany({
        where: q.cursor ? { id: { lt: BigInt(q.cursor) } } : {}, orderBy: { id: "desc" }, take: limit + 1,
      });
      const actorIds = [...new Set(rows.map((r) => r.actorId).filter((a): a is string => !!a))];
      const actors = await tx.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } });
      const out = serializeAudit(rows, limit);
      return { ...out, items: out.items.map((r) => ({ ...r, actorName: actors.find((a) => a.id === r.actorId)?.name ?? null })) };
    });
  }
}

// ------------------------------------------------------------------ controllers

@ApiTags("tenant")
@ApiBearerAuth()
@Controller()
export class TenantController {
  constructor(private readonly svc: TenantService) {}

  @Get("tenant") @AllowInactiveTenant() @RequirePermissions("tenant.read")
  @ApiOperation({ summary: "The active business, its plan and usage" })
  profile() { return this.svc.profile(); }

  @Patch("tenant/settings") @RequirePermissions("tenant.settings.manage")
  @ApiOperation({ summary: "Invoice format, rounding, FEFO strictness, offline window (FR-TEN-04)" })
  settings(@Body() dto: SettingsDto) { return this.svc.updateSettings(dto); }

  @Get("stores") @RequirePermissions("stores.read")
  stores() { return this.svc.listStores(); }

  @Post("stores") @RequirePermissions("stores.manage")
  createStore(@Body() dto: StoreCreateDto) { return this.svc.createStore(dto); }

  @Patch("stores/:id") @RequirePermissions("stores.manage")
  updateStore(@Param("id", ParseUUIDPipe) id: string, @Body() dto: StoreUpdateDto) { return this.svc.updateStore(id, dto); }

  @Get("users") @RequirePermissions("users.read")
  @ApiOperation({ summary: "Staff with their roles; store managers see their own store only" })
  staff() { return this.svc.listStaff(); }

  @Post("users") @RequirePermissions("users.manage")
  @ApiOperation({ summary: "Add a staff member with a role" })
  createStaff(@Body() dto: StaffCreateDto) { return this.svc.createStaff(dto); }

  @Post("users/:id/roles") @RequirePermissions("users.manage")
  grant(@Param("id", ParseUUIDPipe) id: string, @Body() dto: RoleGrantDto) { return this.svc.grantRole(id, dto); }

  @Delete("users/:id/roles/:roleId") @HttpCode(204) @RequirePermissions("users.manage")
  revoke(@Param("id", ParseUUIDPipe) id: string, @Param("roleId", ParseUUIDPipe) roleId: string) { return this.svc.revokeRole(id, roleId); }

  @Get("audit") @RequirePermissions("audit.read")
  audit(@Query() q: TenantAuditQuery) { return this.svc.auditLog(q); }
}
