/**
 * Sets up a database (Neon for the demo, or a Tier 2 Postgres): runtime role, migrations, then demo data or the production bootstrap.
 * Reads DATABASE_URL (owner, DIRECT connection) and APP_DB_PASSWORD from the environment;
 * run it through `pnpm db:provision`, which loads the git-ignored .env.deploy file.
 *
 *   node scripts/provision.mjs            role + migrations
 *   node scripts/provision.mjs --seed       ...and wipe + load the demo data (demo only)
 *   node scripts/provision.mjs --bootstrap  ...and GST rates + first Super Admin (production; never wipes)
 */
import { execSync } from "node:child_process";
import pg from "pg";

const url = process.env.DATABASE_URL;
const appPassword = process.env.APP_DB_PASSWORD;
if (!url || !appPassword) {
  console.error("Set DATABASE_URL (Neon owner, direct connection) and APP_DB_PASSWORD in .env.deploy at the repo root.");
  process.exit(1);
}
if (url.includes("-pooler.") && url.includes(".neon.tech")) {
  console.error("Use Neon's DIRECT connection string for DATABASE_URL (without -pooler). The pooled one is for the API.");
  process.exit(1);
}
if (appPassword.length < 24 || !/^[A-Za-z0-9_-]+$/.test(appPassword)) {
  console.error("APP_DB_PASSWORD: use 24+ letters, digits, - or _ (no quotes or symbols that need escaping in a URL).");
  process.exit(1);
}

const client = new pg.Client({ connectionString: url });
await client.connect();
const db = (await client.query("SELECT current_database() AS db, current_user AS me")).rows[0];
const me = (await client.query("SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = current_user")).rows[0];
console.log(`Database ${db.db} as ${db.me} (bypass RLS: ${me.rolbypassrls || me.rolsuper})`);
if (!me.rolbypassrls && !me.rolsuper) {
  // The two SECURITY DEFINER functions (login lookup, membership check) run as the owner
  // and must see across tenants. Without BYPASSRLS, sign-in would find no users.
  console.error("The owner role lacks BYPASSRLS. Use the role Neon created with the project (e.g. neondb_owner).");
  process.exit(1);
}

const exists = (await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'smartexpiry_app'")).rowCount > 0;
const verb = exists ? "ALTER" : "CREATE";
// Only a superuser may even restate SUPERUSER in ALTER ROLE (Neon), and new roles are NOSUPERUSER by default.
await client.query(`${verb} ROLE smartexpiry_app LOGIN PASSWORD '${appPassword}' ${exists ? "" : "NOSUPERUSER "}NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
await client.query(`GRANT CONNECT ON DATABASE "${db.db}" TO smartexpiry_app`);
console.log(`${exists ? "Updated" : "Created"} runtime role smartexpiry_app (no BYPASSRLS).`);

// Tier 2 monitoring (postgres-exporter): reads statistics only, never data.
const monitorPassword = process.env.MONITOR_DB_PASSWORD;
if (monitorPassword) {
  if (!/^[A-Za-z0-9_-]{24,}$/.test(monitorPassword)) { console.error("MONITOR_DB_PASSWORD: use 24+ letters, digits, - or _."); process.exit(1); }
  const m = (await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'smartexpiry_monitor'")).rowCount > 0;
  await client.query(`${m ? "ALTER" : "CREATE"} ROLE smartexpiry_monitor LOGIN PASSWORD '${monitorPassword}' ${m ? "" : "NOSUPERUSER "}NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
  await client.query("GRANT pg_monitor TO smartexpiry_monitor");
  await client.query(`GRANT CONNECT ON DATABASE "${db.db}" TO smartexpiry_monitor`);
  console.log("Monitoring role smartexpiry_monitor ready (pg_monitor only).");
}
// Per-query timings for finding slow queries (docs/runbooks/incident-response.md#slow). Needs the
// library preloaded to collect anything (Tier 2 compose, Neon); harmless where it is not.
try {
  await client.query("CREATE EXTENSION IF NOT EXISTS pg_stat_statements");
} catch (e) {
  console.warn(`pg_stat_statements not available: ${e.message}`);
}
await client.end();

const run = (cmd, extra = {}) => execSync(cmd, { stdio: "inherit", env: { ...process.env, ...extra } });
run("npx prisma migrate deploy");
if (process.argv.includes("--seed")) {
  run("node dist/seed.js", { SEED_ALLOW_REMOTE: "yes" });
}

if (process.argv.includes("--bootstrap")) run("node dist/bootstrap.js");

// Neon: the API uses the POOLED host. Self-hosted (Tier 2): the same host, through the compose network.
const appUrl = new URL(url);
appUrl.username = "smartexpiry_app";
appUrl.password = "<APP_DB_PASSWORD>";
if (appUrl.hostname.endsWith(".neon.tech")) appUrl.hostname = appUrl.hostname.replace(/^([^.]+)/, "$1-pooler");
console.log("\nDone. Set the API's APP_DATABASE_URL to the runtime role, i.e.:");
console.log(`  ${appUrl.toString()}`);
