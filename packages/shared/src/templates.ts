/**
 * Customer message templates (Phase 10). Every reminder and notification is a title and a body with
 * {{variables}}. These are the built-in texts; Super Admin can override any of them per language, and
 * the sender falls back to these when there's no override. Other languages use English until their
 * translations are reviewed.
 */

export const TEMPLATE_LOCALES = ["en-IN", "hi-IN"] as const;
export type TemplateLocale = (typeof TEMPLATE_LOCALES)[number];
export const TEMPLATE_LOCALE_LABEL: Record<TemplateLocale, string> = { "en-IN": "English", "hi-IN": "हिन्दी (Hindi)" };

export const TEMPLATE_KEYS = ["reminder.upcoming", "reminder.expired", "reminder.digest", "expiry.corrected", "household.invite", "test"] as const;
export type TemplateKey = (typeof TEMPLATE_KEYS)[number];

export interface TemplateText { title: string; body: string }
export interface TemplateVar { name: string; meaning: string; example: Record<TemplateLocale, string>; required?: boolean }
export interface TemplateDef { key: TemplateKey; label: string; when: string; vars: TemplateVar[]; defaults: Record<TemplateLocale, TemplateText> }

/** Push notifications cut titles and bodies beyond roughly these lengths on most phones. */
export const TEMPLATE_LIMITS = { title: 65, body: 240 } as const;

const v = (name: string, meaning: string, en: string, hi: string, required = false): TemplateVar => ({ name, meaning, example: { "en-IN": en, "hi-IN": hi }, required });

export const MESSAGE_TEMPLATES: Record<TemplateKey, TemplateDef> = {
  "reminder.upcoming": {
    key: "reminder.upcoming", label: "Reminder: expiring soon", when: "One item is close to its expiry date.",
    vars: [v("item", "The item's name", "Amul Taaza 500 ml", "Amul Taaza 500 ml", true), v("when", "today, tomorrow, or in N days", "tomorrow", "कल", true)],
    defaults: {
      "en-IN": { title: "{{item}} expires {{when}}", body: "Use it soon, or tap to mark it used." },
      "hi-IN": { title: "{{item}} {{when}} एक्सपायर होगा", body: "जल्दी इस्तेमाल करें, या इस्तेमाल हो गया तो बताएं।" },
    },
  },
  "reminder.expired": {
    key: "reminder.expired", label: "Reminder: already expired", when: "A reminder goes out after the date has passed (the item was added late).",
    vars: [v("item", "The item's name", "Whole wheat bread", "Whole wheat bread", true)],
    defaults: {
      "en-IN": { title: "{{item}} has expired", body: "Check it before use, or mark it thrown away." },
      "hi-IN": { title: "{{item}} की तारीख निकल चुकी है", body: "जल्दी इस्तेमाल करें, या इस्तेमाल हो गया तो बताएं।" },
    },
  },
  "reminder.digest": {
    key: "reminder.digest", label: "Daily summary", when: "Several items are due for someone who chose one morning summary.",
    vars: [
      v("count", "How many items", "4", "4", true),
      v("items", "The three soonest, with when each expires", "Bread (today), Milk (tomorrow), Dahi (in 2 days)", "Bread (आज), Milk (कल), Dahi (2 दिन में)", true),
      v("more", "\", and N more\" when there are more than three, otherwise empty", ", and 1 more", " और 1 अन्य"),
    ],
    defaults: {
      "en-IN": { title: "{{count}} items to use soon", body: "{{items}}{{more}}" },
      "hi-IN": { title: "{{count}} चीज़ें जल्दी इस्तेमाल करें", body: "{{items}}{{more}}" },
    },
  },
  "expiry.corrected": {
    key: "expiry.corrected", label: "Shop corrected a date", when: "A shop corrected the expiry date on a batch the household bought (UC-08).",
    vars: [
      v("item", "The item's name", "Amul Butter 100 g", "Amul Butter 100 g", true),
      v("shop", "The shop's name", "FreshMart Stores Pvt Ltd", "FreshMart Stores Pvt Ltd", true),
      v("date", "The new expiry date", "20 Dec 2026", "20 दिस॰ 2026", true),
    ],
    defaults: {
      "en-IN": { title: "New date for {{item}}", body: "{{shop}} corrected this batch's expiry to {{date}}. Your reminders now follow the new date." },
      "hi-IN": { title: "{{item}} की तारीख बदली गई", body: "{{shop}} ने इस बैच की एक्सपायरी {{date}} कर दी है। रिमाइंडर नई तारीख से आएंगे।" },
    },
  },
  "household.invite": {
    key: "household.invite", label: "Family invite", when: "Someone who already uses the app is invited to a household.",
    vars: [v("inviter", "Who sent the invite", "Priya Menon", "Priya Menon", true), v("household", "The household's name", "Menon home", "Menon home", true)],
    defaults: {
      "en-IN": { title: "{{inviter}} invited you to \"{{household}}\"", body: "Open the Family tab to join and share the kitchen." },
      "hi-IN": { title: "{{inviter}} ने आपको \"{{household}}\" में जोड़ने का न्योता भेजा", body: "परिवार टैब खोलकर जुड़ें।" },
    },
  },
  test: {
    key: "test", label: "Test message", when: "A customer taps \"Send a test\" in Account → Reminders.",
    vars: [],
    defaults: {
      "en-IN": { title: "Notifications are working", body: "This is how SmartExpiry reminders will reach you." },
      "hi-IN": { title: "सूचनाएं काम कर रही हैं", body: "SmartExpiry के रिमाइंडर आप तक ऐसे पहुंचेंगे।" },
    },
  },
};

