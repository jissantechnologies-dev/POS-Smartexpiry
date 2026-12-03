import {
  DEFAULT_REMINDER_RULES, afterQuietHours, describeOffsets, inQuietHours, istDate, istInstant, planMemberReminders,
  reminderMessage, ruleSetProblems, snoozeUntil,
} from "./reminders.js";

const prefs = { remindAt: "09:00" };
const base = { itemId: "item-1", customerId: "cust-1", prefs };

describe("planMemberReminders", () => {
  const now = new Date("2026-12-01T02:00:00Z"); // 07:30 IST

  it("follows the rule for the shelf life: 20-day item → 3 days and 1 day before, at 9 am IST", () => {
    const r = planMemberReminders({ ...base, purchasedOn: "2026-12-01", expiry: "2026-12-21", now });
    expect(r.map((x) => x.daysBefore)).toEqual([3, 1]);
    expect(r[0]!.dueAt.toISOString()).toBe("2026-12-18T03:30:00.000Z");
    expect(r[0]!.dedupeKey).toBe("item-1:cust-1:v1:3d:2026-12-21");
    expect(r[0]!.ruleVersion).toBe(1);
  });

  it("is deterministic, so the unique key stops duplicates", () => {
    const a = planMemberReminders({ ...base, purchasedOn: "2026-12-01", expiry: "2027-06-01", now });
    const b = planMemberReminders({ ...base, purchasedOn: "2026-12-01", expiry: "2027-06-01", now });
    expect(a).toEqual(b);
    expect(a.map((x) => x.daysBefore)).toEqual([7, 2]); // 1–6 months
  });

  it("collapses same-day offsets: a 2-day item gets one reminder on the morning of its date", () => {
    const r = planMemberReminders({ ...base, purchasedOn: "2026-12-01", expiry: "2026-12-03", now });
    expect(r.map((x) => x.daysBefore)).toEqual([0]);
    expect(istDate(r[0]!.dueAt)).toBe("2026-12-03");
  });

  it("3–7 day items: the day before and the morning of", () => {
    const r = planMemberReminders({ ...base, purchasedOn: "2026-12-01", expiry: "2026-12-06", now });
    expect(r.map((x) => x.daysBefore)).toEqual([1, 0]);
  });

  it("uses the member's own days instead of the rules, with a distinct key", () => {
    const r = planMemberReminders({ ...base, prefs: { remindAt: "20:30", customDays: [5, 0] }, purchasedOn: "2026-12-01", expiry: "2026-12-21", now });
    expect(r.map((x) => x.daysBefore)).toEqual([5, 0]);
    expect(r[0]!.dedupeKey).toBe("item-1:cust-1:c:5d:2026-12-21");
    expect(r[0]!.dueAt.toISOString()).toBe("2026-12-16T15:00:00.000Z"); // 20:30 IST
    expect(r[0]!.ruleVersion).toBeNull();
  });

  it("moves reminders out of quiet hours", () => {
    const r = planMemberReminders({ ...base, prefs: { remindAt: "06:00", quietStart: "22:00", quietEnd: "07:30" }, purchasedOn: "2026-12-01", expiry: "2026-12-21", now });
    expect(r[0]!.dueAt.toISOString()).toBe(istInstant("2026-12-18", "07:30").toISOString());
  });

  it("drops reminders already past", () => {
    const later = new Date("2026-12-19T06:00:00Z");
    const r = planMemberReminders({ ...base, purchasedOn: "2026-12-01", expiry: "2026-12-21", now: later });
    expect(r.map((x) => x.daysBefore)).toEqual([1]);
  });

  it("sends one catch-up reminder when an item arrives inside its window", () => {
    // Bought on the 16th, expires the 21st: reminders on the 20th and the 21st at 9:00. Linked at 13:30 on the 21st.
    const at = new Date("2026-12-21T08:00:00Z");
    const r = planMemberReminders({ ...base, purchasedOn: "2026-12-16", expiry: "2026-12-21", now: at });
    expect(r).toHaveLength(1);
    expect(r[0]!.kind).toBe("CATCH_UP");
    expect(r[0]!.dedupeKey).toBe("item-1:cust-1:catchup:2026-12-21");
    expect(r[0]!.daysBefore).toBe(0);
    expect(r[0]!.dueAt.getTime()).toBe(at.getTime() + 60_000);
  });

  it("no catch-up once a reminder went out, or for something already expired", () => {
    const at = new Date("2026-12-21T10:00:00Z");
    expect(planMemberReminders({ ...base, purchasedOn: "2026-12-01", expiry: "2026-12-21", now: at, alreadySent: true })).toEqual([]);
    expect(planMemberReminders({ ...base, purchasedOn: "2026-12-01", expiry: "2026-12-20", now: at })).toEqual([]);
  });

  it("a catch-up during quiet hours waits until they end", () => {
    const night = new Date("2026-12-21T17:30:00Z"); // 23:00 IST on the expiry day
    const r = planMemberReminders({ ...base, prefs: { remindAt: "09:00", quietStart: "22:00", quietEnd: "07:00" }, purchasedOn: "2026-12-16", expiry: "2026-12-21", now: night });
    expect(r[0]!.kind).toBe("CATCH_UP");
    expect(r[0]!.dueAt.toISOString()).toBe(istInstant("2026-12-22", "07:00").toISOString());
  });
});

