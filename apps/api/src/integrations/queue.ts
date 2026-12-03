import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { Queue, Worker, type ConnectionOptions } from "bullmq";
import { CONFIG, type AppConfig } from "../config.js";
import { DbService } from "../db/db.service.js";

export type WorkKind = "import" | "delivery" | "notify";
type Handler = (id: string, tenantId: string) => Promise<void>;

/** BullMQ wants plain connection options (and no per-request retry limit for its blocking calls). */
function connection(url: string): ConnectionOptions {
  const u = new URL(url);
  return {
    host: u.hostname, port: Number(u.port || 6379),
    username: u.username ? decodeURIComponent(u.username) : undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    db: u.pathname.length > 1 ? Number(u.pathname.slice(1)) : 0,
    tls: u.protocol === "rediss:" ? {} : undefined,
    maxRetriesPerRequest: null,
  };
}

const QUEUE: Record<WorkKind, string> = { import: "integration-imports", delivery: "integration-webhooks", notify: "notifications" };

/**
 * Schedules imports and webhook deliveries (FR-INT-06). The database row is the record of what
 * happened; a job only says "work on row X now". If Redis loses jobs, the sweeper finds rows
 * that are due and queues them again, and the row lock in each handler makes doubles harmless.
 */
@Injectable()
export class IntegrationQueue implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger("IntegrationQueue");
  private readonly queues = new Map<WorkKind, Queue>();
  private readonly workers: Worker[] = [];
  private readonly handlers = new Map<WorkKind, Handler>();
  private sweepTimer?: NodeJS.Timeout;
  private readonly conn: ConnectionOptions;

  constructor(@Inject(CONFIG) private readonly config: AppConfig, private readonly db: DbService) {
    this.conn = connection(config.redisUrl);
  }

  /** Services register their handler when they're constructed, before workers start. */
  register(kind: WorkKind, fn: Handler) {
    this.handlers.set(kind, fn);
  }

  private queue(kind: WorkKind): Queue {
    let q = this.queues.get(kind);
    if (!q) {
      q = new Queue(QUEUE[kind], { connection: this.conn, prefix: this.config.integrations.queuePrefix });
      q.on("error", (e) => this.log.warn(`${kind} queue: ${e.message}`));
      this.queues.set(kind, q);
    }
    return q;
  }

  /**
   * Queue work on a row. Never throws: if Redis is down, the row is still in the database and
   * the sweeper picks it up.
   */
  async add(kind: WorkKind, id: string, tenantId: string, opts: { delayMs?: number; attempt?: number | string } = {}) {
    try {
      await this.queue(kind).add(kind, { id, tenantId }, {
        jobId: `${kind}-${id}-${opts.attempt ?? 0}`, delay: Math.max(0, Math.round(opts.delayMs ?? 0)),
        removeOnComplete: true, removeOnFail: 1000, attempts: 1,
      });
    } catch (e) {
      this.log.warn(`Couldn't queue ${kind} ${id}: ${(e as Error).message}. The sweeper will retry it.`);
    }
  }

  onApplicationBootstrap() {
    const cfg = this.config.integrations;
    if (!cfg.workers) return;
    for (const kind of ["import", "delivery", "notify"] as WorkKind[]) {
      const w = new Worker(QUEUE[kind], async (job) => {
        const fn = this.handlers.get(kind);
        if (fn) await fn(job.data.id, job.data.tenantId);
      }, { connection: this.conn, prefix: cfg.queuePrefix, concurrency: 4, stalledInterval: 60_000 });
      w.on("failed", (job, e) => this.log.error(`${kind} ${job?.data?.id}: ${e.message}`));
      w.on("error", (e) => this.log.warn(`${kind} worker: ${e.message}`));
      this.workers.push(w);
    }
    if (cfg.sweepSeconds > 0) {
      this.sweepTimer = setInterval(() => void this.sweep(), cfg.sweepSeconds * 1000);
      this.sweepTimer.unref();
    }
  }

  /** Re-queues rows that are due but untouched for two minutes (lost jobs, restarts). */
  async sweep(staleSec = 120) {
    try {
      const rows = await this.db.prisma.$queryRaw<{ kind: string; id: string; tenant_id: string }[]>`
        SELECT kind, id, tenant_id FROM integration_due_work(${staleSec}::int, 100)`;
      for (const r of rows) await this.add(r.kind as WorkKind, r.id, r.tenant_id, { attempt: `sweep${Date.now()}` });
      return rows.length;
    } catch (e) {
      this.log.warn(`Sweep failed: ${(e as Error).message}`);
      return 0;
    }
  }

  async onModuleDestroy() {
    clearInterval(this.sweepTimer);
    await Promise.allSettled(this.workers.map((w) => w.close()));
    await Promise.allSettled([...this.queues.values()].map((q) => q.close()));
  }
}
