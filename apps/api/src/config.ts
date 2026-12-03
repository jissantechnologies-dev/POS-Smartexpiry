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
  smsProvider: "console";
  otpDevEcho: boolean;
  /** Tests only: turns off per-IP request throttling. Login lockout and OTP limits still apply. */
  rateLimit: boolean;
  isProduction: boolean;
  /** Client demo: production hardening, but SMS codes are shown on screen because no SMS provider exists until Phase 9. */
  demoMode: boolean;
  /** Proxies in front of the API (Render adds one, a Vercel rewrite another). Decides which client IP rate limits see. */
  trustProxyHops: number;
  /** Minutes between alert scans of every tenant (0 = off; tests). The worker takes this over in Phase 9. */
  alertScanMinutes: number;
}

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set. Copy .env.example to .env at the repo root.`);
  return v;
}

export function loadConfig(): AppConfig {
  const isProduction = process.env.NODE_ENV === "production";
  const secret = required("JWT_SECRET");
  if (secret.length < 32) throw new Error("JWT_SECRET must be at least 32 characters.");
  if (isProduction && secret.startsWith("change-me")) throw new Error("JWT_SECRET still has the example value.");
  const demoMode = process.env.DEMO_MODE === "true";
  const otpDevEcho = process.env.OTP_DEV_ECHO === "true";
  if (isProduction && otpDevEcho && !demoMode) throw new Error("OTP_DEV_ECHO must not be enabled in production (except a DEMO_MODE environment).");

  const rateLimit = process.env.RATE_LIMIT !== "off";
  if (isProduction && !rateLimit) throw new Error("RATE_LIMIT=off is not allowed in production.");

  return {
    port: Number(process.env.API_PORT ?? process.env.PORT ?? 3000),
    webOrigin: (process.env.WEB_ORIGIN ?? "http://localhost:5173").split(",").map((s) => s.trim()),
    appDatabaseUrl: required("APP_DATABASE_URL"),
    redisUrl: required("REDIS_URL"),
    jwtSecret: new TextEncoder().encode(secret),
    accessTtlSec: Number(process.env.ACCESS_TOKEN_TTL_SEC ?? 900),
    refreshTtlDays: Number(process.env.REFRESH_TOKEN_TTL_DAYS ?? 30),
    cookieSecure: process.env.COOKIE_SECURE !== "false",
    smsProvider: "console",
    otpDevEcho,
    rateLimit,
    isProduction,
    demoMode,
    trustProxyHops: Number(process.env.TRUST_PROXY_HOPS ?? 1),
    alertScanMinutes: Number(process.env.ALERT_SCAN_MINUTES ?? 15),
  };
}

export const CONFIG = Symbol("CONFIG");
