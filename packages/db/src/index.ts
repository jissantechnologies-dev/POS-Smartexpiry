import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, Prisma } from "./generated/client.js";

export * from "./generated/client.js";

/** A client inside a transaction, as handed to `withContext` callbacks. */
export type Tx = Prisma.TransactionClient;

/**
 * Who a database transaction runs as. Row-level security policies read these values
 * (see prisma/migrations/*_rls). Leave a field out to leave that scope closed.
 */
export interface DbContext {
  /** Active tenant. Tenant-scoped tables show only this tenant's rows. */
  tenantId?: string | null;
  /** Signed-in staff user: may always read their own user row and role assignments. */
  userId?: string | null;
  /** Super Admin only: lifts tenant isolation for platform screens. */
  platform?: boolean;
  /** Signed-in shopper (Phase 8): household tables show only their households' rows. */
  customerId?: string | null;
  /** The reminder and notification worker (Phase 9): reads households, writes reminders and notifications. */
  worker?: boolean;
}

/**
 * Connections per process: DATABASE_POOL_MAX (default 10). Tier 2 runs two API replicas and a
 * worker, so 30 in all against max_connections=200; Neon's pooler takes the demo's.
 */
export function createPrismaClient(connectionString: string, opts: { log?: boolean; poolMax?: number } = {}): PrismaClient {
  const max = opts.poolMax ?? (Number(process.env.DATABASE_POOL_MAX) || 10);
  const adapter = new PrismaPg({ connectionString, max });
  return new PrismaClient({ adapter, log: opts.log ? ["query", "warn", "error"] : ["warn", "error"] });
}

/**
 * Runs `fn` in one transaction whose first statement sets the RLS context with
 * transaction-local settings, so the values never leak to the next user of the pooled
 * connection. Every tenant-scoped query in the API goes through here.
 */
export async function withContext<T>(
  prisma: PrismaClient,
  ctx: DbContext,
  fn: (tx: Tx) => Promise<T>,
  opts: { timeout?: number; isolationLevel?: Prisma.TransactionIsolationLevel } = {},
): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT
        set_config('app.tenant_id', ${ctx.tenantId ?? ""}, true),
        set_config('app.user_id', ${ctx.userId ?? ""}, true),
        set_config('app.platform', ${ctx.platform ? "on" : "off"}, true),
        set_config('app.customer_id', ${ctx.customerId ?? ""}, true),
        set_config('app.worker', ${ctx.worker ? "on" : "off"}, true)`;
      return fn(tx);
    },
    // maxWait: how long to wait for a free pooled connection before failing (Prisma's default is 2 s,
    // which turns a short burst into errors).
    { timeout: opts.timeout ?? 10_000, maxWait: 5_000, isolationLevel: opts.isolationLevel },
  );
}

/** Credential lookup before any context exists (SECURITY DEFINER function). */
export async function lookupLogin(
  db: PrismaClient | Tx,
  login: string,
): Promise<{ id: string; password_hash: string | null; is_active: boolean } | null> {
  const rows = await db.$queryRaw<{ id: string; password_hash: string | null; is_active: boolean }[]>`
    SELECT id, password_hash, is_active FROM auth_lookup_user(${login})`;
  return rows[0] ?? null;
}
