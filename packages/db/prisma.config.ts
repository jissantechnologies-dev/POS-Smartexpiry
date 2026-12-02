import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "prisma/config";

// Migrations and seed run as the database owner (DATABASE_URL); the API uses the
// restricted runtime role (APP_DATABASE_URL) so row-level security always applies.
const envFile = fileURLToPath(new URL("../../.env", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations", seed: "node dist/seed.js" },
  datasource: { url: process.env.DATABASE_URL ?? "" },
});
