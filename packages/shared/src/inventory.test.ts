import {
  alertWindowFor, docNumber, financialYear, poStatusAfterReceipt, purchaseTotals, reasonAllows,
} from "./inventory.js";
import { ROLE_PERMISSIONS } from "./auth.js";

describe("document numbers", () => {
  it("uses the April-March financial year", () => {
    expect(financialYear(new Date(2026, 11, 2))).toBe("26-27");
    expect(financialYear(new Date(2027, 2, 31))).toBe("26-27");
    expect(financialYear(new Date(2027, 3, 1))).toBe("27-28");
    expect(financialYear(new Date(2099, 5, 1))).toBe("99-00");
    expect(docNumber("PO", "KRM", "26-27", 42)).toBe("PO/KRM/26-27/00042");
  });
});

describe("purchase orders", () => {
  it("is fully received only when every line is", () => {
    expect(poStatusAfterReceipt([{ qty: 10, receivedQty: 10 }, { qty: 5, receivedQty: 2 }])).toBe("PARTIALLY_RECEIVED");
    expect(poStatusAfterReceipt([{ qty: 10, receivedQty: 10 }, { qty: 5, receivedQty: 5 }])).toBe("RECEIVED");
  });
  it("splits input GST by supplier and store state", () => {
    const lines = [{ qty: 10, unitCostPaise: 2500, gstPct: 5 }, { qty: 2, unitCostPaise: 11800, gstPct: 18 }];
    const local = purchaseTotals(lines, "29", "29");
    expect(local).toMatchObject({ taxable: 48600, tax: 1250 + 4248, igst: 0, total: 48600 + 5498 });
    expect(local.cgst + local.sgst).toBe(5498);
    const inter = purchaseTotals(lines, "33", "29");
    expect(inter).toMatchObject({ cgst: 0, sgst: 0, igst: 5498 });
  });
  it("keeps approval away from inventory managers", () => {
    expect(ROLE_PERMISSIONS.INVENTORY_MANAGER).toContain("purchases.create");
    expect(ROLE_PERMISSIONS.INVENTORY_MANAGER).not.toContain("purchases.approve");
    expect(ROLE_PERMISSIONS.STORE_MANAGER).toContain("purchases.approve");
    expect(ROLE_PERMISSIONS.CASHIER).not.toContain("stock.adjust");
  });
});

describe("adjustments", () => {
  it("only lets each reason move stock the sensible way", () => {
    expect(reasonAllows("EXPIRED", -3)).toBe(true);
    expect(reasonAllows("EXPIRED", 3)).toBe(false);
    expect(reasonAllows("FOUND", 2)).toBe(true);
    expect(reasonAllows("FOUND", -2)).toBe(false);
    expect(reasonAllows("COUNT_VARIANCE", 2)).toBe(true);
    expect(reasonAllows("COUNT_VARIANCE", 0)).toBe(false);
  });
});

describe("expiry alert windows", () => {
  it("puts a batch in the tightest window that covers it", () => {
    expect(alertWindowFor(40)).toBeNull();
    expect(alertWindowFor(30)).toBe(30);
    expect(alertWindowFor(16)).toBe(30);
    expect(alertWindowFor(15)).toBe(15);
    expect(alertWindowFor(0)).toBe(7);
    expect(alertWindowFor(-1)).toBeNull();
    expect(alertWindowFor(10, [14, 3])).toBe(14);
  });
});