describe("quiet hours", () => {
  it("handles windows that wrap past midnight", () => {
    expect(inQuietHours(istInstant("2026-12-01", "23:15"), "22:00", "07:00")).toBe(true);
    expect(inQuietHours(istInstant("2026-12-01", "06:59"), "22:00", "07:00")).toBe(true);
    expect(inQuietHours(istInstant("2026-12-01", "07:00"), "22:00", "07:00")).toBe(false);
    expect(inQuietHours(istInstant("2026-12-01", "13:00"), "13:00", "14:00")).toBe(true);
    expect(inQuietHours(istInstant("2026-12-01", "13:00"), null, null)).toBe(false);
  });
  it("moves to the end of the window, the next day if needed", () => {
    expect(afterQuietHours(istInstant("2026-12-01", "23:00"), "22:00", "07:00").toISOString()).toBe(istInstant("2026-12-02", "07:00").toISOString());
    expect(afterQuietHours(istInstant("2026-12-02", "05:00"), "22:00", "07:00").toISOString()).toBe(istInstant("2026-12-02", "07:00").toISOString());
  });
});

describe("rule sets", () => {
  it("accepts the defaults and rejects gaps, overlaps and bad offsets", () => {
    expect(ruleSetProblems(DEFAULT_REMINDER_RULES)).toEqual([]);
    const gap = DEFAULT_REMINDER_RULES.map((r, i) => (i === 2 ? { ...r, minShelfHrs: r.minShelfHrs + 24 } : r));
    expect(ruleSetProblems(gap).join(" ")).toMatch(/no gaps/);
    expect(ruleSetProblems([{ label: "All", minShelfHrs: 0, maxShelfHrs: null, offsetsHrs: [] }]).join(" ")).toMatch(/one to four/);
    expect(ruleSetProblems([])).toEqual(["Add at least one rule."]);
  });
  it("describes offsets in days", () => {
    expect(describeOffsets([72, 24])).toBe("3 days before, 1 day before");
    expect(describeOffsets([12, 0])).toBe("on the day");
  });
});

describe("messages", () => {
  it("one item, in English and Hindi", () => {
    expect(reminderMessage("en-IN", [{ name: "Amul Taaza 500 ml", daysLeft: 1 }]).title).toBe("Amul Taaza 500 ml expires tomorrow");
    expect(reminderMessage("hi-IN", [{ name: "Amul Taaza 500 ml", daysLeft: 0 }]).title).toBe("Amul Taaza 500 ml आज एक्सपायर होगा");
    expect(reminderMessage("ta-IN", [{ name: "Bread", daysLeft: -1 }]).title).toBe("Bread has expired");
  });
  it("a digest lists the soonest first", () => {
    const m = reminderMessage("en-IN", [{ name: "Ghee", daysLeft: 7 }, { name: "Bread", daysLeft: 0 }, { name: "Milk", daysLeft: 1 }, { name: "Dahi", daysLeft: 2 }]);
    expect(m.title).toBe("4 items to use soon");
    expect(m.body).toBe("Bread (today), Milk (tomorrow), Dahi (in 2 days), and 1 more");
  });
});

describe("snooze", () => {
  it("this evening, tomorrow morning, in two days", () => {
    const now = istInstant("2026-12-01", "10:00");
    expect(snoozeUntil("TONIGHT", prefs, now).toISOString()).toBe(istInstant("2026-12-01", "19:00").toISOString());
    expect(snoozeUntil("TONIGHT", prefs, istInstant("2026-12-01", "18:30")).toISOString()).toBe(istInstant("2026-12-01", "19:30").toISOString());
    expect(snoozeUntil("TOMORROW", { remindAt: "08:15" }, now).toISOString()).toBe(istInstant("2026-12-02", "08:15").toISOString());
    expect(snoozeUntil("TWO_DAYS", prefs, now).toISOString()).toBe(istInstant("2026-12-03", "09:00").toISOString());
  });
});
