import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { TEST_ENV } from "./env.js";

/** Brings the test database to the latest migration once per run. */
export default function setup() {
  const dbDir = fileURLToPath(new URL("../../../packages/db", import.meta.url));
  execSync("npx prisma migrate deploy", { cwd: dbDir, env: { ...process.env, DATABASE_URL: TEST_ENV.DATABASE_URL }, stdio: "pipe" });
}