const PLACEHOLDER = /\{\{\s*([a-zA-Z]+)\s*\}\}/g;

/** Fills {{variables}}. An unknown or missing variable becomes empty text (validation stops that being saved). */
export function renderTemplate(t: TemplateText, vars: Record<string, string | number>): TemplateText {
  const fill = (s: string) => s.replace(PLACEHOLDER, (_, name: string) => (vars[name] === undefined ? "" : String(vars[name]))).replace(/\s{2,}/g, " ").trim();
  return { title: fill(t.title), body: fill(t.body) };
}

/** What's wrong with an edited template, in plain words. Empty means it can be saved. */
export function templateProblems(key: TemplateKey, t: TemplateText): string[] {
  const def = MESSAGE_TEMPLATES[key];
  const out: string[] = [];
  if (!t.title.trim()) out.push("The title can't be empty.");
  if (!t.body.trim()) out.push("The message can't be empty.");
  const used = new Set([...`${t.title} ${t.body}`.matchAll(PLACEHOLDER)].map((m) => m[1]!));
  const known = new Set(def.vars.map((x) => x.name));
  for (const u of used) if (!known.has(u)) out.push(`{{${u}}} isn't available in this message. Use ${def.vars.length ? def.vars.map((x) => `{{${x.name}}}`).join(", ") : "no variables"}.`);
  for (const r of def.vars.filter((x) => x.required)) if (!used.has(r.name)) out.push(`Include {{${r.name}}} (${r.meaning.toLowerCase()}).`);
  if (/\{\{|\}\}/.test(`${t.title} ${t.body}`.replace(PLACEHOLDER, ""))) out.push("A {{variable}} has unmatched braces.");
  // Lengths as a customer sees them, with the example values filled in.
  const sample = renderTemplate(t, Object.fromEntries(def.vars.map((x) => [x.name, x.example["en-IN"]])));
  if (sample.title.length > TEMPLATE_LIMITS.title) out.push(`The title is ${sample.title.length} characters with example values; phones cut it after about ${TEMPLATE_LIMITS.title}.`);
  if (sample.body.length > TEMPLATE_LIMITS.body) out.push(`The message is ${sample.body.length} characters with example values; keep it under ${TEMPLATE_LIMITS.body}.`);
  return out;
}

/** Where the sender gets a template's text: an override if there is one, otherwise the built-in text. */
export type TemplateSource = (key: TemplateKey, locale: string) => TemplateText;

export const builtInTemplate: TemplateSource = (key, locale) =>
  MESSAGE_TEMPLATES[key].defaults[(TEMPLATE_LOCALES as readonly string[]).includes(locale) ? (locale as TemplateLocale) : "en-IN"];

export const templateLocale = (locale: string): TemplateLocale => ((TEMPLATE_LOCALES as readonly string[]).includes(locale) ? (locale as TemplateLocale) : "en-IN");
