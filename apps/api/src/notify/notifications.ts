import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import type { Prisma, Tx } from "@smartexpiry/db";
import { correctionMessage, istDate, reminderMessage, renderTemplate, type NotificationKind } from "@smartexpiry/shared";
import { CONFIG, type AppConfig } from "../config.js";
import { RedisService } from "../common/infra.js";
import { DbService } from "../db/db.service.js";
import { IntegrationQueue } from "../integrations/queue.js";
import { ymd } from "../catalogue/common.js";
import { esc, MailSender, PushSender } from "./channels.js";
import { TemplateService } from "../reports/templates.js";

const DAY = 86_400_000;
const MAX_ATTEMPTS = 3;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

interface Outgoing {
  customerId: string;
  householdId: string | null;
  itemId: string | null;
  kind: NotificationKind;
  title: string;
  body: string;
  data: Record<string, string>;
  /** Phone notifications for this message (the member's per-household switch). */
  push: boolean;
}

/**
 * Sends reminders when they're due and records every message per channel (FR-REM-04..06, UC-07).
 * The in-app row is written at once and is the customer's inbox; push and email rows are queued and
 * delivered by a BullMQ job whose id is the notification id, so a message is never delivered twice.
 */
@Injectable()
export class NotificationService implements OnModuleInit {
  private readonly log = new Logger("Notifications");

