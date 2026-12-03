import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { ROLE_PERMISSIONS, clockMinutes, istDate, type StaffRole } from "@smartexpiry/shared";
import { CONFIG, type AppConfig } from "../config.js";
import { DbService } from "../db/db.service.js";
import { AlertsService } from "../inventory/alerts.js";
import { esc, MailSender } from "./channels.js";
import { NotificationService } from "./notifications.js";
import { ReminderPlanner } from "./planner.js";

/**
 * Transactional outbox relay (design §7): events written with the business change are handled
 * here and marked published. Handlers must be safe to run twice (a crash between handling and
 * marking replays the event).
 */
@Injectable()
export class OutboxRelay {
  private readonly log = new Logger("Outbox");
  constructor(private readonly db: DbService, private readonly notifications: NotificationService) {}

  async run(limit = 100): Promise<number> {
    const events = await this.db.as({ platform: true }, (tx) => tx.$queryRaw<{ id: bigint; tenant_id: string | null; topic: string; payload: Record<string, unknown> }[]>`
      SELECT id, tenant_id, topic, payload FROM outbox WHERE published_at IS NULL ORDER BY id LIMIT ${limit}`);
    for (const e of events) {
      try {
        if (e.topic === "batch.expiry_corrected" && e.tenant_id) {
          await this.notifications.batchCorrected(e.tenant_id, String(e.payload.batchId), String(e.payload.to));
        }
        // Other topics (sale.completed, alert.raised, po.submitted, ...) have no consumer yet; they're
        // marked published so the table doesn't grow without bound. Webhooks have their own queue.
        await this.db.as({ platform: true }, (tx) => tx.$executeRaw`UPDATE outbox SET published_at = now() WHERE id = ${e.id} AND published_at IS NULL`);
      } catch (err) {
        this.log.error(`event ${e.id} (${e.topic}): ${(err as Error).message}`);
        return events.indexOf(e);
      }
    }
    return events.length;
  }
}

const ALERT_ROLES = (Object.keys(ROLE_PERMISSIONS) as StaffRole[]).filter((r) => ROLE_PERMISSIONS[r].includes("alerts.read"));
const TYPE_LABEL: Record<string, string> = { EXPIRED_ON_HAND: "Expired stock on the shelf", NEAR_EXPIRY: "Near expiry", LOW_STOCK: "Low stock" };

/** Once a day, each staff member who handles alerts gets one email with what's open in their stores. */
@Injectable()
export class StaffDigest {
  private readonly log = new Logger("StaffDigest");
  private doneFor: string | null = null;
  constructor(private readonly db: DbService, private readonly mail: MailSender, @Inject(CONFIG) private readonly config: AppConfig) {}

  /** Runs after the digest time (India) once per day; returns emails sent. */
  async maybeRun(now = new Date()): Promise<number> {
    const day = istDate(now);
    const local = new Date(now.getTime() + 330 * 60_000);
    if (this.doneFor === day || local.getUTCHours() * 60 + local.getUTCMinutes() < (clockMinutes(this.config.notify.staffDigestAt) ?? 480)) return 0;
    const n = await this.run(now);
    this.doneFor = day;
    return n;
  }

