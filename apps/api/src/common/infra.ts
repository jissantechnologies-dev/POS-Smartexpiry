import { Inject, Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import { Redis } from "ioredis";
import { hash, verify } from "@node-rs/argon2";
import type { Prisma, Tx } from "@smartexpiry/db";
import { CONFIG, type AppConfig } from "../config.js";
import { currentRequest } from "./context.js";
import { Problems } from "./problem.js";
import type { ThrottlerStorage } from "@nestjs/throttler";

type ThrottlerStorageRecord = Awaited<ReturnType<ThrottlerStorage["increment"]>>;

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

/**
 * Per-IP request throttling shared by every API replica (Phase 11). The library's default keeps
 * counts in each process, so two replicas behind Caddy would each allow the full limit.
 * Fixed window plus a block, in one Lua call so concurrent requests can't race past the limit.
 * If Redis is unreachable it lets the request through (login lockout and OTP limits fail closed).
 */
const THROTTLE_LUA = `
local blockTtl = redis.call('PTTL', KEYS[2])
if blockTtl > 0 then
  return { tonumber(redis.call('GET', KEYS[1]) or ARGV[2]) + 1, math.max(redis.call('PTTL', KEYS[1]), 0), 1, blockTtl }
end
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
local ttl = redis.call('PTTL', KEYS[1])
if n > tonumber(ARGV[2]) and tonumber(ARGV[3]) > 0 then
  redis.call('SET', KEYS[2], '1', 'PX', ARGV[3])
  return { n, ttl, 1, tonumber(ARGV[3]) }
end
return { n, ttl, 0, 0 }`;

@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly log = new Logger("Throttle");
  constructor(private readonly redis: RedisService) {}

  async increment(key: string, ttl: number, limit: number, blockDuration: number, throttlerName: string): Promise<ThrottlerStorageRecord> {
    const base = `se:thr:${throttlerName}:${key}`;
    try {
      const [hits, ttlMs, blocked, blockMs] = (await this.redis.client.eval(THROTTLE_LUA, 2, base, `${base}:block`, ttl, limit, blockDuration)) as number[];
      return { totalHits: hits!, timeToExpire: Math.ceil(ttlMs! / 1000), isBlocked: blocked === 1, timeToBlockExpire: Math.ceil(blockMs! / 1000) };
    } catch (e) {
      this.log.warn(`Rate limit store unavailable, allowing request: ${(e as Error).message}`);
      return { totalHits: 0, timeToExpire: Math.ceil(ttl / 1000), isBlocked: false, timeToBlockExpire: 0 };
    }
  }
}
