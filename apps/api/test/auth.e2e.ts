import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LOGINS, PASSWORD, refreshCookie, startHarness, type Harness } from "./harness.js";

let h: Harness;
beforeAll(async () => { h = await startHarness(); });
afterAll(async () => { await h.close(); });

describe("staff sign-in", () => {
  it("signs in by email and by mobile, and sends each role to its home", async () => {
    const admin = await h.login(LOGINS.freshAdmin);
    expect(admin.me.home).toBe("/retail");
    expect(admin.me.activeTenant.legalName).toBe("FreshMart Stores Pvt Ltd");
    expect(admin.cookie).toMatch(/^se_rt=/);

    const cashier = await h.login("98450 00103");
    expect(cashier.me.home).toBe("/pos");
    expect(cashier.me.roles).toEqual([expect.objectContaining({ role: "CASHIER", storeName: "Koramangala" })]);

    const sa = await h.login(LOGINS.superAdmin);
    expect(sa.me).toMatchObject({ home: "/admin", platform: true, activeTenant: null });
  });

  it("gives the same answer for an unknown login and a wrong password", async () => {
    const a = await h.http().post("/api/v1/auth/login").send({ login: "nobody@example.com", password: "whatever-password" });
    const b = await h.http().post("/api/v1/auth/login").send({ login: LOGINS.indManager, password: "wrong-password!" });
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.body.code).toBe("INVALID_CREDENTIALS");
    expect(b.body.detail).toBe(a.body.detail);
    expect(a.headers["content-type"]).toContain("application/problem+json");
  });

  it("locks a login for 15 minutes after five failures", async () => {
    for (let i = 0; i < 5; i++) {
      await h.http().post("/api/v1/auth/login").send({ login: LOGINS.annaAdmin, password: "wrong-password!" });
    }
    const res = await h.http().post("/api/v1/auth/login").send({ login: LOGINS.annaAdmin, password: PASSWORD });
    expect(res.status).toBe(429);
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
  });

  it("rejects requests without a valid bearer token", async () => {
    expect((await h.http().get("/api/v1/stores")).status).toBe(401);
    const bad = await h.http().get("/api/v1/stores").set("authorization", "Bearer not.a.jwt");
    expect(bad.status).toBe(401);
  });
});

describe("sessions", () => {
  it("rotates the refresh token and detects reuse of an old one", async () => {
    const s = await h.login(LOGINS.krmManager);
    const r1 = await h.http().post("/api/v1/auth/refresh").set("cookie", s.cookie);
    expect(r1.status).toBe(200);
    const next = refreshCookie(r1);
    expect(next).not.toBe(s.cookie);

    // Within the grace window, an old token is a tab race, not theft.
    const race = await h.http().post("/api/v1/auth/refresh").set("cookie", s.cookie);
    expect(race.status).toBe(409);
    expect(race.body.code).toBe("REFRESH_RACE");

    const r2 = await h.http().post("/api/v1/auth/refresh").set("cookie", next);
    expect(r2.status).toBe(200);
    // The newest access token works until the session is ended.
    const me = await h.http().get("/api/v1/auth/me").set("authorization", `Bearer ${r2.body.accessToken}`);
    expect(me.status).toBe(200);
  });

  it("ends the session on sign-out, including its current access token", async () => {
    const s = await h.login(LOGINS.krmCashier);
    expect((await s.get("/auth/me")).status).toBe(200);
    const out = await h.http().post("/api/v1/auth/logout").set("cookie", s.cookie);
    expect(out.status).toBe(204);
    const after = await s.get("/auth/me");
    expect(after.status).toBe(401);
    expect(after.body.code).toBe("SESSION_ENDED");
    expect((await h.http().post("/api/v1/auth/refresh").set("cookie", s.cookie)).status).toBe(401);
  });
});

