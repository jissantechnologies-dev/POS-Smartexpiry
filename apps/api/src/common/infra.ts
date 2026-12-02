import { Inject, Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import { Redis } from "ioredis";
import { hash, verify } from "@node-rs/argon2";
import type { Prisma, Tx } from "@smartexpiry/db";
import { CONFIG, type AppConfig } from "../config.js";
import { currentRequest } from "./context.js";
import { Problems } from "./problem.js";

@Injectable()
export class RedisService implements OnModuleDestroy {
  readonly client: Redis;
  constructor(@Inject(CONFIG) config: AppConfig) {
    this.client = new Redis(config.redisUrl, { maxRetriesPerRequest: 2, lazyConnect: false });
  }
  async onModuleDestroy() {
    await this.client.quit();
  }

  /**
   * Fixed-window counter. Throws 429 once `limit` is passed within `windowSec`.
   * Returns the current count.
   */
  async hit(key: string, limit: number, windowSec: number, detail: string): Promise<number> {
    const n = await this.client.incr(key);
    if (n === 1) await this.client.expire(key, windowSec);
    if (n > limit) {
      const ttl = await this.client.ttl(key);
      throw Problems.tooMany(detail, ttl > 0 ? ttl : windowSec);
    }
    return n;
  }
}

/** Argon2id with OWASP-recommended parameters (19 MiB, 2 iterations). */
@Injectable()
export class PasswordService {
  private readonly opts = { algorithm: 2, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;
  /** Verified against when the login is unknown, so response time doesn't reveal which logins exist. */
  private dummy: Promise<string> = hash("timing-equaliser-not-a-password", this.opts);

  hash(password: string) {
    return hash(password, this.opts);
  }
  async verify(hashValue: string | null | undefined, password: string): Promise<boolean> {
    if (!hashValue) {
      await verify(await this.dummy, password).catch(() => false);
      return false;
    }
    return verify(hashValue, password).catch(() => false);
  }
}

export interface AuditEntry {
  tenantId: string | null;
  action: string;
  entity: string;
  entityId: string;
  before?: unknown;
  after?: unknown;
  actorId?: string | null;
}

/** Append-only audit trail (Phase 1 NFR "Auditability"). Written inside the business transaction. */
@Injectable()
export class AuditService {
  private readonly log = new Logger("Audit");

  async write(tx: Tx, e: AuditEntry) {
    const req = currentRequest();
    const p = req?.principal;
    const actorId = e.actorId !== undefined ? e.actorId : p?.kind === "staff" ? p.userId : p?.kind === "customer" ? p.customerId : null;
    // createMany: no RETURNING, so platform-level rows can be written from any context.
    await tx.auditLog.createMany({
      data: [{
        tenantId: e.tenantId,
        actorId,
        action: e.action,
        entity: e.entity,
        entityId: e.entityId,
        before: (e.before ?? undefined) as Prisma.InputJsonValue | undefined,
        after: (e.after ?? undefined) as Prisma.InputJsonValue | undefined,
        ip: req?.ip ?? null,
      }],
    });
    this.log.debug(`${e.action} ${e.entity}:${e.entityId}`);
  }
}
