/** UC-01 onboarding, approval lifecycle, plan limits and role rules. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LOGINS, startHarness, type Harness, type Session } from "./harness.js";

let h: Harness;
let sa: Session;
beforeAll(async () => {
  h = await startHarness();
  sa = await h.login(LOGINS.superAdmin);
});
afterAll(async () => { await h.close(); });

const registration = (code: string, over: Record<string, unknown> = {}) => ({
  legalName: "Sri Lakshmi Provision Stores", gstin: "29AAPFU0939F1ZR", contactName: "Ramesh Gowda",
  mobile: "9845099001", email: "ramesh@srilakshmistores.in", password: "provision-store-2026", otpCode: code,
  offering: "POS", hostingTier: "PILOT", acceptTerms: true,
  store: { name: "Sri Lakshmi – Saraswathipuram", address: "12, 4th Main Road", city: "Mysuru", stateCode: "29", pincode: "570009" },
  ...over,
});

describe("retailer onboarding", () => {
  let tenantId: string;
  let owner: Session;

  it("validates GSTIN, state and terms before anything is created", async () => {
    const bad = await h.http().post("/api/v1/registrations").send(registration("123456", { gstin: "29AAPFU0939F1ZX" }));
    expect(bad.status).toBe(400);
    expect(bad.body.errors[0].field).toBe("gstin");
    const wrongState = await h.http().post("/api/v1/registrations").send(registration("123456", { store: { ...registration("1").store, stateCode: "33" } }));
    expect(wrongState.body.errors[0].field).toBe("store.stateCode");
    const noTerms = await h.http().post("/api/v1/registrations").send(registration("123456", { acceptTerms: false }));
    expect(noTerms.body.errors.map((e: any) => e.field)).toContain("acceptTerms");
  });

  it("needs a valid SMS code for the owner's mobile", async () => {
    const res = await h.http().post("/api/v1/registrations").send(registration("000000"));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("OTP_EXPIRED");
  });

  it("registers a pending business with its first store, plan and owner", async () => {
    const otp = await h.http().post("/api/v1/auth/otp").send({ mobile: "9845099001", purpose: "REGISTER" });
    const res = await h.http().post("/api/v1/registrations").send(registration(otp.body.devCode));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: "PENDING", plan: "PILOT" });
    tenantId = res.body.tenantId;
  });

  it("refuses a second registration with the same GSTIN or login", async () => {
    const otp = await h.http().post("/api/v1/auth/otp").send({ mobile: "9845099002", purpose: "REGISTER" });
    const res = await h.http().post("/api/v1/registrations").send(registration(otp.body.devCode, { mobile: "9845099002", email: "other@srilakshmistores.in" }));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("GSTIN_TAKEN");
    const dupLogin = await h.http().post("/api/v1/registrations").send(registration("123456", { gstin: "29AABCS1429B1ZQ" }));
    expect(dupLogin.body.code).toBe("LOGIN_TAKEN");
  });

  it("lets the owner sign in but keeps tenant features closed until approval", async () => {
    owner = await h.login("ramesh@srilakshmistores.in", "provision-store-2026");
    expect(owner.me.home).toBe("/pending");
    expect(owner.me.activeTenant.status).toBe("PENDING");
    expect((await owner.get("/tenant")).status).toBe(200);
    const stores = await owner.get("/stores");
    expect(stores.status).toBe(403);
    expect(stores.body.code).toBe("TENANT_PENDING");
  });

  it("shows the registration to the Super Admin, who approves it into a 90-day trial", async () => {
    const pending = await sa.get("/admin/tenants?status=PENDING");
    expect(pending.body.items.map((t: any) => t.legalName)).toContain("Sri Lakshmi Provision Stores");

    const ok = await sa.post(`/admin/tenants/${tenantId}/status`, { action: "approve" });
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe("TRIAL");
    const days = (new Date(ok.body.subscription.trialEndsAt).getTime() - Date.now()) / 86_400_000;
    expect(Math.round(days)).toBe(90);

    const again = await sa.post(`/admin/tenants/${tenantId}/status`, { action: "approve" });
    expect(again.body.code).toBe("INVALID_TRANSITION");

    const stores = await owner.get("/stores");
    expect(stores.status).toBe(200);
    expect(stores.body).toHaveLength(1);
  });

  it("enforces the plan's store and user limits", async () => {
    const store = await owner.post("/stores", { code: "KVP", name: "Kuvempunagar", city: "Mysuru", stateCode: "29" });
    expect(store.status).toBe(409);
    expect(store.body.code).toBe("PLAN_LIMIT");

    const storeId = (await owner.get("/stores")).body[0].id;
    for (let i = 0; i < 4; i++) {
      const r = await owner.post("/users", { name: `Staff ${i}`, mobile: `98450990${10 + i}`, password: "temporary-pass-123", role: "CASHIER", storeId });
      expect(r.status).toBe(201);
    }
    const sixth = await owner.post("/users", { name: "One too many", mobile: "9845099020", password: "temporary-pass-123", role: "CASHIER", storeId });
    expect(sixth.body.code).toBe("PLAN_LIMIT");

    const upgraded = await sa.patch(`/admin/tenants/${tenantId}/subscription`, { plan: "RETAIL", hostingTier: "SHARED" });
    expect(upgraded.body).toMatchObject({ plan: "RETAIL", storeLimit: 10 });
    expect((await owner.post("/stores", { code: "KVP", name: "Kuvempunagar", city: "Mysuru", stateCode: "29" })).status).toBe(201);
  });

  it("cuts access the moment a business is suspended, and restores it", async () => {
    const s = await sa.post(`/admin/tenants/${tenantId}/status`, { action: "suspend", reason: "Unpaid invoice" });
    expect(s.body.status).toBe("SUSPENDED");
    const blocked = await owner.get("/stores");
    expect(blocked.body.code).toBe("TENANT_INACTIVE");
    expect((await owner.get("/auth/me")).body.home).toBe("/pending");

    const r = await sa.post(`/admin/tenants/${tenantId}/status`, { action: "reactivate" });
    expect(r.body.status).toBe("TRIAL"); // trial hasn't ended yet
    expect((await owner.get("/stores")).status).toBe(200);
  });

  it("requires a reason to reject or suspend", async () => {
    const res = await sa.post(`/admin/tenants/${tenantId}/status`, { action: "suspend" });
    expect(res.status).toBe(400);
  });

  it("records every step in the audit log", async () => {
    const audit = await sa.get(`/admin/audit?tenantId=${tenantId}`);
    const actions = audit.body.items.map((a: any) => a.action);
    expect(actions).toEqual(expect.arrayContaining([
      "tenant.register", "tenant.approve", "subscription.update", "store.create", "user.role.grant", "tenant.suspend", "tenant.reactivate",
    ]));
  });
});

describe("staff roles inside a business", () => {
  let admin: Session;
  let manager: Session;
  let cashier: Session;
  let stores: Record<string, string>;

  beforeAll(async () => {
    [admin, manager, cashier] = await Promise.all([h.login(LOGINS.freshAdmin), h.login(LOGINS.krmManager), h.login(LOGINS.krmCashier)]);
    stores = Object.fromEntries((await admin.get("/stores")).body.map((s: any) => [s.code, s.id]));
  });

  it("shows a store manager only their own store and its staff", async () => {
    expect((await manager.get("/stores")).body.map((s: any) => s.code)).toEqual(["KRM"]);
    const staff = (await manager.get("/users")).body;
    expect(staff.flatMap((u: any) => u.roles.map((r: any) => r.store?.code))).toEqual(expect.arrayContaining(["KRM"]));
    expect(staff.flatMap((u: any) => u.roles.map((r: any) => r.store?.code))).not.toContain("IND");
  });

  it("lets a store manager add a cashier at their store only", async () => {
    const ok = await manager.post("/users", { name: "Anil Kumar", mobile: "9845000199", password: "temporary-pass-123", role: "CASHIER", storeId: stores.KRM });
    expect(ok.status).toBe(201);
    expect(ok.body.existingAccount).toBe(false);
    const otherStore = await manager.post("/users", { name: "Bala", mobile: "9845000198", password: "temporary-pass-123", role: "CASHIER", storeId: stores.IND });
    expect(otherStore.status).toBe(403);
    const promote = await manager.post("/users", { name: "Chitra", mobile: "9845000197", password: "temporary-pass-123", role: "STORE_MANAGER", storeId: stores.KRM });
    expect(promote.status).toBe(403);
  });

  it("keeps cashiers away from staff management and settings", async () => {
    expect((await cashier.get("/users")).status).toBe(403);
    expect((await cashier.patch("/tenant/settings", { fefo: "OFF" })).status).toBe(403);
    expect((await cashier.get("/stores")).body.map((s: any) => s.code)).toEqual(["KRM"]);
  });

  it("applies role removal on the very next request", async () => {
    const staff = (await admin.get("/users")).body;
    const ravi = staff.find((u: any) => u.email === LOGINS.krmCashier);
    const del = await admin.del(`/users/${ravi.id}/roles/${ravi.roles[0].id}`);
    expect(del.status).toBe(204);
    const after = await cashier.get("/auth/me");
    expect(after.status).toBe(401);
    expect(after.body.code).toBe("ACCOUNT_DISABLED");
  });

  it("never removes the last Retailer Admin, and admins can't demote themselves", async () => {
    const staff = (await admin.get("/users")).body;
    const me = staff.find((u: any) => u.isYou);
    const self = await admin.del(`/users/${me.id}/roles/${me.roles[0].id}`);
    expect(self.status).toBe(403);
  });

  it("validates settings and records the change", async () => {
    const bad = await admin.patch("/tenant/settings", { invoiceFormat: "NO-SEQUENCE" });
    expect(bad.status).toBe(400);
    const ok = await admin.patch("/tenant/settings", { fefo: "STRICT", offlineHours: 12 });
    expect(ok.body).toMatchObject({ fefo: "STRICT", offlineHours: 12, rounding: "NEAREST_RUPEE" });
    const audit = (await admin.get("/audit?limit=5")).body.items;
    expect(audit[0]).toMatchObject({ action: "tenant.settings.update", actor: { kind: "staff", name: "Vikram Shetty" } });
  });
});