  async run(now = new Date()): Promise<number> {
    const day = istDate(now);
    const tenants = await this.db.as({ platform: true }, (tx) => tx.tenant.findMany({ where: { status: { in: ["ACTIVE", "PAST_DUE"] } }, select: { id: true, legalName: true } }));
    let sent = 0;
    for (const t of tenants) {
      const out = await this.db.as({ tenantId: t.id, worker: true }, async (tx) => {
        const roles = await tx.userRole.findMany({
          where: { tenantId: t.id, role: { in: ALERT_ROLES } },
          include: { user: { select: { id: true, name: true, email: true, emailVerifiedAt: true, isActive: true } } },
        });
        const open = await tx.alert.findMany({ where: { tenantId: t.id, status: "OPEN" }, orderBy: { createdAt: "desc" } });
        if (!open.length) return [];
        const storeNames = new Map((await tx.store.findMany({ select: { id: true, name: true } })).map((st) => [st.id, st.name]));
        const alerts = open.map((a) => ({ ...a, store: a.storeId ? { name: storeNames.get(a.storeId) ?? "" } : null }));
        const users = new Map<string, { user: (typeof roles)[number]["user"]; stores: Set<string> | null }>();
        for (const r of roles) {
          if (!r.user.isActive || !r.user.email || !r.user.emailVerifiedAt) continue;
          const u = users.get(r.userId) ?? { user: r.user, stores: new Set<string>() };
          if (!r.storeId) u.stores = null; else u.stores?.add(r.storeId);
          users.set(r.userId, u);
        }
        const mails: { to: string; subject: string; text: string; html: string }[] = [];
        for (const { user, stores } of users.values()) {
          const mine = alerts.filter((a) => stores === null || (a.storeId && stores.has(a.storeId)));
          if (!mine.length) continue;
          const claimed = await tx.$executeRaw`INSERT INTO staff_digests (user_id, day, alerts) VALUES (${user.id}::uuid, ${day}::date, ${mine.length}) ON CONFLICT DO NOTHING`;
          if (!claimed) continue;
          const byType = Object.entries(TYPE_LABEL).map(([k, label]) => [label, mine.filter((a) => a.type === k)] as const).filter(([, l]) => l.length);
          const link = `${this.config.notify.webUrl}/retail/alerts`;
          const subject = `${mine.length} open stock ${mine.length === 1 ? "alert" : "alerts"} at ${t.legalName}`;
          const text = [`Good morning ${user.name},`, "", ...byType.flatMap(([label, l]) => [`${label}: ${l.length}`, ...l.slice(0, 5).map((a) => `  - ${a.title}${a.store ? ` (${a.store.name})` : ""}`), ""]), `Review them: ${link}`].join("\n");
          const html = `<p>Good morning ${esc(user.name)},</p>${byType.map(([label, l]) => `<p><b>${esc(label)}: ${l.length}</b></p><ul>${l.slice(0, 5).map((a) => `<li>${esc(a.title)}${a.store ? ` (${esc(a.store.name)})` : ""}</li>`).join("")}</ul>`).join("")}<p><a href="${esc(link)}">Review them in SmartExpiry</a></p>`;
          mails.push({ to: user.email!, subject, text, html });
        }
        return mails;
      });
      for (const m of out) {
        try { await this.mail.send(m); sent++; } catch (e) { this.log.warn(`digest to ${m.to.slice(0, 3)}…: ${(e as Error).message}`); }
      }
    }
    return sent;
  }
}

/**
 * The worker loop: plan reminders, send what's due, relay the outbox, re-queue lost deliveries, read
 * push receipts, scan stock alerts, and send the staff digest. Runs in the API process by default, or
 * on its own with `node dist/worker.js` and WORKERS=off on the API.
 */
@Injectable()
export class WorkerLoop implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger("Worker");
  private timer: NodeJS.Timeout | null = null;
  private alertTimer: NodeJS.Timeout | null = null;
  private running = false;
  private ticks = 0;

  constructor(
    private readonly planner: ReminderPlanner,
    private readonly notifications: NotificationService,
    private readonly relay: OutboxRelay,
    private readonly digest: StaffDigest,
    private readonly alerts: AlertsService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap() {
    if (!this.config.workers) return;
    const every = this.config.notify.tickSeconds;
    if (every > 0) {
      this.timer = setInterval(() => void this.tick(), every * 1000);
      this.timer.unref();
      setTimeout(() => void this.tick(), 5_000).unref();
    }
    if (this.config.alertScanMinutes > 0) {
      this.alertTimer = setInterval(() => void this.alerts.scanAll().catch((e) => this.log.error(e)), this.config.alertScanMinutes * 60_000);
      this.alertTimer.unref();
    }
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    if (this.alertTimer) clearInterval(this.alertTimer);
  }

  async tick(now = new Date()) {
    if (this.running) return;
    this.running = true;
    this.ticks++;
    const step = async (name: string, fn: () => Promise<unknown>) => {
      try { await fn(); } catch (e) { this.log.error(`${name}: ${(e as Error).message}`); }
    };
    try {
      await step("plan", () => this.planner.sweep(now));
      await step("send", () => this.notifications.sendDue(now));
      await step("outbox", () => this.relay.run());
      if (this.ticks % 4 === 0) await step("redispatch", () => this.notifications.redispatch(now));
      if (this.ticks % 20 === 0) await step("receipts", () => this.notifications.checkReceipts(now));
      await step("digest", () => this.digest.maybeRun(now));
    } finally {
      this.running = false;
    }
  }
}
