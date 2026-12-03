import { Injectable, Logger } from "@nestjs/common";
import { istDate, planMemberReminders, type ReminderRule } from "@smartexpiry/shared";
import type { Tx } from "@smartexpiry/db";
import { DbService } from "../db/db.service.js";
import { ymd } from "../catalogue/common.js";

/**
 * Turns items into reminders (FR-REM-01..04). Database triggers mark an item "dirty" whenever
 * something that matters changes (status, expiry date, the household's members or their settings)
 * and cancel its pending reminders in that same transaction. The planner then works out what
 * each member should get and upserts by the deterministic key, so running it twice changes nothing.
 */
/**
 * Runs `fn` with the worker's row-level access inside the caller's own transaction (so a change and
 * its reminders commit together), then puts the previous setting back.
 */
export async function asWorker<T>(tx: Tx, fn: () => Promise<T>): Promise<T> {
  const [prev] = await tx.$queryRaw<{ v: string }[]>`SELECT coalesce(current_setting('app.worker', true), 'off') AS v`;
  await tx.$queryRaw`SELECT set_config('app.worker', 'on', true)`;
  try {
    return await fn();
  } finally {
    await tx.$queryRaw`SELECT set_config('app.worker', ${prev?.v === "on" ? "on" : "off"}, true)`;
  }
}

@Injectable()
export class ReminderPlanner {
  private readonly log = new Logger("Reminders");
  private cache: { at: number; version: number; rules: ReminderRule[] } | null = null;

  constructor(private readonly db: DbService) {}

  /** The rules in force: the highest published version. */
  async rules(tx: Tx): Promise<{ version: number; rules: ReminderRule[] }> {
    if (this.cache && Date.now() - this.cache.at < 60_000) return this.cache;
    const rows = await tx.$queryRaw<{ version: number; label: string; min_shelf_hrs: number; max_shelf_hrs: number | null; offsets_hrs: number[] }[]>`
      SELECT version, label, min_shelf_hrs, max_shelf_hrs, offsets_hrs FROM reminder_rules
      WHERE version = (SELECT max(version) FROM reminder_rules) ORDER BY min_shelf_hrs`;
    const version = rows[0]?.version ?? 0;
    const rules = rows.map((r) => ({ version: r.version, label: r.label, minShelfHrs: r.min_shelf_hrs, maxShelfHrs: r.max_shelf_hrs, offsetsHrs: r.offsets_hrs }));
    this.cache = { at: Date.now(), version, rules };
    return this.cache;
  }

  forgetRules() { this.cache = null; }

  /**
   * Plans the items this transaction marked, before it commits: an expiry change cancels the old
   * reminders and creates the new ones in one transaction (FR-REM-03). Call it at the end of any
   * request that changes household items, members or reminder settings.
   */
  async planOwn(tx: Tx, now = new Date()): Promise<number> {
    return asWorker(tx, async () => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM household_items
        WHERE reminders_dirty AND xmin::text = (pg_current_xact_id()::text::bigint % 4294967296)::text`;
      if (rows.length) await this.plan(tx, rows.map((r) => r.id), now);
      return rows.length;
    });
  }

  /** Worker: anything still marked (paths that didn't plan, a new rule version). */
  async sweep(now = new Date(), limit = 200): Promise<number> {
    return this.db.as({ worker: true }, async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM household_items WHERE reminders_dirty ORDER BY id LIMIT ${limit} FOR UPDATE SKIP LOCKED`;
      if (rows.length) await this.plan(tx, rows.map((r) => r.id), now);
      return rows.length;
    }, { timeout: 60_000 });
  }

  /** Sweeps until nothing is left (tests, and after publishing rules). */
  async sweepAll(now = new Date()): Promise<number> {
    let total = 0;
    for (;;) {
      const n = await this.sweep(now);
      total += n;
      if (n < 200) return total;
    }
  }

  private async plan(tx: Tx, ids: string[], now: Date) {
    const { rules } = await this.rules(tx);
    const items = await tx.householdItem.findMany({
      where: { id: { in: ids } }, select: { id: true, householdId: true, status: true, expiryDate: true, purchasedAt: true },
    });
    const households = [...new Set(items.map((i) => i.householdId))];
    const members = await tx.householdMember.findMany({
      where: { householdId: { in: households } },
      select: { householdId: true, customerId: true, remindDays: true, customer: { select: { remindAt: true, quietStart: true, quietEnd: true } } },
    });
    const existing = await tx.reminder.findMany({
      where: { itemId: { in: ids }, status: { in: ["PENDING", "SENT"] } },
      select: { id: true, itemId: true, customerId: true, dedupeKey: true, status: true, kind: true, expiryDate: true },
    });

    let created = 0, cancelled = 0;
    for (const item of items) {
      const expiry = ymd(item.expiryDate);
      const mine = existing.filter((e) => e.itemId === item.id);
      const wanted = new Map<string, { customerId: string; dueAt: Date; kind: string; ruleVersion: number | null; daysBefore: number }>();
      const memberIds = new Set<string>();
      if (item.status === "ACTIVE" && expiry) {
        for (const m of members.filter((x) => x.householdId === item.householdId)) {
          memberIds.add(m.customerId);
          const alreadySent = mine.some((e) => e.customerId === m.customerId && e.status === "SENT" && e.kind !== "SNOOZE" && ymd(e.expiryDate) === expiry);
          const plan = planMemberReminders({
            itemId: item.id, customerId: m.customerId, purchasedOn: istDate(item.purchasedAt), expiry,
            prefs: { remindAt: m.customer.remindAt, quietStart: m.customer.quietStart, quietEnd: m.customer.quietEnd, customDays: m.remindDays },
            rules, now, alreadySent,
          });
          for (const p of plan) wanted.set(p.dedupeKey, { customerId: m.customerId, dueAt: p.dueAt, kind: p.kind, ruleVersion: p.ruleVersion, daysBefore: p.daysBefore });
        }
      }
      // Whatever is pending and no longer wanted goes. A snooze stays while its member still lives there.
      const stale = mine.filter((e) => e.status === "PENDING" && !wanted.has(e.dedupeKey) && !(e.kind === "SNOOZE" && memberIds.has(e.customerId)));
      if (stale.length) {
        const r = await tx.reminder.updateMany({ where: { id: { in: stale.map((e) => e.id) }, status: "PENDING" }, data: { status: "CANCELLED", statusReason: "replanned" } });
        cancelled += r.count;
      }
      for (const [key, w] of wanted) {
        // A key seen before keeps its row: still pending (time may move), or cancelled and now wanted again
        // (the item was restored). One that was sent or skipped is never sent twice.
        created += await tx.$executeRaw`
          INSERT INTO reminders (id, item_id, household_id, customer_id, kind, dedupe_key, rule_version, days_before, expiry_date, due_at, status, created_at)
          VALUES (gen_random_uuid(), ${item.id}::uuid, ${item.householdId}::uuid, ${w.customerId}::uuid, ${w.kind}, ${key}, ${w.ruleVersion}, ${w.daysBefore},
                  ${expiry}::date, ${w.dueAt}, 'PENDING', now())
          ON CONFLICT (dedupe_key) DO UPDATE SET due_at = EXCLUDED.due_at, status = 'PENDING', status_reason = NULL
          WHERE reminders.status IN ('PENDING', 'CANCELLED')`;
      }
    }
    await tx.$executeRaw`UPDATE household_items SET reminders_dirty = false WHERE id = ANY(${ids}::uuid[])`;
    if (created || cancelled) this.log.debug?.(`planned ${items.length} items: ${created} upserted, ${cancelled} cancelled`);
  }
}