  constructor(
    private readonly db: DbService,
    private readonly redis: RedisService,
    private readonly queue: IntegrationQueue,
    private readonly push: PushSender,
    private readonly mail: MailSender,
    private readonly templates: TemplateService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit() {
    this.queue.register("notify", (id) => this.deliver(id).then(() => undefined));
  }

  /* -------------------------------------------------------------- due reminders */

  /** Sends what's due. Returns the counts, for the worker log and tests. */
  async sendDue(now = new Date(), limit = 300): Promise<{ sent: number; skipped: number; messages: number }> {
    const source = await this.templates.source();
    const out = await this.db.as({ worker: true }, async (tx) => {
      const due = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM reminders WHERE status = 'PENDING' AND due_at <= ${now} ORDER BY due_at LIMIT ${limit} FOR UPDATE SKIP LOCKED`;
      if (!due.length) return { sent: 0, skipped: 0, queued: [] as string[], messages: 0 };
      const rows = await tx.reminder.findMany({
        where: { id: { in: due.map((d) => d.id) } },
        include: { item: { select: { id: true, name: true, status: true, expiryDate: true, householdId: true } } },
      });
      const pairs = rows.map((r) => ({ householdId: r.householdId, customerId: r.customerId }));
      const members = await tx.householdMember.findMany({ where: { OR: pairs }, select: { householdId: true, customerId: true, notifyPush: true, dailyDigest: true } });
      const member = (h: string, c: string) => members.find((m) => m.householdId === h && m.customerId === c);
      const customers = new Map((await tx.customer.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.customerId))] } }, select: { id: true, locale: true } })).map((c) => [c.id, c]));

      // The second guard (FR-REM-04): used, thrown away, redated or left the household since it was planned.
      const skip = (r: (typeof rows)[number]): string | null =>
        r.item.status !== "ACTIVE" ? `item_${r.item.status.toLowerCase()}`
          : ymd(r.item.expiryDate) !== ymd(r.expiryDate) ? "expiry_changed"
            : !member(r.householdId, r.customerId) ? "left_household" : null;
      const skipped = rows.filter((r) => skip(r));
      for (const r of skipped) await tx.reminder.update({ where: { id: r.id }, data: { status: "SKIPPED", statusReason: skip(r) } });
      const live = rows.filter((r) => !skip(r));

      // One message per reminder, except members who chose a daily digest: one per customer (FR-REM-05).
      const today = istDate(now);
      const groups = new Map<string, typeof live>();
      for (const r of live) {
        const k = member(r.householdId, r.customerId)!.dailyDigest ? `digest:${r.customerId}` : `one:${r.id}`;
        groups.set(k, [...(groups.get(k) ?? []), r]);
      }
      // The same item twice for one person (a snooze landing with a scheduled reminder) is one line.
      const queued: string[] = [];
      for (const group of groups.values()) {
        const byItem = new Map(group.map((r) => [r.itemId, r]));
        const lines = [...byItem.values()].map((r) => ({ name: r.item.name, daysLeft: daysBetween(today, ymd(r.item.expiryDate)!) }));
        const first = group[0]!;
        const locale = customers.get(first.customerId)?.locale ?? "en-IN";
        const msg = reminderMessage(locale, lines, source);
        const single = byItem.size === 1;
        const ids = await this.record(tx, {
          customerId: first.customerId, householdId: single ? first.householdId : null, itemId: single ? first.itemId : null,
          kind: single ? "REMINDER" : "DIGEST", title: msg.title, body: msg.body,
          data: { type: single ? "reminder" : "digest", ...(single ? { itemId: first.itemId } : {}), reminderIds: group.map((r) => r.id).join(",") },
          push: group.some((r) => member(r.householdId, r.customerId)!.notifyPush),
        }, now);
        await tx.reminder.updateMany({ where: { id: { in: group.map((r) => r.id) } }, data: { status: "SENT", sentAt: now, notificationId: ids.inApp } });
        queued.push(...ids.queued);
      }
      return { sent: live.length, skipped: skipped.length, queued, messages: groups.size };
    }, { timeout: 60_000 });
    for (const id of out.queued) await this.queue.add("notify", id, "");
    return { sent: out.sent, skipped: out.skipped, messages: out.messages };
  }

  /**
   * Writes one message: the in-app row (sent: it is the inbox), plus a push row and an email row,
   * queued or marked suppressed with the reason. Returns the ids to deliver after commit.
   */
  private async record(tx: Tx, m: Outgoing, now: Date): Promise<{ inApp: string; queued: string[] }> {
    const groupId = randomUUID();
    const c = await tx.customer.findUnique({ where: { id: m.customerId }, select: { email: true, emailVerifiedAt: true, emailReminders: true } });
    const devices = await tx.deviceToken.count({ where: { customerId: m.customerId, disabledAt: null, ...(this.push.tokenProvider === "ANY" ? {} : { provider: this.push.tokenProvider }) } });
    const base = { groupId, customerId: m.customerId, householdId: m.householdId, itemId: m.itemId, kind: m.kind, title: m.title, body: m.body, data: m.data as Prisma.InputJsonValue, createdAt: now };
    const inApp = randomUUID();
    await tx.notification.create({ data: { ...base, id: inApp, channel: "IN_APP", provider: "inbox", status: "SENT", sentAt: now } });
    const queued: string[] = [];
    const pushId = randomUUID();
    const pushOff = !m.push ? "Phone notifications are off for this household" : devices === 0 ? "No phone signed in with notifications on" : null;
    await tx.notification.create({ data: { ...base, id: pushId, channel: "PUSH", provider: this.push.name, status: pushOff ? "SUPPRESSED" : "QUEUED", error: pushOff } });
    if (!pushOff) queued.push(pushId);
    if (c?.emailReminders && c.emailVerifiedAt && c.email && m.kind !== "TEST") {
      const emailId = randomUUID();
      await tx.notification.create({ data: { ...base, id: emailId, channel: "EMAIL", provider: this.mail.name, status: "QUEUED" } });
      queued.push(emailId);
    }
    return { inApp, queued };
  }

  /** Composes and records messages for other events (UC-08 corrections, invites) and queues delivery. */
  async notify(messages: Outgoing[], now = new Date()) {
    if (!messages.length) return;
    const queued = await this.db.as({ worker: true }, async (tx) => {
      const ids: string[] = [];
      for (const m of messages) ids.push(...(await this.record(tx, m, now)).queued);
      return ids;
    });
    for (const id of queued) await this.queue.add("notify", id, "");
  }

  /* -------------------------------------------------------------- delivery */

  /** Delivers one queued push or email. Safe to call twice: a Redis lock and the QUEUED check stop doubles. */
  async deliver(id: string): Promise<"sent" | "failed" | "retry" | "noop"> {
    const lock = `notify:lock:${id}`;
    if (!(await this.redis.client.set(lock, "1", "EX", 120, "NX"))) return "noop";
    try {
      const n = await this.db.as({ worker: true }, (tx) => tx.notification.findUnique({
        where: { id }, include: { customer: { select: { email: true, emailVerifiedAt: true, devices: { where: { disabledAt: null } } } } },
      }));
      if (!n || n.status !== "QUEUED") return "noop";
      const attempt = n.attempts + 1;
      let result: { ok: boolean; providerMsgId?: string; error?: string; delivered?: boolean; badTokens?: string[] };
      try {
        if (n.channel === "PUSH") {
          const tokens = n.customer.devices.filter((d) => this.push.tokenProvider === "ANY" || d.provider === this.push.tokenProvider).map((d) => d.token);
          if (!tokens.length) result = { ok: false, error: "No phone signed in with notifications on" };
          else {
            const data: Record<string, string> = { notificationId: id, groupId: n.groupId, ...Object.fromEntries(Object.entries(n.data as Record<string, unknown>).map(([k, v]) => [k, String(v)])) };
            const res = await this.push.send(tokens, { title: n.title, body: n.body, data });
            const ok = res.filter((r) => r.ok);
            result = {
              ok: ok.length > 0, providerMsgId: ok.map((r) => r.id).filter(Boolean).join(",").slice(0, 200) || undefined,
              error: ok.length ? undefined : (res[0]?.error ?? "Push failed"), delivered: this.push.deliveredOnSend,
              badTokens: res.filter((r) => r.invalidToken).map((r) => r.token),
            };
          }
        } else if (n.channel === "EMAIL") {
          if (!n.customer.email || !n.customer.emailVerifiedAt) result = { ok: false, error: "No verified email" };
          else {
            const r = await this.mail.send({ to: n.customer.email, subject: n.title, text: `${n.body}\n\nOpen the SmartExpiry app to update it.\n\nYou get these because you turned on email reminders in the app (Account → Reminders).`,
              html: `<p style="font-size:16px"><b>${esc(n.title)}</b></p><p>${esc(n.body)}</p><p style="color:#64748b;font-size:12px">You get these because you turned on email reminders in the SmartExpiry app (Account → Reminders).</p>` });
            result = { ok: true, providerMsgId: r.id, delivered: this.mail.name === "console" };
          }
        } else return "noop";
      } catch (e) {
        result = { ok: false, error: (e as Error).message };
      }

      const final = result.ok || attempt >= MAX_ATTEMPTS || result.error === "No phone signed in with notifications on" || result.error === "No verified email";
      const now = new Date();
      await this.db.as({ worker: true }, async (tx) => {
        await tx.notification.update({
          where: { id },
          data: result.ok
            ? { status: result.delivered ? "DELIVERED" : "SENT", sentAt: now, deliveredAt: result.delivered ? now : null, providerMsgId: result.providerMsgId ?? null, attempts: attempt, error: null }
            : { status: final ? "FAILED" : "QUEUED", attempts: attempt, error: (result.error ?? "failed").slice(0, 300) },
        });
        if (result.badTokens?.length) await tx.deviceToken.updateMany({ where: { token: { in: result.badTokens } }, data: { disabledAt: now } });
      });
      if (!result.ok && !final) await this.queue.add("notify", id, "", { delayMs: 30_000 * 2 ** (attempt - 1) * this.config.integrations.retryScale, attempt });
      if (!result.ok && final) this.log.warn(`${n.channel} ${id} failed: ${result.error}`);
      return result.ok ? "sent" : final ? "failed" : "retry";
    } finally {
      await this.redis.client.del(lock);
    }
  }

  /** Re-queues push and email rows stuck in QUEUED (lost jobs, a restart). */
  async redispatch(now = new Date(), staleSec = 120): Promise<number> {
    const rows = await this.db.as({ worker: true }, (tx) => tx.notification.findMany({
      where: { status: "QUEUED", createdAt: { lt: new Date(now.getTime() - staleSec * 1000) } }, select: { id: true, attempts: true }, take: 200,
    }));
    for (const r of rows) await this.queue.add("notify", r.id, "", { attempt: `re${now.getTime()}` });
    return rows.length;
  }

  /** Expo confirms delivery later: turns SENT into DELIVERED or FAILED, and retires dead tokens. */
  async checkReceipts(now = new Date()): Promise<number> {
    if (!this.push.receipts) return 0;
    const rows = await this.db.as({ worker: true }, (tx) => tx.notification.findMany({
      where: { channel: "PUSH", status: "SENT", provider: this.push.name, providerMsgId: { not: null }, sentAt: { lt: new Date(now.getTime() - 15 * 60_000), gt: new Date(now.getTime() - DAY) } },
      select: { id: true, providerMsgId: true, customerId: true }, take: 300,
    }));
    if (!rows.length) return 0;
    const ids = rows.flatMap((r) => r.providerMsgId!.split(","));
    const receipts = await this.push.receipts(ids);
    await this.db.as({ worker: true }, async (tx) => {
      for (const r of rows) {
        const rs = r.providerMsgId!.split(",").map((i) => receipts[i]).filter(Boolean);
        if (!rs.length) continue;
        const ok = rs.some((x) => x!.ok);
        await tx.notification.update({ where: { id: r.id }, data: ok ? { status: "DELIVERED", deliveredAt: now } : { status: "FAILED", error: (rs[0]!.error ?? "Not delivered").slice(0, 300) } });
        if (rs.some((x) => x!.invalidToken)) {
          await tx.deviceToken.updateMany({ where: { customerId: r.customerId, provider: "EXPO", disabledAt: null, lastSeenAt: { lt: new Date(now.getTime() - DAY) } }, data: { disabledAt: now } });
        }
      }
    });
    return rows.length;
  }

  /* -------------------------------------------------------------- other events */

  /** UC-08: a shop corrected a batch's date; members of households holding it hear about it. */
  async batchCorrected(tenantId: string, batchId: string, newDate: string, now = new Date()) {
    const source = await this.templates.source();
    const messages = await this.db.as({ worker: true, platform: true }, async (tx) => {
      const items = await tx.householdItem.findMany({
        where: { batchId, tenantId, status: "ACTIVE", expirySource: "RETAILER_BATCH", expiryDate: new Date(`${newDate}T00:00:00Z`) },
        select: { id: true, name: true, householdId: true },
      });
      if (!items.length) return [];
      const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { legalName: true } });
      const shop = tenant?.legalName ?? "The shop";
      const members = await tx.householdMember.findMany({
        where: { householdId: { in: [...new Set(items.map((i) => i.householdId))] } },
        select: { householdId: true, customerId: true, notifyPush: true, customer: { select: { locale: true } } },
      });
      return items.flatMap((i) => members.filter((m) => m.householdId === i.householdId).map((m) => {
        const msg = correctionMessage(m.customer.locale, i.name, shop, newDate, source);
        return { customerId: m.customerId, householdId: i.householdId, itemId: i.id, kind: "EXPIRY_CORRECTED" as const, title: msg.title, body: msg.body, data: { type: "correction", itemId: i.id }, push: m.notifyPush };
      }));
    });
    await this.notify(messages, now);
    return messages.length;
  }

  /** An invite to someone who already uses the app shows up in their inbox (and on their phone). */
  async inviteSent(mobile: string, inviter: string, household: string) {
    const customer = await this.db.as({ worker: true }, (tx) => tx.customer.findUnique({ where: { mobile }, select: { id: true, locale: true } }));
    if (!customer) return;
    const msg = renderTemplate((await this.templates.source())("household.invite", customer.locale), { inviter, household });
    await this.notify([{ customerId: customer.id, householdId: null, itemId: null, kind: "INVITE", ...msg, data: { type: "invite" }, push: true }]);
  }

  /** A test message to the customer's own phone, from Account → Reminders. */
  async test(customerId: string) {
    const c = await this.db.as({ worker: true }, (tx) => tx.customer.findUnique({ where: { id: customerId }, select: { locale: true } }));
    const msg = renderTemplate((await this.templates.source())("test", c?.locale ?? "en-IN"), {});
    await this.notify([{ customerId, householdId: null, itemId: null, kind: "TEST", ...msg, data: { type: "test" }, push: true }]);
  }
}
