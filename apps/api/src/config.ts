import { ConsoleLogger } from "@nestjs/common";

/** Typed, validated configuration. The API refuses to start with a missing or weak secret. */
export interface AppConfig {
  port: number;
  webOrigin: string[];
  appDatabaseUrl: string;
  redisUrl: string;
  jwtSecret: Uint8Array;
  accessTtlSec: number;
  refreshTtlDays: number;
  cookieSecure: boolean;
  /** Phase 9: Indian SMS provider. MSG91 needs DLT-registered templates (MSG91_TEMPLATES maps message keys to template ids). */
  sms: { provider: "console" | "msg91"; msg91AuthKey: string | null; msg91Templates: Record<string, string> };
  otpDevEcho: boolean;
  /** Tests only: turns off per-IP request throttling. Login lockout and OTP limits still apply. */
  rateLimit: boolean;
  /**
   * Requests per client IP per minute, shared by every replica (Redis). A store's tills and the manager's
   * portal usually share one broadband IP, so this is per store, not per person. Login, OTP and
   * integration keys have their own, much stricter limits.
   */
  rateLimitPerMin: number;
  isProduction: boolean;
  /** Client demo: production hardening, but SMS codes are shown on screen (no DLT-registered SMS sender for the demo). */
  demoMode: boolean;
  /** Proxies in front of the API (Render adds one, a Vercel rewrite another). Decides which client IP rate limits see. */
  trustProxyHops: number;
  /** Phase 11: bearer token Prometheus sends to /metrics. Without one, /metrics is off in production. */
  metricsToken: string | null;
  /** Swagger UI at /docs. On outside production; in production only with API_DOCS=on. */
  apiDocs: boolean;
  /** Minutes between alert scans of every tenant (0 = off; tests). Runs wherever the workers run. */
  alertScanMinutes: number;
  /**
   * Background work (imports, webhooks, reminders, notifications, outbox, alert scans and digests) runs in
   * this process unless WORKERS=off; then run `node dist/worker.js` as a separate service.
   */
  workers: boolean;
  /** Phase 9 reminder engine and notifications. */
  notify: {
    /** Seconds between planner/sender/outbox passes (0 = off; tests drive them directly). */
    tickSeconds: number;
    push: { provider: "console" | "expo" | "fcm"; expoAccessToken: string | null; fcm: { projectId: string; clientEmail: string; privateKey: string } | null };
    mail: { provider: "console" | "smtp"; smtpUrl: string | null; from: string };
    /** Links in emails (the retailer portal). */
    webUrl: string;
    /** Staff alert digest, India time. */
    staffDigestAt: string;
  };
  /** Phase 7 integration engine. */
  integrations: {
    /** Run the import and webhook workers in this process (off: accept bills, process elsewhere). */
    workers: boolean;
    /** BullMQ key prefix, so environments sharing a Redis don't take each other's jobs. */
    queuePrefix: string;
    /** Multiplies retry delays; tests shrink them to milliseconds. */
    retryScale: number;
    /** Seconds between sweeps for work the queue lost (0 = off). */
    sweepSeconds: number;
    /** Allow webhooks to private and loopback addresses (development and tests only). */
    allowPrivateWebhooks: boolean;
    /** Inbound requests per connection per minute. */
    requestsPerMinute: number;
  };
}

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set. Copy .env.example to .env at the repo root.`);
  return v;
}

function parseJson(raw: string | undefined, name: string): Record<string, string> {
  if (!raw) return {};
  try { return JSON.parse(raw) as Record<string, string>; } catch { throw new Error(`${name} must be JSON, e.g. {"otp_login":"6512..."}`); }
}

/** FCM_SERVICE_ACCOUNT: the Firebase service-account JSON, raw or base64. */
function fcmAccount(raw: string): { projectId: string; clientEmail: string; privateKey: string } {
  const text = raw.trim().startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
  const j = JSON.parse(text) as { project_id?: string; client_email?: string; private_key?: string };
  if (!j.project_id || !j.client_email || !j.private_key) throw new Error("FCM_SERVICE_ACCOUNT needs project_id, client_email and private_key.");
  return { projectId: j.project_id, clientEmail: j.client_email, privateKey: j.private_key };
}

export function loadConfig(): AppConfig {
  const isProduction = process.env.NODE_ENV === "production";
  const secret = required("JWT_SECRET");
  if (secret.length < 32) throw new Error("JWT_SECRET must be at least 32 characters.");
  if (isProduction && secret.startsWith("change-me")) throw new Error("JWT_SECRET still has the example value.");
  const demoMode = process.env.DEMO_MODE === "true";
  const otpDevEcho = process.env.OTP_DEV_ECHO === "true";
  if (isProduction && otpDevEcho && !demoMode) throw new Error("OTP_DEV_ECHO must not be enabled in production (except a DEMO_MODE environment).");

  if (process.env.SMS_PROVIDER === "msg91" && !process.env.MSG91_AUTH_KEY) throw new Error("SMS_PROVIDER=msg91 needs MSG91_AUTH_KEY.");
  if (process.env.PUSH_PROVIDER === "fcm" && !process.env.FCM_SERVICE_ACCOUNT) throw new Error("PUSH_PROVIDER=fcm needs FCM_SERVICE_ACCOUNT.");

  if (process.env.METRICS_TOKEN && process.env.METRICS_TOKEN.length < 24) throw new Error("METRICS_TOKEN must be at least 24 characters.");

  const rateLimit = process.env.RATE_LIMIT !== "off";
  if (isProduction && !rateLimit) throw new Error("RATE_LIMIT=off is not allowed in production.");

  return {
    port: Number(process.env.API_PORT ?? process.env.PORT ?? 3000),
    // Outside production the Expo dev server's web build (localhost:8081) may call the API too; native apps don't need CORS.
    webOrigin: [
      ...(process.env.WEB_ORIGIN ?? "http://localhost:5173").split(",").map((s) => s.trim()),
      ...(isProduction ? [] : ["http://localhost:8081"]),
    ],
    appDatabaseUrl: required("APP_DATABASE_URL"),
    redisUrl: required("REDIS_URL"),
    jwtSecret: new TextEncoder().encode(secret),
    accessTtlSec: Number(process.env.ACCESS_TOKEN_TTL_SEC ?? 900),
    refreshTtlDays: Number(process.env.REFRESH_TOKEN_TTL_DAYS ?? 30),
    cookieSecure: process.env.COOKIE_SECURE !== "false",
    sms: {
      provider: process.env.SMS_PROVIDER === "msg91" ? "msg91" : "console",
      msg91AuthKey: process.env.MSG91_AUTH_KEY || null,
      msg91Templates: parseJson(process.env.MSG91_TEMPLATES, "MSG91_TEMPLATES"),
    },
    workers: process.env.WORKERS !== "off",
    notify: {
      tickSeconds: Number(process.env.NOTIFY_TICK_SECONDS ?? 30),
      push: {
        provider: (["expo", "fcm"].includes(process.env.PUSH_PROVIDER ?? "") ? process.env.PUSH_PROVIDER : "console") as "console" | "expo" | "fcm",
        expoAccessToken: process.env.EXPO_ACCESS_TOKEN || null,
        fcm: process.env.FCM_SERVICE_ACCOUNT ? fcmAccount(process.env.FCM_SERVICE_ACCOUNT) : null,
      },
      mail: {
        provider: process.env.SMTP_URL ? "smtp" : "console",
        smtpUrl: process.env.SMTP_URL || null,
        from: process.env.MAIL_FROM ?? "SmartExpiry <no-reply@smartexpiry.in>",
      },
      webUrl: (process.env.WEB_URL ?? process.env.WEB_ORIGIN?.split(",")[0] ?? "http://localhost:5173").replace(/\/$/, ""),
      staffDigestAt: process.env.STAFF_DIGEST_AT ?? "08:00",
    },
    otpDevEcho,
    rateLimit,
    rateLimitPerMin: Number(process.env.RATE_LIMIT_PER_MIN ?? 600),
    isProduction,
    demoMode,
    trustProxyHops: Number(process.env.TRUST_PROXY_HOPS ?? 1),
    metricsToken: process.env.METRICS_TOKEN || null,
    apiDocs: isProduction ? process.env.API_DOCS === "on" : process.env.API_DOCS !== "off",
    alertScanMinutes: Number(process.env.ALERT_SCAN_MINUTES ?? 15),
    integrations: {
      workers: process.env.WORKERS !== "off" && process.env.INTEGRATION_WORKERS !== "off",
      queuePrefix: process.env.QUEUE_PREFIX ?? "se",
      retryScale: Number(process.env.INTEGRATION_RETRY_SCALE ?? 1),
      sweepSeconds: Number(process.env.INTEGRATION_SWEEP_SECONDS ?? 60),
      allowPrivateWebhooks: !isProduction && process.env.WEBHOOK_ALLOW_PRIVATE !== "false",
      requestsPerMinute: Number(process.env.INTEGRATION_RPM ?? 600),
    },
  };
}

export const CONFIG = Symbol("CONFIG");

/** Production logs one JSON object per line (Loki and Render parse it) and leaves out debug noise. */
export function appLogger(config: AppConfig): { logger?: ConsoleLogger } {
  return config.isProduction ? { logger: new ConsoleLogger({ json: true, logLevels: ["log", "warn", "error", "fatal"] }) } : {};
}
