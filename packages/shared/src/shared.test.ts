import { computeGstLine, computeBillTotals, isValidGstin } from "./gst.js";
import { formatINR, formatINRShort } from "./money.js";
import { planReminders, ruleForShelfLife } from "./reminders.js";
import { expiryStatus, sortFefo } from "./expiry.js";

describe("GST", () => {
  it("splits intra-state tax into CGST + SGST on an MRP-inclusive price", () => {
    // ₹118 inclusive of 18% = ₹100 taxable + ₹18 tax
    const r = computeGstLine({ unitPrice: 11800, qty: 1, gstPct: 18, taxInclusive: true, sellerState: "29", supplyState: "29" });
    expect(r).toEqual({ taxable: 10000, cgst: 900, sgst: 900, igst: 0, total: 11800 });
  });
  it("uses IGST for inter-state supply", () => {
    const r = computeGstLine({ unitPrice: 10000, qty: 2, gstPct: 5, sellerState: "29", supplyState: "33" });
    expect(r.igst).toBe(1000);
    expect(r.cgst + r.sgst).toBe(0);
  });
  it("rounds the payable amount to the rupee", () => {
    const t = computeBillTotals([{ taxable: 10040, cgst: 0, sgst: 0, igst: 0, total: 10040 }]);
    expect(t.payable).toBe(10000);
    expect(t.roundOff).toBe(-40);
  });
  it("validates the GSTIN checksum", () => {
    expect(isValidGstin("27AAPFU0939F1ZV")).toBe(true);
    expect(isValidGstin("27AAPFU0939F1ZX")).toBe(false);
  });
});

describe("money", () => {
  it("formats with Indian digit grouping", () => {
    expect(formatINR(12345650)).toBe("₹1,23,456.50");
    expect(formatINRShort(42000000)).toBe("₹4.20 L");
  });
});

describe("reminders", () => {
  const purchased = new Date("2026-12-01T10:00:00Z");
  it("picks the 3–7 day rule for 5-day milk", () => {
    expect(ruleForShelfLife(5 * 24).label).toBe("3–7 days");
  });
  it("plans 3-day and 1-day reminders for a 20-day item with stable dedupe keys", () => {
    const exp = new Date("2026-12-21T18:29:59Z");
    const r = planReminders("item-1", purchased, exp, purchased);
    expect(r.map((x) => x.offsetHrs)).toEqual([72, 24]);
    expect(r[0]!.dedupeKey).toBe("item-1:v1:72h:2026-12-21");
    expect(planReminders("item-1", purchased, exp, purchased)).toEqual(r);
  });
  it("drops reminders that are already in the past", () => {
    const exp = new Date("2026-12-21T18:29:59Z");
    const now = new Date("2026-12-20T12:00:00Z");
    expect(planReminders("x", purchased, exp, now).map((x) => x.offsetHrs)).toEqual([24]);
  });
});

describe("expiry and FEFO", () => {
  const now = new Date(2026, 11, 1, 12);
  it("classifies expiry status", () => {
    expect(expiryStatus("2026-11-30", now)).toBe("expired");
    expect(expiryStatus("2026-12-01", now)).toBe("today");
    expect(expiryStatus("2026-12-05", now)).toBe("soon");
    expect(expiryStatus(null, now)).toBe("unknown");
  });
  it("orders batches earliest-expiry first and skips expired or empty ones", () => {
    const b = sortFefo(
      [
        { id: "B", expiryDate: "2026-12-04", availableQty: 36 },
        { id: "OLD", expiryDate: "2026-11-29", availableQty: 5 },
        { id: "A", expiryDate: "2026-12-02", availableQty: 4 },
        { id: "EMPTY", expiryDate: "2026-12-01", availableQty: 0 },
      ],
      now,
    );
    expect(b.map((x) => x.id)).toEqual(["A", "B"]);
  });
});

import { canGrant, homePathFor, normalizeIndianMobile, permissionsFor, storeScope, isValidPan, passwordProblem, type RoleAssignment } from "./auth.js";

describe("roles and scopes", () => {
  const T = "tenant-a";
  const admin: RoleAssignment[] = [{ role: "RETAILER_ADMIN", tenantId: T, storeId: null }];
  const manager: RoleAssignment[] = [{ role: "STORE_MANAGER", tenantId: T, storeId: "krm" }];

  it("grants permissions only in the tenant the role belongs to", () => {
    expect(permissionsFor(admin, T).has("users.manage")).toBe(true);
    expect(permissionsFor(admin, "tenant-b").size).toBe(0);
    expect(permissionsFor([{ role: "SUPER_ADMIN", tenantId: null, storeId: null }], null).has("platform.tenants.manage")).toBe(true);
  });
  it("limits a store manager to their own store", () => {
    expect(storeScope(admin, T, "users.manage")).toBe("ALL");
    expect(storeScope(manager, T, "users.manage")).toEqual(["krm"]);
    expect(storeScope(manager, T, "stores.manage")).toEqual([]);
  });
  it("lets store managers add only cashiers and stock staff at their store", () => {
    expect(canGrant(manager, T, "CASHIER", "krm")).toBe(true);
    expect(canGrant(manager, T, "CASHIER", "ind")).toBe(false);
    expect(canGrant(manager, T, "STORE_MANAGER", "krm")).toBe(false);
    expect(canGrant(admin, T, "STORE_MANAGER", "ind")).toBe(true);
    expect(canGrant(admin, T, "SUPER_ADMIN", null)).toBe(false);
  });
  it("requires a store for store-scoped roles and none for tenant-wide ones", () => {
    expect(canGrant(admin, T, "CASHIER", null)).toBe(false);
    expect(canGrant(admin, T, "RETAILER_ADMIN", "krm")).toBe(false);
  });
  it("sends each role to its home screen", () => {
    expect(homePathFor(["CASHIER"])).toBe("/pos");
    expect(homePathFor(["CASHIER", "STORE_MANAGER"])).toBe("/retail");
    expect(homePathFor(["SUPER_ADMIN"])).toBe("/admin");
  });
});

describe("identity formats", () => {
  it("normalises Indian mobile numbers", () => {
    expect(normalizeIndianMobile("98450 12345")).toBe("+919845012345");
    expect(normalizeIndianMobile("+91-98450-12345")).toBe("+919845012345");
    expect(normalizeIndianMobile("09845012345")).toBe("+919845012345");
    expect(normalizeIndianMobile("5845012345")).toBeNull();
  });
  it("checks PAN format and password length", () => {
    expect(isValidPan("AAPFU0939F")).toBe(true);
    expect(isValidPan("AAPXU0939F")).toBe(false);
    expect(passwordProblem("short")).not.toBeNull();
    expect(passwordProblem("a-long-enough-pass")).toBeNull();
  });
});
