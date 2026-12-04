import { Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import type { Permission } from "@smartexpiry/shared";
import { requestContext } from "../common/context.js";
import { AppError, Problems } from "../common/problem.js";
import { DbService } from "../db/db.service.js";
import { AUDIENCE, INACTIVE_TENANT_OK, PERMISSIONS, PUBLIC } from "./decorators.js";
import { PrincipalService, sessionLive } from "./principal.service.js";
import { TokensService } from "./tokens.service.js";

/** Tenant states in which staff can use tenant features. */
const USABLE = new Set(["TRIAL", "ACTIVE", "PAST_DUE"]);

/**
 * Global guard (deny by default). Verifies the bearer token, reloads the principal,
 * checks the session is still live, then applies audience, tenant-status and
 * permission rules declared on the route.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokensService,
    private readonly principals: PrincipalService,
    private readonly db: DbService,
  ) {}

  private meta<T>(key: string, ctx: ExecutionContext): T | undefined {
    return this.reflector.getAllAndOverride<T>(key, [ctx.getHandler(), ctx.getClass()]);
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.meta<boolean>(PUBLIC, ctx)) return true;

    const req = ctx.switchToHttp().getRequest<Request>();
    const header = req.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : null;
    if (!token) throw Problems.unauthenticated();
    const claims = await this.tokens.verifyAccess(token);
    const ended = () => new AppError(401, "SESSION_ENDED", "Your session has ended. Sign in again.");

    const audience = this.meta<"staff" | "customer" | "any">(AUDIENCE, ctx) ?? "staff";
    const state = requestContext.getStore();
    if (!state) throw new Error("Request context middleware is not installed");

    if (claims.typ === "customer") {
      if (audience === "staff") throw Problems.forbidden("This area is for retail staff.");
      // One transaction for the session check and the account check.
      const found = await this.db.as({ customerId: claims.sub }, async (tx) =>
        !(await sessionLive(tx, claims.sid)) ? "ended" : (await tx.customer.count({ where: { id: claims.sub } })) > 0);
      if (found === "ended") throw ended();
      if (!found) throw Problems.unauthenticated();
      state.principal = { kind: "customer", customerId: claims.sub, sessionFamily: claims.sid };
      return true;
    }

    if (audience === "customer") throw Problems.forbidden("This area is for customers.");
    const principal = await this.principals.loadStaff(claims.sub, claims.tid, claims.sid, { checkSession: true });
    if (principal === "ended") throw ended();
    if (!principal) throw new AppError(401, "ACCOUNT_DISABLED", "This account no longer has access. Contact your administrator.");
    state.principal = principal;

    if (principal.tenantId && !USABLE.has(principal.tenantStatus ?? "") && !this.meta<boolean>(INACTIVE_TENANT_OK, ctx)) {
      const pending = principal.tenantStatus === "PENDING";
      throw new AppError(403, pending ? "TENANT_PENDING" : "TENANT_INACTIVE",
        pending ? "Your business is awaiting approval." : "This business account is not active. Contact SmartExpiry support.");
    }

    const needed = this.meta<Permission[]>(PERMISSIONS, ctx) ?? [];
    const missing = needed.filter((p) => !principal.permissions.has(p));
    if (missing.length) throw Problems.forbidden();
    return true;
  }
}
