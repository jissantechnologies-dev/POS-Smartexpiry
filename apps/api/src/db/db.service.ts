import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { createPrismaClient, withContext, lookupLogin, type DbContext, type PrismaClient, type Tx } from "@smartexpiry/db";
import { CONFIG, type AppConfig } from "../config.js";
import { currentRequest } from "../common/context.js";

/**
 * The only way the API touches tenant data. Connects as the restricted runtime role, and
 * every call runs in a transaction that sets the RLS context first, so a forgotten filter
 * returns nothing rather than another tenant's rows.
 */
@Injectable()
export class DbService implements OnModuleInit, OnModuleDestroy {
  readonly prisma: PrismaClient;

  constructor(@Inject(CONFIG) config: AppConfig) {
    this.prisma = createPrismaClient(config.appDatabaseUrl);
  }

  /**
   * Tenant isolation depends on row-level security, which a superuser or BYPASSRLS role
   * silently skips. Refuse to serve requests with such a role (e.g. the owner's connection
   * string pasted into APP_DATABASE_URL).
   */
  async onModuleInit() {
    const [role] = await this.prisma.$queryRaw<{ name: string; unsafe: boolean }[]>`
      SELECT rolname AS name, (rolsuper OR rolbypassrls) AS unsafe FROM pg_roles WHERE rolname = current_user`;
    if (role?.unsafe) {
      throw new Error(
        `APP_DATABASE_URL connects as "${role.name}", which bypasses row-level security. ` +
        "Use the restricted runtime role (smartexpiry_app); the owner role is for migrations only.",
      );
    }
  }

  async onModuleDestroy() {
    await this.prisma.$disconnect();
  }

  /** Runs as the signed-in principal of the current request. */
  tx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const p = currentRequest()?.principal;
    const ctx: DbContext =
      p?.kind === "staff" ? { tenantId: p.tenantId, userId: p.userId, platform: p.platform }
        : p?.kind === "customer" ? { customerId: p.customerId } : {};
    return withContext(this.prisma, ctx, fn);
  }

  /** Explicit context, for flows that run before a principal exists (sign-in, registration). */
  as<T>(ctx: DbContext, fn: (tx: Tx) => Promise<T>, opts: { timeout?: number } = {}): Promise<T> {
    return withContext(this.prisma, ctx, fn, opts);
  }

  /** Tables outside tenant and household scope (refresh tokens). RLS context is empty. */
  global<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withContext(this.prisma, {}, fn);
  }

  lookupLogin(login: string) {
    return lookupLogin(this.prisma, login);
  }
}
