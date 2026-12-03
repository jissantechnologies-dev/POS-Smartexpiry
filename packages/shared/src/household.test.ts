import { expiryPhrase, findPrintedDates, inventoryBucket, parseTypedDate, readPackDates, remainingQty, usedPct } from "./household.js";

const NOW = new Date(2026, 11, 3); // 3 Dec 2026, local

describe("reading printed pack dates (FR-APP-03)", () => {
  it("reads month-only expiry as the end of that month", () => {
    const r = readPackDates("EXP 03/27", NOW);
    expect(r.suggestions[0]).toMatchObject({ date: "2027-03-31", confidence: "high", kind: "EXPIRY" });
  });

  it("reads a written-out month", () => {
    const r = readPackDates("USE BY 12 JAN 2027", NOW);
    expect(r.suggestions[0]).toMatchObject({ date: "2027-01-12", kind: "USE_BY" });
  });

  it("computes 'best before N months from mfg'", () => {
    const r = readPackDates("MFD: 15/01/2026\nBest before 6 months from mfg", NOW);
    expect(r.shelfLife).toMatchObject({ amount: 6, unit: "MONTH", from: "MFG" });
    expect(r.suggestions[0]).toMatchObject({ date: "2026-07-14", kind: "COMPUTED", confidence: "high" });
  });

  it("computes from a month-only packing date", () => {
    const r = readPackDates("PKD 05/2026 BEST BEFORE 9 MONTHS FROM PACKAGING", NOW);
    expect(r.suggestions[0]!.date).toBe("2027-01-31");
  });

  it("prefers a printed expiry over a computed one", () => {
    const r = readPackDates("MFG 01/03/2026 EXP 28/02/2027 Best before 18 months from mfg", NOW);
    expect(r.suggestions.map((s) => s.kind)).toEqual(["EXPIRY", "COMPUTED"]);
    expect(r.suggestions.map((x) => x.date)).toEqual(["2027-02-28", "2027-08-31"]);
  });

  it("labels manufacture and expiry dates on the same line", () => {
    const d = findPrintedDates("MFG.DATE 14.11.26 EXP.DATE 13.05.27", NOW);
    expect(d.map((x) => [x.kind, x.date])).toEqual([["MFG", "2026-11-14"], ["EXPIRY", "2027-05-13"]]);
  });

  it("fixes common OCR slips (O for 0, I for 1)", () => {
    expect(readPackDates("EXP 1O/O3/2O27", NOW).suggestions[0]!.date).toBe("2027-03-10");
    expect(readPackDates("BB 2I.12.26", NOW).suggestions[0]!.date).toBe("2026-12-21");
  });

  it("guesses the latest unlabelled date, with low confidence when it's the only one", () => {
    expect(readPackDates("14/11/2026 13/05/2027", NOW).suggestions[0]).toMatchObject({ date: "2027-05-13", confidence: "medium", kind: "GUESS" });
    expect(readPackDates("Batch A12 13/05/2027", NOW).suggestions[0]).toMatchObject({ confidence: "low" });
  });

  it("ignores prices, weights and impossible dates", () => {
    expect(findPrintedDates("MRP Rs 45.00 Net wt 1.25 kg 500 g", NOW)).toEqual([]);
    expect(findPrintedDates("31/02/2027 EXP 13/13/27", NOW)).toEqual([]);
    expect(readPackDates("Keep in a cool dry place", NOW).suggestions).toEqual([]);
  });

  it("parses dates the customer types", () => {
    expect(parseTypedDate("14/3/27", NOW)).toBe("2027-03-14");
    expect(parseTypedDate("2027-03-14", NOW)).toBe("2027-03-14");
    expect(parseTypedDate("14 Mar 2027", NOW)).toBe("2027-03-14");
    expect(parseTypedDate("03/27", NOW)).toBe("2027-03-31");
    expect(parseTypedDate("tomorrow", NOW)).toBeNull();
  });
});

describe("household inventory", () => {
  it("groups items by expiry (FR-APP-04)", () => {
    expect(inventoryBucket(null, NOW)).toBe("needs_date");
    expect(inventoryBucket("2026-12-01", NOW)).toBe("expired");
    expect(inventoryBucket("2026-12-03", NOW)).toBe("today");
    expect(inventoryBucket("2026-12-10", NOW)).toBe("week");
    expect(inventoryBucket("2026-12-11", NOW)).toBe("later");
  });

  it("describes expiry in words", () => {
    expect(expiryPhrase("2026-12-01", NOW)).toBe("Expired 2 days ago");
    expect(expiryPhrase("2026-12-04", NOW)).toBe("Expires tomorrow");
    expect(expiryPhrase("2027-03-14", NOW)).toBe("Expires 14 Mar 2027");
    expect(expiryPhrase(null, NOW)).toBe("Expiry date needed");
  });

  it("keeps partial use exact and never negative (FR-APP-05)", () => {
    expect(remainingQty(1.25, 0.4)).toBe(0.85);
    expect(remainingQty(1, 2)).toBe(0);
  });

  it("summarises how much was used rather than wasted (FR-APP-08)", () => {
    expect(usedPct(9000, 1000)).toBe(90);
    expect(usedPct(0, 0)).toBeNull();
  });
});
