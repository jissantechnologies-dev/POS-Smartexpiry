import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Test settings: same servers as dev, separate database (smartexpiry_test) and Redis db 1. */
const envFile = fileURLToPath(new URL("../../../.env", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const toTestDb = (url: string) => url.replace(/\/smartexpiry(\?|$)/, "/smartexpiry_test$1");

export const TEST_ENV = {
  DATABASE_URL: toTestDb(process.env.DATABASE_URL ?? "postgresql://smartexpiry:smartexpiry@127.0.0.1:5434/smartexpiry"),
  APP_DATABASE_URL: toTestDb(process.env.APP_DATABASE_URL ?? "postgresql://smartexpiry_app:smartexpiry_app@127.0.0.1:5434/smartexpiry"),
  REDIS_URL: (process.env.REDIS_URL ?? "redis://127.0.0.1:6380/0").replace(/\/\d+$/, "/1"),
  JWT_SECRET: "test-secret-test-secret-test-secret-0123456789",
  OTP_DEV_ECHO: "true",
  RATE_LIMIT: "off",
  ALERT_SCAN_MINUTES: "0",
  COOKIE_SECURE: "false",
  // Integration engine: no background sweeps (tests drive the queue), retry delays in milliseconds.
  INTEGRATION_SWEEP_SECONDS: "0",
  INTEGRATION_RETRY_SCALE: "0.001",
  QUEUE_PREFIX: "se-test",
  // Reminder engine: no timers (tests run the planner and sender with a chosen clock), console providers.
  NOTIFY_TICK_SECONDS: "0",
  PUSH_PROVIDER: "console",
  SMS_PROVIDER: "console",
  SMTP_URL: "",
};
Object.assign(process.env, TEST_ENV);
