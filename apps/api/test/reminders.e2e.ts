/**
 * Phase 9: reminder engine and notifications. Planning when items change (in the same transaction),
 * dedupe, cancel and revive, member and customer settings, quiet hours, sending with the second guard,
 * daily digests, push devices and delivery, opened/read, snooze, email verification and email
 * reminders, versioned rules, batch corrections through the outbox, invites, the staff digest, the
 * admin log, and isolation between customers.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_REMINDER_RULES, istInstant } from "@smartexpiry/shared";
import { LOGINS, startHarness, type Harness, type Session } from "./harness.js";
import { addDays, todayIst } from "../src/catalogue/common.js";
import { DbService } from "../src/db/db.service.js";
import { ReminderPlanner } from "../src/notify/planner.js";
import { NotificationService } from "../src/notify/notifications.js";
import { OutboxRelay, StaffDigest } from "../src/notify/worker.js";
import { ConsoleMail, MailSender } from "../src/notify/channels.js";
import { AlertsService } from "../src/inventory/alerts.js";

type Shopper = Session & { refreshToken: string };
let h: Harness;
let priya: Shopper, arjun: Shopper, rahul: Shopper;
let ananya: Session, vikram: Session;
let db: DbService, planner: ReminderPlanner, notifications: NotificationService, mail: ConsoleMail;
let menonHome: string, priyaId: string, arjunId: string, rahulId: string;
let paneer: string;
const MOBILE = { priya: "+919845012345", arjun: "+919845012346", rahul: "+919845098765" };
const today = todayIst();

const asWorker = <T>(fn: (tx: any) => Promise<T>) => db.as({ worker: true }, fn as any) as Promise<T>;
const remindersOf = (itemId: string, where: object = {}) =>
  asWorker((tx) => tx.reminder.findMany({ where: { itemId, ...where }, orderBy: [{ customerId: "asc" }, { dueAt: "asc" }] })) as Promise<any[]>;
const pendingFor = async (itemId: string, customerId: string) => (await remindersOf(itemId, { customerId, status: "PENDING" })).filter((r) => r.kind !== "SNOOZE");
const iso = (d: Date) => new Date(d).toISOString();

async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (ok(v) || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
}

beforeAll(async () => {
  h = await startHarness();
  [priya, arjun, rahul] = await Promise.all([h.shopper(MOBILE.priya), h.shopper(MOBILE.arjun), h.shopper(MOBILE.rahul)]);
  [ananya, vikram] = await Promise.all([h.login(LOGINS.superAdmin), h.login(LOGINS.freshAdmin)]);
  db = h.app.get(DbService);
  planner = h.app.get(ReminderPlanner);
  notifications = h.app.get(NotificationService);
  mail = h.app.get(MailSender) as ConsoleMail;
  menonHome = priya.me.customer.householdId;
  const ids = await asWorker((tx) => tx.customer.findMany({ where: { mobile: { in: Object.values(MOBILE) } }, select: { id: true, mobile: true } })) as { id: string; mobile: string }[];
  const by = (m: string) => ids.find((c) => c.mobile === m)!.id;
  [priyaId, arjunId, rahulId] = [by(MOBILE.priya), by(MOBILE.arjun), by(MOBILE.rahul)];
  // The seed marks every dated item; the worker would plan them on its first tick.
  await planner.sweepAll();
});
afterAll(async () => { await h.close(); });

describe("planning (FR-REM-01..03)", () => {
  it("plans each member's reminders when an item is added, before the request returns", async () => {
    const exp = addDays(today, 10);
    const r = await priya.post("/me/items", { name: "Paneer 200 g", storage: "FRIDGE", expiryDate: exp, expirySource: "MANUAL" });
    expect(r.status).toBe(201);
    paneer = r.body.id;
    // Bought today, 10 days on the shelf: the 8–30 day rule, 3 days and 1 day before, at each member's time.
    const mine = await pendingFor(paneer, priyaId);
    expect(mine.map((x) => iso(x.dueAt))).toEqual([iso(istInstant(addDays(exp, -3), "08:30")), iso(istInstant(addDays(exp, -1), "08:30"))]);
    expect(mine.map((x) => x.daysBefore)).toEqual([3, 1]);
    expect(mine[0].ruleVersion).toBe(1);
    const theirs = await pendingFor(paneer, arjunId);
    // Arjun chose "1 day before" in this home, at his default 09:00.
    expect(theirs.map((x) => iso(x.dueAt))).toEqual([iso(istInstant(addDays(exp, -1), "09:00"))]);
    const [row] = await asWorker((tx) => tx.$queryRaw`SELECT reminders_dirty FROM household_items WHERE id = ${paneer}::uuid`) as any[];
    expect(row.reminders_dirty).toBe(false);
    // The item and the "upcoming" list show them.
    expect((await priya.get(`/me/items/${paneer}`)).body.myReminders).toHaveLength(2);
    expect((await priya.get("/me/reminders")).body.filter((x: any) => x.itemId === paneer)).toHaveLength(2);
  });

  it("never duplicates: planning again changes nothing (FR-REM-02)", async () => {
    const before = await remindersOf(paneer);
    await asWorker((tx) => tx.$executeRaw`UPDATE household_items SET reminders_dirty = true WHERE id = ${paneer}::uuid`);
    await planner.sweepAll();
    const after = await remindersOf(paneer);
    expect(after.map((r) => [r.id, r.status, iso(r.dueAt)])).toEqual(before.map((r) => [r.id, r.status, iso(r.dueAt)]));
    expect(new Set(after.map((r) => r.dedupeKey)).size).toBe(after.length);
  });

  it("an expiry change cancels the old reminders and creates the new ones in one transaction (FR-REM-03)", async () => {
    const exp = addDays(today, 20);
    expect((await priya.put(`/me/items/${paneer}/expiry`, { date: exp, source: "MANUAL", reason: "Read the pack again" })).status).toBe(200);
    const all = await remindersOf(paneer, { customerId: priyaId });
    expect(all.filter((r) => r.status === "CANCELLED")).toHaveLength(2);
    expect((await pendingFor(paneer, priyaId)).map((x) => iso(x.dueAt))).toEqual([iso(istInstant(addDays(exp, -3), "08:30")), iso(istInstant(addDays(exp, -1), "08:30"))]);
    expect(await pendingFor(paneer, arjunId)).toHaveLength(1);
  });

  it("follows a member's own days for that household, and back to the suggested schedule", async () => {
    const exp = addDays(today, 20);
    const r = await priya.patch(`/me/households/${menonHome}/me`, { remindDays: [5] });
    expect(r.body.remindDays).toEqual([5]);
    expect((await pendingFor(paneer, priyaId)).map((x) => iso(x.dueAt))).toEqual([iso(istInstant(addDays(exp, -5), "08:30"))]);
    expect(await pendingFor(paneer, arjunId)).toHaveLength(1); // Arjun's own settings are untouched
    await priya.patch(`/me/households/${menonHome}/me`, { remindDays: [] });
    expect((await pendingFor(paneer, priyaId)).map((x) => x.daysBefore)).toEqual([3, 1]);
  });

  it("moves reminders to a new time and out of quiet hours", async () => {
    const exp = addDays(today, 20);
    const bad = await priya.patch("/me/preferences", { quietStart: "06:00", quietEnd: null });
    expect(bad.status).toBe(400);
    const r = await priya.patch("/me/preferences", { remindAt: "07:15", quietStart: "06:00", quietEnd: "08:00" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ remindAt: "07:15", quietStart: "06:00", quietEnd: "08:00", emailVerified: false, emailReminders: false });
    expect((await pendingFor(paneer, priyaId)).map((x) => iso(x.dueAt))).toEqual([iso(istInstant(addDays(exp, -3), "08:00")), iso(istInstant(addDays(exp, -1), "08:00"))]);
    await priya.patch("/me/preferences", { remindAt: "08:30", quietStart: "22:00", quietEnd: "07:00" });
    expect((await priya.get("/me/preferences")).body).toMatchObject({ remindAt: "08:30", quietStart: "22:00", quietEnd: "07:00" });
    expect((await pendingFor(paneer, priyaId)).map((x) => iso(x.dueAt))[0]).toBe(iso(istInstant(addDays(exp, -3), "08:30")));
  });

  it("used, thrown away or removed cancels; restoring brings the same reminders back (FR-REM-04)", async () => {
    const keys = (await remindersOf(paneer, { status: "PENDING" })).map((r) => r.dedupeKey).sort();
    expect((await priya.post(`/me/items/${paneer}/use`, {})).status).toBe(200);
    expect(await remindersOf(paneer, { status: "PENDING" })).toHaveLength(0);
    expect((await priya.post(`/me/items/${paneer}/restore`, {})).status).toBe(200);
    expect((await remindersOf(paneer, { status: "PENDING" })).map((r) => r.dedupeKey).sort()).toEqual(keys);
    const milk = await priya.post("/me/items", { name: "Toned milk 1 L", storage: "FRIDGE", expiryDate: addDays(today, 2), expirySource: "MANUAL" });
    expect((await remindersOf(milk.body.id, { status: "PENDING" })).length).toBeGreaterThan(0);
    await priya.post(`/me/items/${milk.body.id}/discard`, {});
    expect(await remindersOf(milk.body.id, { status: "PENDING" })).toHaveLength(0);
    // An undated item gets none until it has a date.
    const ghee = await priya.post("/me/items", { name: "Homemade pickle", storage: "PANTRY" });
    expect(await remindersOf(ghee.body.id)).toHaveLength(0);
  });
});

describe("sending (FR-REM-04..06)", () => {
  it("sends what's due: an inbox message, push suppressed without a phone, and a digest for digest members", async () => {
    const exp = addDays(today, 20);
    const at = new Date(istInstant(addDays(exp, -3), "09:01").getTime());
    const res = await notifications.sendDue(at);
    expect(res.sent).toBeGreaterThan(0);
    const [p3] = await remindersOf(paneer, { customerId: priyaId, daysBefore: 3, status: "SENT" });
    expect(p3).toBeTruthy();
    const group = await asWorker((tx) => tx.notification.findMany({ where: { id: p3.notificationId } })) as any[];
    const groupRows = await asWorker((tx) => tx.notification.findMany({ where: { groupId: group[0].groupId } })) as any[];
    expect(groupRows.map((n) => [n.channel, n.status]).sort()).toEqual([["IN_APP", "SENT"], ["PUSH", "SUPPRESSED"]]);
    expect(groupRows.find((n) => n.channel === "PUSH").error).toMatch(/No phone/);
    const inbox = (await priya.get("/me/notifications")).body;
    expect(inbox.items.find((n: any) => n.id === p3.notificationId)).toMatchObject({ kind: "REMINDER", itemId: paneer, readAt: null });
    expect(inbox.items.find((n: any) => n.id === p3.notificationId).title).toContain("Paneer");
    // Arjun chose a daily digest in this home: everything due for him went out as one message.
    const arjunSent = (await asWorker((tx) => tx.reminder.findMany({ where: { customerId: arjunId, status: "SENT", sentAt: at } }))) as any[];
    expect(arjunSent.length).toBeGreaterThan(1);
    expect(new Set(arjunSent.map((r) => r.notificationId)).size).toBe(1);
    // Nothing is sent twice.
    expect((await notifications.sendDue(at)).sent).toBe(0);
  });

  it("checks again when sending: a stale reminder is skipped, not sent", async () => {
    await asWorker((tx) => tx.$executeRaw`
      INSERT INTO reminders (id, item_id, household_id, customer_id, kind, dedupe_key, days_before, expiry_date, due_at, status, created_at)
      VALUES (gen_random_uuid(), ${paneer}::uuid, ${menonHome}::uuid, ${priyaId}::uuid, 'SCHEDULED', 'test:stale', 1, '2020-01-01', now() - interval '1 minute', 'PENDING', now())`);
    const res = await notifications.sendDue(new Date());
    expect(res.skipped).toBeGreaterThanOrEqual(1);
    const [r] = await asWorker((tx) => tx.reminder.findMany({ where: { dedupeKey: "test:stale" } })) as any[];
    expect(r).toMatchObject({ status: "SKIPPED", statusReason: "expiry_changed", notificationId: null });
  });

  it("delivers to a registered phone, and a tap marks the message opened and read (UC-07)", async () => {
    const token = "ExponentPushToken[test-priya-000001]";
    expect((await priya.post("/me/devices", { token, provider: "EXPO", platform: "android" })).status).toBe(200);
    expect((await priya.get("/me/preferences")).body.devices).toBe(1);
    expect((await priya.post("/me/notifications/test")).status).toBe(200);
    const inbox = (await priya.get("/me/notifications")).body;
    const test = inbox.items.find((n: any) => n.kind === "TEST");
    const push = await until(
      () => asWorker((tx) => tx.notification.findFirst({ where: { groupId: test.groupId, channel: "PUSH" } })) as Promise<any>,
      (n) => n?.status === "DELIVERED",
    );
    expect(push).toMatchObject({ status: "DELIVERED", provider: "console", attempts: 1 });
    expect(push.providerMsgId).toBeTruthy();

    const unread = inbox.unread;
    expect((await priya.post(`/me/notifications/${push.id}/opened`)).status).toBe(200);
    const after = (await priya.get("/me/notifications")).body;
    expect(after.unread).toBe(unread - 1);
    expect(after.items.find((n: any) => n.id === test.id).readAt).toBeTruthy();
    const pushNow = await asWorker((tx) => tx.notification.findUnique({ where: { id: push.id } })) as any;
    expect(pushNow.status).toBe("OPENED");
    expect((await priya.post("/me/notifications/read-all")).body.read).toBe(unread - 1);
    expect((await priya.get("/me/notifications")).body.unread).toBe(0);

    // Signing out stops push to that phone.
    expect((await priya.post("/me/devices/remove", { token })).status).toBe(204);
    expect((await priya.get("/me/preferences")).body.devices).toBe(0);
  });

  it("snoozes: the reminder comes back at the chosen time and survives re-planning", async () => {
    const r = await priya.post(`/me/items/${paneer}/snooze`, { option: "TOMORROW" });
    expect(r.status).toBe(200);
    expect(iso(r.body.until)).toBe(iso(istInstant(addDays(today, 1), "08:30")));
    const snoozes = await remindersOf(paneer, { customerId: priyaId, kind: "SNOOZE", status: "PENDING" });
    expect(snoozes).toHaveLength(1);
    await asWorker((tx) => tx.$executeRaw`UPDATE household_items SET reminders_dirty = true WHERE id = ${paneer}::uuid`);
    await planner.sweepAll();
    expect(await remindersOf(paneer, { customerId: priyaId, kind: "SNOOZE", status: "PENDING" })).toHaveLength(1);
    expect((await priya.get("/me/reminders")).body.some((x: any) => x.itemId === paneer && x.kind === "SNOOZE")).toBe(true);
    // Not on an item that's gone.
    const used = await priya.post("/me/items", { name: "Curd 400 g", storage: "FRIDGE", expiryDate: addDays(today, 3), expirySource: "MANUAL" });
    await priya.post(`/me/items/${used.body.id}/use`, {});
    expect((await priya.post(`/me/items/${used.body.id}/snooze`, { option: "TONIGHT" })).status).toBe(409);
  });

  it("verifies an email address before sending email reminders", async () => {
    expect((await priya.patch("/me/preferences", { emailReminders: true })).status).toBe(400);
    const start = await priya.post("/me/email", { email: "Priya.Menon@Example.com" });
    expect(start.status).toBe(200);
    expect(mail.sent.at(-1)).toMatchObject({ to: "priya.menon@example.com" });
    expect(mail.sent.at(-1)!.subject).toContain(start.body.devCode);
    const wrong = start.body.devCode === "000000" ? "111111" : "000000";
    expect((await priya.post("/me/email/verify", { code: wrong })).status).toBe(400);
    const ok = await priya.post("/me/email/verify", { code: start.body.devCode });
    expect(ok.body).toMatchObject({ email: "priya.menon@example.com", emailVerified: true, emailReminders: false });
    expect((await priya.patch("/me/preferences", { emailReminders: true })).body.emailReminders).toBe(true);

    // A reminder now goes by email too.
    const exp = addDays(today, 20);
    const at = istInstant(addDays(exp, -1), "08:31");
    const sentBefore = mail.sent.length;
    await notifications.sendDue(at);
    const [p1] = await remindersOf(paneer, { customerId: priyaId, daysBefore: 1, status: "SENT" });
    const email = await until(
      () => asWorker((tx) => tx.notification.findFirst({ where: { channel: "EMAIL", customerId: priyaId, createdAt: at } })) as Promise<any>,
      (n) => n?.status === "DELIVERED",
    );
    expect(p1).toBeTruthy();
    expect(email).toMatchObject({ status: "DELIVERED", provider: "console" });
    expect(mail.sent.length).toBeGreaterThan(sentBefore);
    expect(mail.sent.some((m) => m.to === "priya.menon@example.com" && /Paneer/.test(m.subject))).toBe(true);

    // Removing the address turns email reminders off.
    expect((await priya.post("/me/email/remove")).body).toMatchObject({ email: null, emailVerified: false, emailReminders: false });
  });
});

describe("rules (FR-REM-01)", () => {
  const rules = DEFAULT_REMINDER_RULES.map((r) => ({ label: r.label, minShelfHrs: r.minShelfHrs, maxShelfHrs: r.maxShelfHrs, offsetsHrs: r.offsetsHrs }));

  it("only Super Admin sees and edits them", async () => {
    expect((await vikram.get("/admin/reminder-rules")).status).toBe(403);
    expect((await priya.get("/admin/reminder-rules")).status).toBe(403);
    const r = (await ananya.get("/admin/reminder-rules")).body;
    expect(r.current).toBe(1);
    expect(r.versions[0].rules).toHaveLength(rules.length);
    expect(r.versions[0].rules.find((x: any) => x.minShelfHrs === 192).schedule).toBeTruthy();
  });

  it("refuses a rule set with gaps", async () => {
    const gap = rules.filter((_, i) => i !== 2);
    const r = await ananya.post("/admin/reminder-rules", { rules: gap });
    expect(r.status).toBe(400);
  });

  it("publishes a new version and re-plans every dated item on a shelf", async () => {
    const v2 = rules.map((r) => (r.minShelfHrs === 192 ? { ...r, offsetsHrs: [120] } : r));
    const r = await ananya.post("/admin/reminder-rules", { rules: v2 });
    expect(r.status).toBe(201);
    expect(r.body.version).toBe(2);
    await planner.sweepAll();
    const exp = addDays(today, 20);
    const pending = await pendingFor(paneer, priyaId);
    expect(pending.map((x) => [x.ruleVersion, x.daysBefore, iso(x.dueAt)])).toEqual([[2, 5, iso(istInstant(addDays(exp, -5), "08:30"))]]);
    const list = (await ananya.get("/admin/reminder-rules")).body;
    expect(list.current).toBe(2);
    expect(list.versions.map((v: any) => v.version)).toEqual([2, 1]);
    expect(list.versions[0].publishedBy).toBe("Ananya Rao");
  });
});

describe("other messages", () => {
  it("a shop's batch correction moves reminders at once and tells the household through the outbox (UC-08)", async () => {
    const butter = (await priya.get("/me/items")).body.items.find((i: any) => i.name.startsWith("Amul Butter"));
    const listing = (await vikram.get("/catalogue?q=Butter")).body[0];
    const batch = (await vikram.get(`/catalogue/${listing.id}`)).body.batches.find((b: any) => b.batchNo === butter.batchNo);
    const to = addDays(today, 6);
    const res = await vikram.patch(`/batches/${batch.id}/expiry`, { expiryDate: to, reason: "Supplier recalled the printed date" });
    expect(res.status).toBe(200);
    const pending = await remindersOf(butter.id, { status: "PENDING" });
    expect(pending.length).toBeGreaterThan(0);
    expect(pending.every((r) => r.expiryDate.toISOString().slice(0, 10) === to)).toBe(true);

    expect(await h.app.get(OutboxRelay).run()).toBeGreaterThan(0);
    for (const s of [priya, arjun]) {
      const msg = (await s.get("/me/notifications")).body.items.find((n: any) => n.kind === "EXPIRY_CORRECTED" && n.itemId === butter.id);
      expect(msg).toBeTruthy();
      expect(msg.body).toContain("FreshMart");
    }
    // Replaying the outbox sends nothing more.
    expect(await h.app.get(OutboxRelay).run()).toBe(0);
  });

  it("an invite shows up in the invitee's inbox", async () => {
    const r = await priya.post(`/me/households/${menonHome}/invites`, { mobile: MOBILE.rahul, name: "Rahul" });
    expect(r.status).toBe(201);
    const msg = await until(() => rahul.get("/me/notifications").then((x) => x.body), (b: any) => b.items.some((n: any) => n.kind === "INVITE"));
    expect(msg.items.find((n: any) => n.kind === "INVITE").title).toContain("Menon home");
  });

  it("emails staff one digest of open stock alerts a day", async () => {
    await h.app.get(AlertsService).scanAll();
    const digest = h.app.get(StaffDigest);
    const before = mail.sent.length;
    const n = await digest.run();
    expect(n).toBeGreaterThan(0);
    const sent = mail.sent.slice(-n);
    expect(sent.some((m) => /open stock alert/.test(m.subject) && m.to.endsWith("@freshmartstores.in"))).toBe(true);
    expect(await digest.run()).toBe(0); // once a day
  });
});

describe("the notification log (FR-REM-06)", () => {
  it("shows Super Admin every message with its channel, provider and status", async () => {
    expect((await vikram.get("/admin/notifications")).status).toBe(403);
    const log = (await ananya.get("/admin/notifications?limit=500")).body;
    expect(log.providers).toBeTruthy();
    expect(log.reminders.pending).toBeGreaterThan(0);
    const channels = new Set(log.items.map((n: any) => n.channel));
    expect(channels).toEqual(new Set(["IN_APP", "PUSH", "EMAIL"]));
    expect(log.items.find((n: any) => n.channel === "PUSH" && n.status === "OPENED")).toMatchObject({ provider: "console", providerMsgId: expect.any(String) });
    expect(log.items[0].customer).not.toContain("45012345"); // masked
    const pushOnly = (await ananya.get("/admin/notifications?channel=PUSH")).body.items;
    expect(pushOnly.every((n: any) => n.channel === "PUSH")).toBe(true);
  });
});

describe("isolation", () => {
  it("a customer sees only their own reminders and messages", async () => {
    expect((await rahul.get("/me/reminders")).body.some((x: any) => x.itemId === paneer)).toBe(false);
    const priyaMsg = (await priya.get("/me/notifications")).body.items[0];
    expect((await rahul.post(`/me/notifications/${priyaMsg.id}/opened`)).status).toBe(404);
    expect((await rahul.post(`/me/items/${paneer}/snooze`, { option: "TONIGHT" })).status).toBe(404);
    const seen = await db.as({ customerId: rahulId }, async (tx) => ({
      reminders: await tx.reminder.count({ where: { customerId: priyaId } }),
      notifications: await tx.notification.count({ where: { customerId: priyaId } }),
      devices: await tx.deviceToken.count({ where: { customerId: priyaId } }),
    }));
    expect(seen).toEqual({ reminders: 0, notifications: 0, devices: 0 });
  });

  it("planning inside a customer's request hands back the customer's own access", async () => {
    const seen = await db.as({ customerId: rahulId }, async (tx) => {
      await planner.planOwn(tx);
      const [w] = await tx.$queryRaw<{ v: string }[]>`SELECT current_setting('app.worker', true) AS v`;
      return { worker: w!.v, others: await tx.reminder.count({ where: { customerId: { not: rahulId } } }) };
    });
    expect(seen).toEqual({ worker: "off", others: 0 });
  });
});
