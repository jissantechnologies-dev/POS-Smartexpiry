import {
  classifyCode, displayGtin, gtinCheckDigit, isValidGtin, makeScaleBarcode, normalizeGtin, parseGs1, parseScaleBarcode,
} from "./barcode.js";
import { checkBatchDates, expiryBucket, parseNetQuantity, planFefo, productMatchKey, resolveTaxRate, type TaxRateRow } from "./catalogue.js";

const NOW = new Date(2026, 11, 2); // 2 Dec 2026, local

describe("GTIN", () => {
  it("computes and checks the GS1 mod-10 digit", () => {
    expect(gtinCheckDigit("890126215004")).toBe(Number(normalizeGtin("890126215004" + gtinCheckDigit("890126215004"))!.at(-1)));
    expect(isValidGtin("4006381333931")).toBe(true); // well-known EAN-13 example
    expect(isValidGtin("4006381333932")).toBe(false);
    expect(isValidGtin("96385074")).toBe(true); // EAN-8
    expect(isValidGtin("036000291452")).toBe(true); // UPC-A
  });
  it("normalises every length to 14 digits and back for display", () => {
    expect(normalizeGtin("4006381333931")).toBe("04006381333931");
    expect(normalizeGtin("96385074")).toBe("00000096385074");
    expect(displayGtin("04006381333931")).toBe("4006381333931");
    expect(displayGtin("00000096385074")).toBe("96385074");
    expect(normalizeGtin("12345")).toBeNull();
  });
});

describe("GS1 element strings", () => {
  const body = "0890105800029";
  const gtin = body + gtinCheckDigit(body);

  it("reads the bracketed form from the Phase 1 example", () => {
    const d = parseGs1(`(01)${gtin}(17)270331(10)L4421`)!;
    expect(d).toMatchObject({ gtin, expiry: "2027-03-31", batch: "L4421" });
  });
  it("reads the raw scanner form with a GS separator after a variable field", () => {
    const d = parseGs1(`]d201${gtin}10L4421\u001d17270331`)!;
    expect(d).toMatchObject({ gtin, batch: "L4421", expiry: "2027-03-31" });
  });
  it("reads fixed fields back-to-back and a final variable field without a separator", () => {
    const d = parseGs1(`01${gtin}1126100117270331310200012510B-77`)!;
    expect(d).toMatchObject({ mfgDate: "2026-10-01", expiry: "2027-03-31", netWeightKg: 1.25, batch: "B-77" });
  });
  it("treats day 00 as the last day of the month", () => {
    expect(parseGs1(`(01)${gtin}(17)270200`)!.expiry).toBe("2027-02-28");
  });
  it("rejects impossible dates and bad check digits", () => {
    expect(parseGs1(`(01)${gtin}(17)271341`)).toBeNull();
    expect(parseGs1("(01)08901058000291(17)270331")).toBeNull();
  });
});

describe("store and scale codes", () => {
  it("round-trips weight and price labels", () => {
    const w = makeScaleBarcode("weight", "176", 0.75);
    expect(w).toHaveLength(13);
    expect(parseScaleBarcode(w)).toEqual({ kind: "weight", plu: "00176", weightKg: 0.75 });
    const p = makeScaleBarcode("price", "183", 4250);
    expect(parseScaleBarcode(p)).toEqual({ kind: "price", plu: "00183", pricePaise: 4250 });
  });
  it("classifies whatever the scanner returns", () => {
    expect(classifyCode("4006381333931")).toEqual({ kind: "gtin", gtin: "04006381333931" });
    expect(classifyCode(makeScaleBarcode("weight", "176", 1.2)).kind).toBe("scale");
    expect(classifyCode("LOOSE-TOMATO")).toEqual({ kind: "store", code: "LOOSE-TOMATO" });
    const body = "2000000000017";
    expect(classifyCode(body.slice(0, 12) + gtinCheckDigit(body.slice(0, 12))).kind).toBe("store");
    expect(classifyCode("(01)04006381333931(17)270331").kind).toBe("gs1");
  });
});

