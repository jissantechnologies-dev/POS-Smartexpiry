import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { SignJWT, importPKCS8 } from "jose";
import nodemailer, { type Transporter } from "nodemailer";
import { CONFIG, type AppConfig } from "../config.js";
import { AppError } from "../common/problem.js";

/*
 * Delivery adapters (design §7: "FCM push, SMTP email and the SMS provider behind adapters").
 * The console versions log instead of sending, for development, tests and the client demo.
 */

const mask = (s: string) => (s.length > 8 ? `${s.slice(0, 5)}…${s.slice(-3)}` : "…");

/* ------------------------------------------------------------------ SMS */

export interface SmsMessage {
  /** The DLT template this text was registered as, e.g. "otp_customer_login". */
  key: string;
  text: string;
  /** Values for the template's variables. */
  vars: Record<string, string>;
}

export abstract class SmsSender {
  abstract readonly name: string;
  abstract send(mobile: string, msg: SmsMessage): Promise<void>;
}

@Injectable()
export class ConsoleSms extends SmsSender {
  readonly name = "console";
  private readonly log = new Logger("SMS");
  /**
   * `redact` (production outside demo mode): codes never reach the logs, which are shipped and kept
   * (Loki, 30 days); anyone reading them could sign in as the shopper.
   */
  constructor(private readonly redact = false) {
    super();
    if (redact) this.log.warn("SMS_PROVIDER=console in production: no text messages are delivered. Set up MSG91 (docs/runbooks/tier2-setup.md).");
  }
  async send(mobile: string, msg: SmsMessage) {
    const text = this.redact ? msg.text.replace(/\d{4,8}/g,(d) => "•".repeat(d.length)) : msg.text;
    this.log.log(`to ${mobile.slice(0, 5)}*****${mobile.slice(-2)} [${msg.key}]: ${text}`);
  }
}

/**
 * MSG91 Flow API. Every message must use a DLT-registered template; MSG91_TEMPLATES maps our keys
 * to MSG91 template ids, and the template's variables are named like our vars (##code##, ##store##).
 */