describe("tenant switching", () => {
  it("lets a person who works for two businesses switch between them", async () => {
    // FreshMart hires Meena, who already manages a store for Annapoorna: her login is reused.
    const fresh = await h.login(LOGINS.freshAdmin);
    const krm = (await fresh.get("/stores")).body.find((s: any) => s.code === "KRM");
    const add = await fresh.post("/users", { name: "Meena Raman", mobile: "9443000202", role: "CASHIER", storeId: krm.id });
    expect(add.status).toBe(201);
    expect(add.body.existingAccount).toBe(true);

    const meena = await h.login("meena@annapoorna.in");
    expect(meena.me.activeTenant.legalName).toBe("Annapoorna Supermarket");
    expect(meena.me.memberships.map((m: any) => m.legalName).sort()).toEqual(["Annapoorna Supermarket", "FreshMart Stores Pvt Ltd"]);

    const freshId = meena.me.memberships.find((m: any) => m.legalName.startsWith("FreshMart")).tenantId;
    const sw = await h.http().post("/api/v1/auth/switch-tenant")
      .set("authorization", `Bearer ${meena.token}`).set("cookie", meena.cookie).send({ tenantId: freshId });
    expect(sw.status).toBe(200);
    expect(sw.body.me.activeTenant.legalName).toBe("FreshMart Stores Pvt Ltd");
    expect(sw.body.me.home).toBe("/pos");

    // In FreshMart she is a cashier at Koramangala only.
    const stores = await h.http().get("/api/v1/stores").set("authorization", `Bearer ${sw.body.accessToken}`);
    expect(stores.body.map((s: any) => s.code)).toEqual(["KRM"]);
  });

  it("refuses to switch into a business the user has no role in", async () => {
    const fresh = await h.login(LOGINS.freshAdmin);
    const other = await h.login("aditi@dailyneeds.co.in");
    const res = await h.http().post("/api/v1/auth/switch-tenant")
      .set("authorization", `Bearer ${fresh.token}`).set("cookie", fresh.cookie).send({ tenantId: other.me.activeTenant.id });
    expect(res.status).toBe(403);
  });
});

describe("one-time codes", () => {
  it("signs a customer in with an SMS code and keeps them out of staff routes", async () => {
    const otp = await h.http().post("/api/v1/auth/otp").send({ mobile: "98450 12345", purpose: "CUSTOMER_LOGIN" });
    expect(otp.status).toBe(200);
    expect(otp.body.devCode).toMatch(/^\d{6}$/);

    const wrong = await h.http().post("/api/v1/auth/customer/verify").send({ mobile: "9845012345", code: otp.body.devCode === "000000" ? "111111" : "000000" });
    expect(wrong.body.code).toBe("OTP_INVALID");

    const ok = await h.http().post("/api/v1/auth/customer/verify").send({ mobile: "9845012345", code: otp.body.devCode });
    expect(ok.status).toBe(200);
    expect(ok.body.me).toMatchObject({ kind: "customer", customer: { name: "Priya Menon" } });
    const token = ok.body.accessToken;

    expect((await h.http().get("/api/v1/me").set("authorization", `Bearer ${token}`)).status).toBe(200);
    expect((await h.http().get("/api/v1/stores").set("authorization", `Bearer ${token}`)).status).toBe(403);

    // Codes are single-use.
    const again = await h.http().post("/api/v1/auth/customer/verify").send({ mobile: "9845012345", code: otp.body.devCode });
    expect(again.body.code).toBe("OTP_EXPIRED");
  });

  it("keeps staff out of customer routes", async () => {
    const staff = await h.login(LOGINS.freshAdmin);
    expect((await staff.get("/me")).status).toBe(403);
  });

  it("limits how often codes can be sent to one number", async () => {
    const first = await h.http().post("/api/v1/auth/otp").send({ mobile: "9000000001", purpose: "CUSTOMER_LOGIN" });
    expect(first.status).toBe(200);
    const tooSoon = await h.http().post("/api/v1/auth/otp").send({ mobile: "9000000001", purpose: "CUSTOMER_LOGIN" });
    expect(tooSoon.status).toBe(429);
    expect(tooSoon.body.code).toBe("OTP_TOO_SOON");
  });

  it("resets a staff password by SMS and ends their other sessions", async () => {
    const old = await h.login(LOGINS.indManager);
    const otp = await h.http().post("/api/v1/auth/otp").send({ mobile: "9845000105", purpose: "PASSWORD_RESET" });
    const reset = await h.http().post("/api/v1/auth/password/reset").send({ mobile: "9845000105", code: otp.body.devCode, newPassword: "a-brand-new-passphrase" });
    expect(reset.status).toBe(204);
    expect((await old.get("/auth/me")).status).toBe(401);
    await expect(h.login(LOGINS.indManager)).rejects.toThrow();
    const fresh = await h.login(LOGINS.indManager, "a-brand-new-passphrase");
    expect(fresh.me.roles[0].storeName).toBe("Indiranagar");
  });

  it("answers the same for a reset request to an unknown number", async () => {
    const res = await h.http().post("/api/v1/auth/otp").send({ mobile: "9111111111", purpose: "PASSWORD_RESET" });
    expect(res.status).toBe(200);
    expect(res.body.sent).toBe(true);
    expect(res.body.devCode).toBeUndefined();
  });
});