describe("FEFO", () => {
  const batches = [
    { batchId: "b", batchNo: "TZ2611B", expiryDate: "2026-12-04", availableQty: 36 },
    { batchId: "a", batchNo: "TZ2611A", expiryDate: "2026-12-02", availableQty: 4 },
    { batchId: "x", batchNo: "TZ2610Z", expiryDate: "2026-11-30", availableQty: 3 },
    { batchId: "n", batchNo: "NOEXP", expiryDate: null, availableQty: 10 },
  ];
  it("takes the earliest non-expired batch first and spills into the next", () => {
    const plan = planFefo(batches, 6, NOW);
    expect(plan.allocations).toEqual([
      expect.objectContaining({ batchId: "a", qty: 4 }),
      expect.objectContaining({ batchId: "b", qty: 2 }),
    ]);
    expect(plan.expired.map((b) => b.batchId)).toEqual(["x"]);
    expect(plan.shortBy).toBe(0);
  });
  it("uses undated batches last and reports a shortfall", () => {
    const plan = planFefo(batches, 60, NOW);
    expect(plan.allocations.map((a) => a.batchId)).toEqual(["a", "b", "n"]);
    expect(plan.shortBy).toBe(10);
  });
  it("handles loose quantities to the gram", () => {
    const plan = planFefo([{ batchId: "t", batchNo: "T1", expiryDate: "2026-12-05", availableQty: 0.5 }], 0.75, NOW);
    expect(plan.allocations[0]!.qty).toBe(0.5);
    expect(plan.shortBy).toBe(0.25);
  });
});

describe("batch date checks", () => {
  it("blocks impossible dates", () => {
    const r = checkBatchDates({ mfgDate: "2026-12-10", expiryDate: "2026-12-05" }, NOW);
    expect(r.errors.map((e) => e.field).sort()).toEqual(["expiryDate", "mfgDate"]);
    expect(checkBatchDates({ expiryDate: "2026-11-30" }, NOW).errors[0]!.field).toBe("expiryDate");
  });
  it("warns when shelf life looks like swapped day and month", () => {
    // Milk lasts ~3 days; 12/04 typed as 4 December is fine, as 12 April it is not.
    expect(checkBatchDates({ mfgDate: "2026-12-01", expiryDate: "2026-12-04", typicalShelfLifeDays: 3 }, NOW).warnings).toEqual([]);
    const r = checkBatchDates({ mfgDate: "2026-12-01", expiryDate: "2027-04-12", typicalShelfLifeDays: 3 }, NOW);
    expect(r.warnings[0]!.code).toBe("SHELF_LIFE_LONG");
  });
  it("buckets expiry into the retailer's watch windows", () => {
    expect(["2026-11-30", "2026-12-05", "2026-12-12", "2026-12-30", "2027-03-01", null].map((d) => expiryBucket(d, NOW)))
      .toEqual(["expired", "7d", "15d", "30d", "later", "none"]);
  });
});

describe("GST rates", () => {
  const rates: TaxRateRow[] = [
    { hsnCode: "1905", ratePct: 18, cessPct: 0, effectiveFrom: "2017-07-01", effectiveTo: "2025-09-21" },
    { hsnCode: "1905", ratePct: 5, cessPct: 0, effectiveFrom: "2025-09-22", effectiveTo: null },
    { hsnCode: "19059010", ratePct: 0, cessPct: 0, effectiveFrom: "2025-09-22", effectiveTo: null },
  ];
  it("uses the longest HSN prefix in force on the date", () => {
    expect(resolveTaxRate(rates, "19053100", "2026-12-02")!.ratePct).toBe(5);
    expect(resolveTaxRate(rates, "19059010", "2026-12-02")!.ratePct).toBe(0);
    expect(resolveTaxRate(rates, "1905", "2025-01-01")!.ratePct).toBe(18);
    expect(resolveTaxRate(rates, "0401", "2026-12-02")).toBeNull();
  });
});

describe("product identity", () => {
  it("reads net quantities in common units", () => {
    expect(parseNetQuantity("500 ml")).toEqual({ value: 500, base: "ml" });
    expect(parseNetQuantity("1L")).toEqual({ value: 1000, base: "ml" });
    expect(parseNetQuantity("1.5 kg")).toEqual({ value: 1500, base: "g" });
    expect(parseNetQuantity("a bag")).toBeNull();
  });
  it("produces the same key for the same pack written differently", () => {
    const a = productMatchKey({ brand: "Tata", name: "Tata Salt Iodised 1 kg", netQuantity: "1 kg" });
    const b = productMatchKey({ brand: "TATA", name: "Tata Salt, Iodised", netQuantity: "1000g" });
    expect(a).toBe(b);
  });
});