export class Msg91Sms extends SmsSender {
  readonly name = "msg91";
  private readonly log = new Logger("SMS");
  constructor(private readonly authKey: string, private readonly templates: Record<string, string>, private readonly fetcher: typeof fetch = fetch) {
    super();
  }
  async send(mobile: string, msg: SmsMessage) {
    const templateId = this.templates[msg.key];
    if (!templateId) {
      this.log.error(`No MSG91 template for "${msg.key}"; message not sent.`);
      throw new AppError(503, "SMS_NOT_CONFIGURED", "We can't send this text message right now. Please try again later.");
    }
    const res = await this.fetcher("https://control.msg91.com/api/v5/flow", {
      method: "POST",
      headers: { authkey: this.authKey, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ template_id: templateId, short_url: "0", recipients: [{ mobiles: mobile.replace(/^\+/, ""), ...msg.vars }] }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json().catch(() => ({}))) as { type?: string; message?: string };
    if (!res.ok || body.type === "error") {
      this.log.error(`MSG91 refused [${msg.key}]: ${res.status} ${body.message ?? ""}`);
      throw new AppError(502, "SMS_FAILED", "We couldn't send the text message. Please try again.");
    }
  }
}

export function smsSenderFactory(config: AppConfig): SmsSender {
  return config.sms.provider === "msg91" ? new Msg91Sms(config.sms.msg91AuthKey!, config.sms.msg91Templates) : new ConsoleSms(config.isProduction && !config.demoMode);
}

/* ------------------------------------------------------------------ push */

export interface PushMessage {
  title: string;
  body: string;
  /** String values only (FCM data payloads). */
  data: Record<string, string>;
}

export interface PushResult {
  token: string;
  ok: boolean;
  id?: string;
  error?: string;
  /** The app was uninstalled or the token is otherwise dead: stop using it. */
  invalidToken?: boolean;
}

export interface PushReceipt { ok: boolean; error?: string; invalidToken?: boolean }

export abstract class PushSender {
  abstract readonly name: "console" | "expo" | "fcm";
  /** Which device tokens it can send to. */
  abstract readonly tokenProvider: "EXPO" | "FCM" | "ANY";
  /** Console sends count as delivered at once; Expo confirms later with receipts; FCM gives no receipt. */
  abstract readonly deliveredOnSend: boolean;
  abstract send(tokens: string[], msg: PushMessage): Promise<PushResult[]>;
  receipts?(ids: string[]): Promise<Record<string, PushReceipt>>;
}

export class ConsolePush extends PushSender {
  readonly name = "console" as const;
  readonly tokenProvider = "ANY" as const;
  readonly deliveredOnSend = true;
  private readonly log = new Logger("Push");
  async send(tokens: string[], msg: PushMessage) {
    this.log.log(`to ${tokens.length} device(s): ${msg.title}`);
    return tokens.map((token) => ({ token, ok: true, id: `console-${randomUUID().slice(0, 8)}` }));
  }
}

/** Expo's push service (FCM on Android, APNs on iOS) for tokens from expo-notifications. */
export class ExpoPush extends PushSender {
  readonly name = "expo" as const;
  readonly tokenProvider = "EXPO" as const;
  readonly deliveredOnSend = false;
  constructor(private readonly accessToken: string | null, private readonly fetcher: typeof fetch = fetch) {
    super();
  }
  private headers() {
    return { "content-type": "application/json", accept: "application/json", ...(this.accessToken ? { authorization: `Bearer ${this.accessToken}` } : {}) };
  }
  async send(tokens: string[], msg: PushMessage): Promise<PushResult[]> {
    const out: PushResult[] = [];
    for (let i = 0; i < tokens.length; i += 100) {
      const chunk = tokens.slice(i, i + 100);
      const res = await this.fetcher("https://exp.host/--/api/v2/push/send", {
        method: "POST", headers: this.headers(), signal: AbortSignal.timeout(10_000),
        body: JSON.stringify(chunk.map((to) => ({ to, title: msg.title, body: msg.body, data: msg.data, sound: "default", channelId: "reminders", priority: "high" }))),
      });
      if (!res.ok) throw new Error(`Expo push ${res.status}`);
      const body = (await res.json()) as { data: { status: string; id?: string; message?: string; details?: { error?: string } }[] };
      body.data.forEach((t, j) => out.push(t.status === "ok"
        ? { token: chunk[j]!, ok: true, id: t.id }
        : { token: chunk[j]!, ok: false, error: t.message ?? t.details?.error ?? "error", invalidToken: t.details?.error === "DeviceNotRegistered" }));
    }
    return out;
  }
  async receipts(ids: string[]): Promise<Record<string, PushReceipt>> {
    const out: Record<string, PushReceipt> = {};
    for (let i = 0; i < ids.length; i += 300) {
      const res = await this.fetcher("https://exp.host/--/api/v2/push/getReceipts", {
        method: "POST", headers: this.headers(), body: JSON.stringify({ ids: ids.slice(i, i + 300) }), signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Expo receipts ${res.status}`);
      const body = (await res.json()) as { data: Record<string, { status: string; message?: string; details?: { error?: string } }> };
      for (const [id, r] of Object.entries(body.data)) {
        out[id] = r.status === "ok" ? { ok: true } : { ok: false, error: r.message ?? r.details?.error, invalidToken: r.details?.error === "DeviceNotRegistered" };
      }
    }
    return out;
  }
}

/** Firebase Cloud Messaging HTTP v1, signed with a service account (decision: FCM behind an adapter). */
export class FcmPush extends PushSender {
  readonly name = "fcm" as const;
  readonly tokenProvider = "FCM" as const;
  readonly deliveredOnSend = false;
  private token: { value: string; until: number } | null = null;
  constructor(private readonly account: { projectId: string; clientEmail: string; privateKey: string }, private readonly fetcher: typeof fetch = fetch) {
    super();
  }
  private async accessToken(): Promise<string> {
    if (this.token && this.token.until > Date.now() + 60_000) return this.token.value;
    const key = await importPKCS8(this.account.privateKey, "RS256");
    const assertion = await new SignJWT({ scope: "https://www.googleapis.com/auth/firebase.messaging" })
      .setProtectedHeader({ alg: "RS256", typ: "JWT" }).setIssuer(this.account.clientEmail)
      .setAudience("https://oauth2.googleapis.com/token").setIssuedAt().setExpirationTime("1h").sign(key);
    const res = await this.fetcher("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
    });
    if (!res.ok) throw new Error(`FCM auth ${res.status}`);
    const j = (await res.json()) as { access_token: string; expires_in: number };
    this.token = { value: j.access_token, until: Date.now() + j.expires_in * 1000 };
    return j.access_token;
  }
  async send(tokens: string[], msg: PushMessage): Promise<PushResult[]> {
    const auth = await this.accessToken();
    const out: PushResult[] = [];
    for (const token of tokens) {
      const res = await this.fetcher(`https://fcm.googleapis.com/v1/projects/${this.account.projectId}/messages:send`, {
        method: "POST", headers: { authorization: `Bearer ${auth}`, "content-type": "application/json" }, signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({ message: { token, notification: { title: msg.title, body: msg.body }, data: msg.data, android: { priority: "high", notification: { channel_id: "reminders" } } } }),
      });
      const j = (await res.json().catch(() => ({}))) as { name?: string; error?: { status?: string; message?: string } };
      if (res.ok) out.push({ token, ok: true, id: j.name });
      else out.push({ token, ok: false, error: j.error?.message ?? `HTTP ${res.status}`, invalidToken: res.status === 404 || j.error?.status === "NOT_FOUND" || j.error?.status === "UNREGISTERED" });
    }
    return out;
  }
}

export function pushSenderFactory(config: AppConfig): PushSender {
  const p = config.notify.push;
  if (p.provider === "fcm" && p.fcm) return new FcmPush(p.fcm);
  if (p.provider === "expo") return new ExpoPush(p.expoAccessToken);
  return new ConsolePush();
}

/* ------------------------------------------------------------------ email */

export interface MailMessage { to: string; subject: string; text: string; html?: string }

export abstract class MailSender {
  abstract readonly name: "console" | "smtp";
  abstract send(msg: MailMessage): Promise<{ id: string }>;
}

export class ConsoleMail extends MailSender {
  readonly name = "console" as const;
  private readonly log = new Logger("Mail");
  readonly sent: MailMessage[] = [];
  async send(msg: MailMessage) {
    this.log.log(`to ${mask(msg.to)}: ${msg.subject}`);
    this.sent.push(msg);
    if (this.sent.length > 50) this.sent.shift();
    return { id: `console-${randomUUID().slice(0, 8)}` };
  }
}

export class SmtpMail extends MailSender {
  readonly name = "smtp" as const;
  private readonly transport: Transporter;
  constructor(url: string, private readonly from: string) {
    super();
    this.transport = nodemailer.createTransport(url);
  }
  async send(msg: MailMessage) {
    const r = await this.transport.sendMail({ from: this.from, to: msg.to, subject: msg.subject, text: msg.text, html: msg.html });
    return { id: String(r.messageId ?? "") };
  }
}

export function mailSenderFactory(config: AppConfig): MailSender {
  const m = config.notify.mail;
  return m.provider === "smtp" && m.smtpUrl ? new SmtpMail(m.smtpUrl, m.from) : new ConsoleMail();
}

/** Nest providers for the three adapters, picked from configuration. */
export const CHANNEL_PROVIDERS = [
  { provide: SmsSender, useFactory: smsSenderFactory, inject: [CONFIG] },
  { provide: PushSender, useFactory: pushSenderFactory, inject: [CONFIG] },
  { provide: MailSender, useFactory: mailSenderFactory, inject: [CONFIG] },
];

/** Escapes text for the simple HTML emails. */
export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

@Injectable()
export class ChannelInfo {
  constructor(@Inject(CONFIG) private readonly config: AppConfig, private readonly push: PushSender, private readonly mail: MailSender, private readonly sms: SmsSender) {}
  describe() {
    return { push: this.push.name, mail: this.mail.name, sms: this.sms.name, workers: this.config.workers };
  }
}
