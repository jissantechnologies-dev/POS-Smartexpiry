/**
 * Phase 8: customer app API. Sign-in from the app, households and family sharing, household
 * items (scan, GS1, OCR-confirmed and manual dates, partial use, waste summary), consent to
 * link a retailer's bills (in the app and at the till), revocation, batch-correction fan-out,
 * data export and erasure, and isolation between households.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { computeSale } from "@smartexpiry/shared";
import { LOGINS, startHarness, type Harness, type Session } from "./harness.js";
import { todayIst } from "../src/catalogue/common.js";

type Shopper = Session & { refreshToken: string };
let h: Harness;
let priya: Shopper, arjun: Shopper, rahul: Shopper;
let vikram: Session, ravi: Session, karthik: Session;
let freshId: string, annaId: string, menonHome: string;
const MOBILE = { priya: "+919845012345", arjun: "+919845012346", rahul: "+919845098765", neha: "+919845011111" };
const GS1_MAGGI = "(01)08901058000290(17)270331(10)MG25K05";

beforeAll(async () => {
  h = await startHarness();
  [priya, arjun, rahul] = await Promise.all([h.shopper(MOBILE.priya), h.shopper(MOBILE.arjun), h.shopper(MOBILE.rahul)]);
  [vikram, ravi, karthik] = await Promise.all([h.login(LOGINS.freshAdmin), h.login(LOGINS.krmCashier), h.login(LOGINS.annaAdmin)]);
  freshId = vikram.me.activeTenant.id;
  annaId = karthik.me.activeTenant.id;
  menonHome = priya.me.customer.householdId;
});
afterAll(async () => { await h.close(); });

describe("signing in from the app", () => {
  it("returns the refresh token in the body for the app, and a cookie for the web", async () => {
    expect(priya.refreshToken).toMatch(/.{20,}/);
    expect(priya.me).toMatchObject({ kind: "customer", customer: { mobile: MOBILE.priya, name: "Priya Menon", householdId: expect.any(String) } });
    const r = await h.http().post("/api/v1/auth/refresh").set("x-client", "app").send({ refreshToken: priya.refreshToken });
    expect(r.status).toBe(200);
    expect(r.body.refreshToken).not.toBe(priya.refreshToken);
    priya = { ...priya, refreshToken: r.body.refreshToken };
    // Without the app header the body token is ignored (web uses the HttpOnly cookie).
    expect((await h.http().post("/api/v1/auth/refresh").send({ refreshToken: r.body.refreshToken })).status).toBe(401);
  });

  it("gives a new shopper their own household on first sign-in", async () => {
    const neha = await h.shopper(MOBILE.neha, "Neha Gupta");
    const hs = (await neha.get("/me/households")).body;
    expect(hs).toHaveLength(1);
    expect(hs[0]).toMatchObject({ name: "Neha's home", isDefault: true, isOwner: true, activeItems: 0 });
    expect(hs[0].members[0]).toMatchObject({ isMe: true, role: "OWNER", remindDays: [3, 1] });
  });

  it("keeps staff and shoppers apart", async () => {
    expect((await priya.get("/stores")).status).toBe(403);
    expect((await vikram.get("/me/items")).status).toBe(403);
  });
});

describe("household inventory", () => {
  it("lists a shared inventory with linked bills, batch expiries and 'expiry needed' items", async () => {
    const res = (await priya.get("/me/items")).body;
    expect(res.household.name).toBe("Menon home");
    const items = res.items;
    const butter = items.find((i: any) => i.name.startsWith("Amul Butter"));
    expect(butter).toMatchObject({ expirySource: "RETAILER_BATCH", boughtAt: "FreshMart Stores Pvt Ltd", linked: true, storage: "FRIDGE" });
    expect(butter.batchNo).toBeTruthy();
    expect(items.find((i: any) => i.name.startsWith("Homemade ghee"))).toMatchObject({ expiryDate: null, bucket: "needs_date" });
    expect(items.find((i: any) => i.name === "Whole wheat bread").bucket).toBe("expired");
    // Soonest first, undated at the top.
    expect(items[0].expiryDate).toBeNull();
    // Arjun sees the same shelf.
    const theirs = (await arjun.get("/me/items")).body.items.map((i: any) => i.id).sort();
    expect(theirs).toEqual(items.map((i: any) => i.id).sort());
  });

  it("looks up a scanned GS1 code: product, expiry and batch", async () => {
    const r = (await priya.get(`/me/lookup?code=${encodeURIComponent(GS1_MAGGI)}`)).body;
    expect(r).toMatchObject({ kind: "gs1", gtin: "08901058000290", gs1: { expiry: "2027-03-31", batch: "MG25K05" }, product: { brand: "Nestlé" } });
    expect(r.previous.name).toContain("Maggi");
    const plain = (await priya.get("/me/lookup?code=8901262150040")).body;
    expect(plain).toMatchObject({ kind: "gtin", gs1: null, suggestedStorage: "FRIDGE" });
  });

  it("adds items with a GS1, OCR-confirmed or manual date, and never invents one", async () => {
    const gs1 = await priya.post("/me/items", { code: GS1_MAGGI, name: "Maggi Masala 280 g", qty: 2, pricePaise: 11200 });
    expect(gs1.status).toBe(201);
    expect(gs1.body).toMatchObject({ expiryDate: "2027-03-31", expirySource: "GS1", batchNo: "MG25K05", qty: 2 });

    const ocr = await arjun.post("/me/items", { name: "Paneer 200 g", storage: "FRIDGE", expiryDate: "2026-12-30", expirySource: "OCR_CONFIRMED" });
    expect(ocr.body).toMatchObject({ expirySource: "OCR_CONFIRMED", storage: "FRIDGE" });

    const none = await arjun.post("/me/items", { name: "Pickle jar" });
    expect(none.body).toMatchObject({ expiryDate: null, expirySource: null, bucket: "needs_date" });

    expect((await priya.post("/me/items", { name: "X", expiryDate: "2027-01-01" })).body.errors[0].field).toBe("expirySource");
    expect((await priya.post("/me/items", { name: "X", expiryDate: "2027-01-01", expirySource: "GS1", code: GS1_MAGGI })).body.errors[0].field).toBe("expirySource");
    expect((await priya.post("/me/items", { name: "X", expiryDate: "2099-01-01", expirySource: "MANUAL" })).body.errors[0].field).toBe("expiryDate");
    // A shopper can't claim a retailer's batch as the source.
    expect((await priya.post("/me/items", { name: "X", expiryDate: "2027-01-01", expirySource: "RETAILER_BATCH" })).status).toBe(400);
  });

  it("uses part of an item, then the rest, and undo puts it back (FR-APP-05)", async () => {
    const spinach = (await priya.get("/me/items")).body.items.find((i: any) => i.name.startsWith("Spinach"));
    expect(spinach).toMatchObject({ qty: 0.25, uom: "KG" });
    const part = await priya.post(`/me/items/${spinach.id}/use`, { qty: 0.1 });
    expect(part.body).toMatchObject({ qty: 0.15, status: "ACTIVE" });
    expect((await priya.post(`/me/items/${spinach.id}/use`, { qty: 1 })).body.errors[0].field).toBe("qty");
    const rest = await arjun.post(`/me/items/${spinach.id}/use`, {});
    expect(rest.body).toMatchObject({ status: "CONSUMED", qty: 0.15 });
    expect((await priya.post(`/me/items/${spinach.id}/use`, {})).body.code).toBe("ITEM_NOT_ACTIVE");
    expect((await priya.post(`/me/items/${spinach.id}/restore`)).body.status).toBe("ACTIVE");
    const detail = (await priya.get(`/me/items/${spinach.id}`)).body;
    expect(detail.events.map((e: any) => e.kind)).toEqual(["RESTORED", "CONSUMED", "CONSUMED", "ADDED"]);
    expect(detail.events[1]).toMatchObject({ by: "Arjun Menon", qty: 0.15, valuePaise: 900 });
  });

  it("records expiry changes with who and why", async () => {
    const ghee = (await priya.get("/me/items")).body.items.find((i: any) => i.name.startsWith("Homemade ghee"));
    const res = await priya.put(`/me/items/${ghee.id}/expiry`, { date: "2027-02-28", source: "MANUAL", reason: "Amma says three months" });
    expect(res.body).toMatchObject({ expiryDate: "2027-02-28", expirySource: "MANUAL", bucket: "later" });
    const d = (await arjun.get(`/me/items/${ghee.id}`)).body;
    expect(d.expiryChanges[0]).toMatchObject({ from: null, to: "2027-02-28", by: "Priya Menon", reason: "Amma says three months" });
  });

  it("summarises the month: used, wasted, and saved close to expiry (FR-APP-08)", async () => {
    const bread = (await priya.get("/me/items")).body.items.find((i: any) => i.name === "Whole wheat bread");
    await priya.post(`/me/items/${bread.id}/discard`, {});
    const s = (await priya.get("/me/summary")).body;
    expect(s.month).toBe(todayIst().slice(0, 7));
    expect(s.wasted.valuePaise).toBeGreaterThanOrEqual(5500);
    expect(s.consumed.items).toBeGreaterThan(0);
    expect(s.savedNearExpiry.valuePaise).toBeLessThanOrEqual(s.consumed.valuePaise);
    expect(s.months).toHaveLength(6);
    expect(s.usedPct).toBeGreaterThan(0);
  });

  it("moves an item and keeps the history (fridge, freezer, pantry)", async () => {
    const peas = (await priya.get("/me/items")).body.items.find((i: any) => i.name.startsWith("Frozen green peas"));
    expect((await priya.patch(`/me/items/${peas.id}`, { storage: "FRIDGE" })).body.storage).toBe("FRIDGE");
    expect((await priya.get(`/me/items/${peas.id}`)).body.events[0].kind).toBe("MOVED");
  });
});

describe("households are private", () => {
  it("hides one household's items from another shopper", async () => {
    const mine = (await priya.get("/me/items")).body.items[0].id;
    expect((await rahul.get(`/me/items/${mine}`)).status).toBe(404);
    expect((await rahul.post(`/me/items/${mine}/use`, {})).status).toBe(404);
    expect((await rahul.get(`/me/items?householdId=${menonHome}`)).status).toBe(404);
    expect((await rahul.post("/me/items", { householdId: menonHome, name: "Sneaky" })).status).toBe(404);
    const theirs = (await rahul.get("/me/items")).body.items.map((i: any) => i.name);
    expect(theirs).toEqual(["Amul Gold Milk 1 L"]);
  });

  it("shows family members' numbers masked", async () => {
    const hs = (await priya.get("/me/households")).body.find((x: any) => x.id === menonHome);
    const a = hs.members.find((m: any) => m.name === "Arjun Menon");
    expect(a.mobile).toBe("98450 •••46");
    expect(a.remindDays).toBeUndefined(); // other members' settings are theirs
    expect(hs.invites[0]).toMatchObject({ name: "Amma", mobile: "98450 •••47" });
  });
});

describe("family sharing (UC-10)", () => {
  let inviteId: string;

  it("invites by mobile; the invitee sees what they'd join", async () => {
    expect((await priya.post(`/me/households/${menonHome}/invites`, { mobile: "98450 12345" })).body.errors[0].field).toBe("mobile");
    expect((await priya.post(`/me/households/${menonHome}/invites`, { mobile: "98450 12346" })).body.errors[0].field).toBe("mobile");
    const res = await priya.post(`/me/households/${menonHome}/invites`, { mobile: "98450 98765", name: "Rahul" });
    expect(res.status).toBe(201);
    expect((await priya.post(`/me/households/${menonHome}/invites`, { mobile: "98450 98765" })).body.code).toBe("INVITE_PENDING");
    const mine = (await rahul.get("/me/invites")).body;
    expect(mine).toEqual([expect.objectContaining({ householdName: "Menon home", inviterName: "Priya Menon" })]);
    inviteId = mine[0].id;
    // Someone else can't accept it.
    expect((await arjun.post(`/me/invites/${inviteId}/accept`)).status).toBe(404);
  });

  it("joins, sees the shared shelf, and can leave again", async () => {
    const r = await rahul.post(`/me/invites/${inviteId}/accept`);
    expect(r.body.householdId).toBe(menonHome);
    expect((await rahul.get("/me/items")).body.household.name).toBe("Menon home");
    expect((await rahul.post(`/me/invites/${inviteId}/accept`)).body.code).toBe("INVITE_NOT_VALID");
    // Only the owner removes others.
    expect((await arjun.del(`/me/households/${menonHome}/members/${rahul.me.customer.id}`)).status).toBe(403);
    const left = await rahul.post(`/me/households/${menonHome}/leave`);
    expect(left.body.defaultHouseholdId).not.toBe(menonHome);
    expect((await rahul.get("/me/items")).body.items.map((i: any) => i.name)).toEqual(["Amul Gold Milk 1 L"]);
  });

  it("saves each member's own reminder settings", async () => {
    const r = await arjun.patch(`/me/households/${menonHome}/me`, { remindDays: [1, 3, 3], dailyDigest: false });
    expect(r.body).toEqual({ remindDays: [3, 1], notifyPush: true, dailyDigest: false });
    expect((await arjun.patch(`/me/households/${menonHome}/me`, { remindDays: [45] })).status).toBe(400);
  });
});

describe("linking a retailer's bills (FR-POS-08, FR-APP-07, UC-11)", () => {
  let t1: string;

  it("shows retailers only shoppers who consented to them", async () => {
    const p = (await ravi.get("/pos/customers/lookup?mobile=98450 12345")).body;
    expect(p).toMatchObject({ linked: true, name: "Priya Menon" });
    // Rahul uses the app but hasn't linked FreshMart: the till can't tell he exists.
    const r = (await ravi.get("/pos/customers/lookup?mobile=98450 98765")).body;
    expect(r).toMatchObject({ linked: false, name: null });
    const list = (await vikram.get("/sales/customers")).body;
    expect(list.find((c: any) => c.mobile === MOBILE.priya)).toMatchObject({ linked: true, linkedVia: "APP", name: "Priya Menon" });
  });

  it("takes consent at the till with a code the shopper reads out", async () => {
    const sent = await ravi.post("/pos/consents/code", { mobile: "98450 98765" });
    expect(sent.status).toBe(200);
    expect((await ravi.post("/pos/consents", { mobile: "98450 98765", code: "000000" })).body.code).toBe("OTP_INVALID");
    const ok = await ravi.post("/pos/consents", { mobile: "98450 98765", code: sent.body.devCode });
    expect(ok.body).toMatchObject({ linked: true, name: "Rahul Iyer" });
    const shops = (await rahul.get("/me/retailers")).body.retailers;
    expect(shops.find((s: any) => s.tenantId === freshId)).toMatchObject({ linked: true, channel: "POS_OTP" });
    expect((await rahul.get("/me/consents/log")).body[0]).toMatchObject({ action: "GRANTED", retailer: "FreshMart Stores Pvt Ltd", by: "STAFF" });
  });

  it("puts the next bill's items straight into the shopper's household, with the batch expiry", async () => {
    const terms = (await vikram.get("/pos/terminals")).body;
    t1 = terms.find((t: any) => t.store.code === "KRM" && t.code === "T1").id;
    await ravi.get(`/pos/terminals/${t1}/session`);
    const shift = (await ravi.post("/pos/shifts", { terminalId: t1, openingFloatPaise: 0 })).body;
    const stores = Object.fromEntries((await vikram.get("/stores")).body.map((s: any) => [s.code, s.id]));
    const snap = (await ravi.get(`/pos/snapshot?storeId=${stores.KRM}`)).body;
    const dahi = snap.items.find((i: any) => i.name.includes("Mother Dairy"));
    const ls = [{ tenantProductId: dahi.listingId, qty: 1, unitPaise: dahi.sellPaise, gstPct: dahi.gstPct }];
    const total = computeSale(ls, { sellerState: "29", supplyState: "29", billDiscountPaise: 0 }).totals.payable;
    const res = await ravi.post("/pos/sales", {
      id: randomUUID(), terminalId: t1, shiftId: shift.id, invoiceNo: "KRM-T1-000009", billedAt: new Date().toISOString(), customerMobile: "98450 98765",
      lines: ls, payments: [{ method: "UPI", amountPaise: total, reference: "123456789012" }], clientTotalPaise: total,
    });
    expect(res.status).toBe(201);
    expect(res.body.householdItems).toBe(1);
    const item = (await rahul.get("/me/items")).body.items.find((i: any) => i.name.includes("Mother Dairy"));
    expect(item).toMatchObject({ expirySource: "RETAILER_BATCH", boughtAt: "FreshMart Stores Pvt Ltd", storage: "FRIDGE", linked: true });
    expect(item.expiryDate >= todayIst()).toBe(true); // FEFO skips the expired batch
    const purchases = (await rahul.get("/me/purchases")).body;
    expect(purchases[0]).toMatchObject({ invoiceNo: "KRM-T1-000009", retailer: "FreshMart Stores Pvt Ltd", store: expect.any(String) });
    expect(purchases[0].items[0].name).toContain("Mother Dairy");
  });

  it("fans a retailer's batch correction out to households holding that batch", async () => {
    const butter = (await priya.get("/me/items")).body.items.find((i: any) => i.name.startsWith("Amul Butter"));
    const listing = (await vikram.get("/catalogue?q=Butter")).body[0];
    const batch = (await vikram.get(`/catalogue/${listing.id}`)).body.batches.find((b: any) => b.batchNo === butter.batchNo);
    const res = await vikram.patch(`/batches/${batch.id}/expiry`, { expiryDate: "2026-12-20", reason: "Supplier recalled the printed date" });
    expect(res.status).toBe(200);
    expect(res.body.householdItemsUpdated).toBeGreaterThanOrEqual(1);
    const d = (await priya.get(`/me/items/${butter.id}`)).body;
    expect(d.expiryDate).toBe("2026-12-20");
    expect(d.expiryChanges[0]).toMatchObject({ to: "2026-12-20", source: "RETAILER_BATCH", reason: "The shop corrected this batch: Supplier recalled the printed date" });
  });

  it("revoking unlinks the retailer's bills but keeps the items (UC-11)", async () => {
    const before = (await priya.get("/me/items")).body.items.filter((i: any) => i.boughtAt === "FreshMart Stores Pvt Ltd").length;
    expect((await priya.get("/me/purchases")).body.some((p: any) => p.tenantId === freshId)).toBe(true);
    const r = await priya.del(`/me/retailers/${freshId}/consent`);
    expect(r.body).toMatchObject({ linked: false });
    expect(r.body.billsUnlinked).toBeGreaterThan(0);
    expect((await priya.get("/me/purchases")).body.some((p: any) => p.tenantId === freshId)).toBe(false);
    expect((await priya.get("/me/items")).body.items.filter((i: any) => i.boughtAt === "FreshMart Stores Pvt Ltd")).toHaveLength(before);
    expect((await ravi.get("/pos/customers/lookup?mobile=98450 12345")).body).toMatchObject({ linked: false, name: null });
    expect((await vikram.get("/sales/customers")).body.find((c: any) => c.mobile === MOBILE.priya)).toMatchObject({ linked: false, name: null });
  });

  it("re-granting in the app relinks recent bills without duplicating items", async () => {
    const count = (await priya.get("/me/items")).body.items.length;
    const r = await priya.post(`/me/retailers/${freshId}/consent`, { linkRecentDays: 30 });
    expect(r.body).toMatchObject({ linked: true, itemsAdded: 0 });
    expect((await priya.get("/me/items")).body.items).toHaveLength(count);
    expect((await priya.get("/me/purchases")).body.some((p: any) => p.tenantId === freshId)).toBe(true);
    const log = (await priya.get("/me/consents/log")).body.map((e: any) => e.action);
    expect(log.slice(0, 2)).toEqual(["GRANTED", "REVOKED"]);
  });

  it("only lets a shopper link a shop that has billed their number", async () => {
    expect((await rahul.post(`/me/retailers/${annaId}/consent`, {})).status).toBe(404);
  });
});

describe("your data (DPDP)", () => {
  it("exports everything held about the shopper", async () => {
    const res = await priya.get("/me/export");
    expect(res.headers["content-disposition"]).toMatch(/attachment; filename="smartexpiry-my-data-/);
    expect(res.body.profile.mobile).toBe(MOBILE.priya);
    expect(res.body.households[0].items.length).toBeGreaterThan(5);
    expect(res.body.consents.map((c: any) => c.shop).sort()).toEqual(["Annapoorna Supermarket", "FreshMart Stores Pvt Ltd"]);
  });

  it("erases an account with a fresh code; a shared household keeps its items", async () => {
    const items = (await priya.get("/me/items")).body.items.length;
    expect((await arjun.post("/me/erase", { code: "000000" })).status).toBe(400);
    const code = (await arjun.post("/me/erase/code")).body.devCode;
    expect((await arjun.post("/me/erase", { code })).status).toBe(204);
    expect((await arjun.get("/me")).status).toBe(401);
    const hs = (await priya.get("/me/households")).body.find((x: any) => x.id === menonHome);
    expect(hs.members.map((m: any) => m.name)).toEqual(["Priya Menon"]);
    expect((await priya.get("/me/items")).body.items.length).toBe(items);
  });
});
