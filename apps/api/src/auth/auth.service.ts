import { Injectable } from "@nestjs/common";
import { homePathFor, normalizeIndianMobile, passwordProblem, storeScope, type StaffRole } from "@smartexpiry/shared";
import { DbService } from "../db/db.service.js";
import { AuditService, PasswordService, RedisService } from "../common/infra.js";
import { AppError, Problems } from "../common/problem.js";
import type { Principal, StaffPrincipal } from "../common/context.js";
import { OtpService } from "./otp.service.js";
import { PrincipalService } from "./principal.service.js";
import { TokensService, type IssuedSession } from "./tokens.service.js";
import { TerminalsService } from "../pos/terminals.js";
import { verifyPin } from "../pos/returns.js";

const LOGIN_FAILS = 5;
const LOGIN_WINDOW_SEC = 900;

export function mobileOrThrow(input: string): string {
  const m = normalizeIndianMobile(input);
  if (!m) throw new AppError(400, "VALIDATION_FAILED", "Enter a valid 10-digit Indian mobile number.", { errors: [{ field: "mobile", message: "Enter a valid 10-digit Indian mobile number." }] });
  return m;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly db: DbService,
    private readonly tokens: TokensService,
    private readonly principals: PrincipalService,
    private readonly passwords: PasswordService,
    private readonly redis: RedisService,
    private readonly otp: OtpService,
    private readonly audit: AuditService,
    private readonly terminals: TerminalsService,
  ) {}

  /** FR-POS-06: a cashier signs in on a paired shared till with their PIN, for that till's store only. */
  async pinLogin(deviceToken: string | undefined, userId: string, pin: string): Promise<IssuedSession> {
    const t = await this.terminals.byDeviceToken(deviceToken);
    const user = await this.db.as({ tenantId: t.tenant_id }, (tx) => tx.user.findUnique({ where: { id: userId }, select: { id: true, posPinHash: true, isActive: true } }));
    await verifyPin(this.redis, this.passwords, user?.isActive ? user : null, pin, userId);
    const principal = await this.principals.loadStaff(userId, t.tenant_id, "pending");
    const scope = principal && principal.tenantId === t.tenant_id ? storeScope(principal.assignments, t.tenant_id, "pos.bill") : [];
    if (!(scope === "ALL" || scope.includes(t.store_id))) throw new AppError(403, "NOT_AT_THIS_STORE", "You can't bill at this store.");
    await this.db.as({ tenantId: t.tenant_id, userId }, async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { lastLoginAt: new Date() } });
      await this.audit.write(tx, { tenantId: t.tenant_id, action: "auth.pin_login", entity: "terminal", entityId: t.id, actorId: userId });
    });
    return this.tokens.issue("STAFF", userId, t.tenant_id);
  }

  /** Staff sign-in with email or mobile + password. Same error for unknown login and wrong password. */
  async login(loginInput: string, password: string): Promise<IssuedSession> {
    const login = loginInput.includes("@") ? loginInput.trim().toLowerCase() : normalizeIndianMobile(loginInput) ?? loginInput.trim();
    const failKey = `login:fail:${login}`;
    const fails = Number(await this.redis.client.get(failKey) ?? 0);
    if (fails >= LOGIN_FAILS) {
      const ttl = await this.redis.client.ttl(failKey);
      throw Problems.tooMany("Too many failed sign-in attempts. Try again in 15 minutes, or reset your password.", ttl > 0 ? ttl : LOGIN_WINDOW_SEC);
    }

    const found = await this.db.lookupLogin(login);
    const ok = await this.passwords.verify(found?.password_hash, password);
    if (!found || !ok || !found.is_active) {
      await this.redis.client.multi().incr(failKey).expire(failKey, LOGIN_WINDOW_SEC).exec();
      if (found) {
        await this.db.as({ userId: found.id }, (tx) =>
          this.audit.write(tx, { tenantId: null, action: "auth.login.failed", entity: "user", entityId: found.id, actorId: found.id }));
      }
      throw new AppError(401, "INVALID_CREDENTIALS", "That email or mobile and password don't match.");
    }
    await this.redis.client.del(failKey);

    const principal = await this.principals.loadStaff(found.id, null, "pending");
    if (!principal) throw new AppError(401, "ACCOUNT_DISABLED", "This account no longer has access. Contact your administrator.");

    await this.db.as({ userId: found.id }, async (tx) => {
      await tx.user.update({ where: { id: found.id }, data: { lastLoginAt: new Date() } });
      await this.audit.write(tx, { tenantId: null, action: "auth.login", entity: "user", entityId: found.id, actorId: found.id });
    });
    return this.tokens.issue("STAFF", found.id, principal.tenantId);
  }

  async switchTenant(principal: StaffPrincipal, refreshToken: string | undefined, tenantId: string | null): Promise<IssuedSession> {
    if (!refreshToken) throw Problems.unauthenticated();
    const allowed = tenantId === null
      ? principal.assignments.some((a) => a.role === "SUPER_ADMIN")
      : principal.assignments.some((a) => a.tenantId === tenantId);
    if (!allowed) throw Problems.forbidden("You don't have a role in that business.");
    const { session } = await this.tokens.rotate(refreshToken, tenantId);
    return session;
  }

  /** Profile for the signed-in principal, shaped for the web app. */
  async me(principal: Principal) {
    if (principal.kind === "customer") {
      const c = await this.db.as({ customerId: principal.customerId }, (tx) => tx.customer.findUniqueOrThrow({ where: { id: principal.customerId } }));
      return {
        kind: "customer" as const, home: "/customer",
        customer: { id: c.id, mobile: c.mobile, name: c.name, locale: c.locale, householdId: c.defaultHouseholdId },
      };
    }
    const [user, memberships] = await Promise.all([
      this.db.as({ userId: principal.userId }, (tx) =>
        tx.user.findUniqueOrThrow({ where: { id: principal.userId }, select: { id: true, name: true, email: true, mobile: true } })),
      this.principals.memberships(principal.userId),
    ]);
    const active = memberships.find((m) => m.tenantId === principal.tenantId) ?? null;
    const roles = principal.platform
      ? [{ role: "SUPER_ADMIN" as StaffRole, storeId: null, storeName: null }]
      : active?.roles ?? [];
    return {
      kind: "staff" as const,
      user,
      platform: principal.platform,
      isSuperAdmin: principal.assignments.some((a) => a.role === "SUPER_ADMIN"),
      activeTenant: active ? { id: active.tenantId, legalName: active.legalName, status: active.status } : null,
      roles,
      permissions: [...principal.permissions].sort(),
      memberships,
      home: principal.platform ? "/admin" : active?.status === "PENDING" || active?.status === "SUSPENDED" || active?.status === "REJECTED" ? "/pending" : homePathFor(roles.map((r) => r.role)),
    };
  }

  async requestOtp(mobileInput: string, purpose: "CUSTOMER_LOGIN" | "REGISTER" | "PASSWORD_RESET") {
    const mobile = mobileOrThrow(mobileInput);
    // Password reset codes go only to registered staff mobiles, but the response is the same either way.
    if (purpose === "PASSWORD_RESET" && !(await this.db.lookupLogin(mobile))) {
      return { sent: true, expiresInSec: 300 };
    }
    const r = await this.otp.issue(purpose, mobile);
    return { sent: true, ...r };
  }

  async resetPassword(mobileInput: string, code: string, newPassword: string) {
    const mobile = mobileOrThrow(mobileInput);
    const problem = passwordProblem(newPassword);
    if (problem) throw new AppError(400, "WEAK_PASSWORD", problem);
    await this.otp.verify("PASSWORD_RESET", mobile, code);
    const found = await this.db.lookupLogin(mobile);
    if (!found) throw new AppError(400, "OTP_INVALID", "That code isn't right.");
    const passwordHash = await this.passwords.hash(newPassword);
    await this.db.as({ userId: found.id }, async (tx) => {
      await tx.user.update({ where: { id: found.id }, data: { passwordHash, mobileVerifiedAt: new Date() } });
      await this.audit.write(tx, { tenantId: null, action: "auth.password.reset", entity: "user", entityId: found.id, actorId: found.id });
    });
    await this.tokens.revokeAllFor("STAFF", found.id);
    await this.redis.client.del(`login:fail:${mobile}`);
  }

  /** Customer sign-in or sign-up with a mobile OTP (FR-APP-01). */
  async customerVerify(mobileInput: string, code: string, name?: string): Promise<IssuedSession> {
    const mobile = mobileOrThrow(mobileInput);
    await this.otp.verify("CUSTOMER_LOGIN", mobile, code);
    // Creates the customer and their first household on first sign-in (SECURITY DEFINER: customers has no INSERT policy).
    const [row] = await this.db.prisma.$queryRaw<{ id: string }[]>`SELECT customer_upsert(${mobile}, ${name?.trim() || null}::text) AS id`;
    return this.tokens.issue("CUSTOMER", row!.id, null);
  }
}
