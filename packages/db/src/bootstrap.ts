/**
 * Production bootstrap (Phase 11): the platform data a new Tier 1 or Tier 2 environment needs, and
 * nothing else. Safe to run on every deploy: it never deletes or overwrites.
 *
 *   - the GST rate table, if the table is empty
 *   - the first Super Admin, if there is none
 *
 * Reminder rules come with the migrations. Retailers register themselves; the product master grows
 * from Super Admin's imports and retailers' listings.
 *
 * Env: DATABASE_URL (owner role), SUPERADMIN_EMAIL, SUPERADMIN_NAME, SUPERADMIN_MOBILE (+91...),
 * SUPERADMIN_PASSWORD (optional: without it a random one is printed once).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { hash } from "@node-rs/argon2";
import { passwordProblem } from "@smartexpiry/shared";
import { createPrismaClient, withContext } from "./index.js";
import { seedTaxRates } from "./seed-catalogue.js";

export interface BootstrapResult { taxRates: number; superAdmin: { email: string; password: string | null } | null }

export async function bootstrap(url: string, env: NodeJS.ProcessEnv = process.env): Promise<BootstrapResult> {
  const prisma = createPrismaClient(url);
  try {
    return await withContext(prisma, { platform: true }, async (tx) => {
      const out: BootstrapResult = { taxRates: 0, superAdmin: null };
      if ((await tx.taxRate.count()) === 0) out.taxRates = await seedTaxRates(tx);

      const existing = await tx.userRole.count({ where: { role: "SUPER_ADMIN" } });
      if (existing === 0) {
        const email = env.SUPERADMIN_EMAIL?.trim().toLowerCase();
        const name = env.SUPERADMIN_NAME?.trim();
        const mobile = env.SUPERADMIN_MOBILE?.replace(/\s/g, "");
        if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("Set SUPERADMIN_EMAIL to create the first Super Admin.");
        if (!name) throw new Error("Set SUPERADMIN_NAME to create the first Super Admin.");
        if (mobile && !/^\+91[6-9]\d{9}$/.test(mobile)) throw new Error("SUPERADMIN_MOBILE must look like +919812345678.");
        const given = env.SUPERADMIN_PASSWORD;
        if (given) {
          const problem = passwordProblem(given);
          if (problem) throw new Error(`SUPERADMIN_PASSWORD: ${problem}`);
        }
        const password = given || randomBytes(18).toString("base64url");
        const user = await tx.user.create({
          data: {
            id: randomUUID(), name, email, mobile: mobile || null,
            passwordHash: await hash(password, { algorithm: 2 /* Argon2id */ }),
            emailVerifiedAt: new Date(), mobileVerifiedAt: mobile ? new Date() : null,
          },
        });
        await tx.userRole.create({ data: { userId: user.id, role: "SUPER_ADMIN" } });
        await tx.auditLog.create({ data: { tenantId: null, actorId: null, action: "platform.bootstrap", entity: "user", entityId: user.id, after: { email, role: "SUPER_ADMIN" } } });
        out.superAdmin = { email, password: given ? null : password };
      }
      return out;
    }, { timeout: 60_000 });
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL (the owner role) is not set.");
  bootstrap(url).then((r) => {
    console.log(r.taxRates ? `Loaded ${r.taxRates} GST rates (sample data: have a chartered accountant review them).` : "GST rates already present.");
    if (!r.superAdmin) console.log("A Super Admin already exists.");
    else if (r.superAdmin.password) console.log(`Created Super Admin ${r.superAdmin.email}. Password (shown once, change it after signing in): ${r.superAdmin.password}`);
    else console.log(`Created Super Admin ${r.superAdmin.email} with the password from SUPERADMIN_PASSWORD.`);
  }).catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
