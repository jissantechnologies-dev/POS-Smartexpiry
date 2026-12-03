import {
  allowlistEntryProblem, applyFieldMapping, externalItemKey, fieldMappingProblem, importRetryDelayMs, ipAllowed, webhookRetryDelayMs,
} from "./integration.js";
import { rupeesToPaise } from "./money.js";

describe("field mapping", () => {
  it("renames top-level and line fields from the POS's names to ours", () => {
    const out = applyFieldMapping(
      { billNo: "B/1", store: "KRM", items: [{ code: "LOOSE-TOMATO", quantity: 0.75, unitPrice: 40 }] },
      { externalTxnId: "billNo", storeCode: "store", lines: "items", "lines.itemCode": "code", "lines.qty": "quantity" },
    );
    expect(out).toEqual({ externalTxnId: "B/1", storeCode: "KRM", lines: [{ itemCode: "LOOSE-TOMATO", qty: 0.75, unitPrice: 40 }] });
  });

  it("leaves our own field names alone and never overwrites them", () => {
    const out = applyFieldMapping({ externalTxnId: "A", billNo: "B" }, { externalTxnId: "billNo" });
    expect(out).toEqual({ externalTxnId: "A", billNo: "B" });
    expect(applyFieldMapping({ a: 1 }, {})).toEqual({ a: 1 });
  });

  it("rejects mappings that aren't plain field names", () => {
    expect(fieldMappingProblem({ externalTxnId: "billNo", "lines.qty": "quantity" })).toBeNull();
    expect(fieldMappingProblem([])).toMatch(/object/);
    expect(fieldMappingProblem({ "a b": "x" })).toMatch(/isn't a field/);
    expect(fieldMappingProblem({ qty: "items.qty" })).toMatch(/must map/);
  });
});

describe("IP allowlist", () => {
  it("allows everything when empty", () => expect(ipAllowed("203.0.113.9", [])).toBe(true));
  it("matches IPv4 addresses and CIDR blocks, including IPv4-mapped IPv6", () => {
    const list = ["203.0.113.0/24", "198.51.100.7"];
    expect(ipAllowed("203.0.113.250", list)).toBe(true);
    expect(ipAllowed("::ffff:198.51.100.7", list)).toBe(true);
    expect(ipAllowed("198.51.100.8", list)).toBe(false);
    expect(ipAllowed("0.0.0.0", ["0.0.0.0/0"])).toBe(true);
    expect(ipAllowed(null, list)).toBe(false);
  });
  it("matches IPv6 exactly", () => {
    expect(ipAllowed("2001:db8::1", ["2001:DB8::1"])).toBe(true);
    expect(ipAllowed("2001:db8::2", ["2001:db8::1"])).toBe(false);
  });
  it("validates entries", () => {
    expect(allowlistEntryProblem("10.0.0.0/8")).toBeNull();
    expect(allowlistEntryProblem("2001:db8::1")).toBeNull();
    expect(allowlistEntryProblem("10.0.0.0/33")).toMatch(/prefix/);
    expect(allowlistEntryProblem("example.com")).toMatch(/isn't/);
    expect(allowlistEntryProblem("300.1.1.1")).toMatch(/isn't/);
  });
});

describe("retries", () => {
  it("backs imports off exponentially", () => {
    expect([1, 2, 3, 4, 5].map(importRetryDelayMs)).toEqual([30_000, 60_000, 120_000, 240_000, 480_000]);
  });
  it("spreads 8 webhook attempts over about a day", () => {
    const total = [1, 2, 3, 4, 5, 6, 7].reduce((a, n) => a + webhookRetryDelayMs(n), 0);
    expect(total / 3_600_000).toBeGreaterThan(20);
    expect(total / 3_600_000).toBeLessThan(25);
  });
});

describe("items and money", () => {
  it("keys unknown items by code, then GTIN, then name", () => {
    expect(externalItemKey({ itemCode: " loose-tomato ", gtin: "890" })).toBe("code:LOOSE-TOMATO");
    expect(externalItemKey({ gtin: "8901262150040" })).toBe("gtin:8901262150040");
    expect(externalItemKey({ name: "  Filter  Coffee 200g " })).toBe("name:filter coffee 200g");
  });
  it("converts rupees to paise without float errors", () => {
    expect(rupeesToPaise(28)).toBe(2800);
    expect(rupeesToPaise(0.29)).toBe(29);
    expect(rupeesToPaise(1.005)).toBe(101);
    expect(rupeesToPaise(185.1)).toBe(18510);
  });
});
