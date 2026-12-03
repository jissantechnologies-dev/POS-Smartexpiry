import { MESSAGE_TEMPLATES, TEMPLATE_KEYS, TEMPLATE_LOCALES, builtInTemplate, renderTemplate, templateProblems } from "./templates.js";
import { correctionMessage, reminderMessage } from "./reminders.js";

describe("message templates", () => {
  it("every built-in text is valid in every language", () => {
    for (const key of TEMPLATE_KEYS) for (const loc of TEMPLATE_LOCALES) expect(templateProblems(key, MESSAGE_TEMPLATES[key].defaults[loc])).toEqual([]);
  });

  it("fills variables and tidies spaces", () => {
    expect(renderTemplate({ title: "{{item}} expires {{ when }}", body: "Hi  {{nope}} there" }, { item: "Milk", when: "today" }))
      .toEqual({ title: "Milk expires today", body: "Hi there" });
  });

  it("refuses unknown variables, missing required ones, stray braces and long texts", () => {
    const p = templateProblems("reminder.upcoming", { title: "{{product}} soon {{", body: "" });
    expect(p).toEqual(expect.arrayContaining([
      "The message can't be empty.",
      expect.stringContaining("{{product}} isn't available"),
      expect.stringContaining("Include {{item}}"),
      expect.stringContaining("Include {{when}}"),
      "A {{variable}} has unmatched braces.",
    ]));
    expect(templateProblems("test", { title: "x".repeat(70), body: "ok" })[0]).toMatch(/title is 70 characters/);
  });

  it("uses an override when the source has one, and English for other languages", () => {
    const source = (key: (typeof TEMPLATE_KEYS)[number], locale: string) =>
      key === "reminder.upcoming" && locale === "en-IN" ? { title: "Heads up: {{item}} {{when}}", body: "Tap to open." } : builtInTemplate(key, locale);
    expect(reminderMessage("en-IN", [{ name: "Milk", daysLeft: 1 }], source)).toEqual({ title: "Heads up: Milk tomorrow", body: "Tap to open." });
    expect(reminderMessage("hi-IN", [{ name: "Milk", daysLeft: 1 }], source).title).toBe("Milk कल एक्सपायर होगा");
    expect(builtInTemplate("test", "ta-IN")).toEqual(MESSAGE_TEMPLATES.test.defaults["en-IN"]);
    expect(correctionMessage("en-IN", "Butter", "FreshMart", "2026-12-20").body).toBe("FreshMart corrected this batch's expiry to 20 Dec 2026. Your reminders now follow the new date.");
  });
});
