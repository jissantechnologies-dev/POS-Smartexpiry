import {
  checkPayments, computeSale, creditNoteNumber, invoiceNumber, parseInvoiceNumber, pinProblem, placeOfSupply, returnAmounts, saleLineProblem,
} from "./pos.js";

const KA = { sellerState: "29", supplyState: "29" };

describe("computeSale", () => {
  it("prices include GST and split CGST/SGST within the state", () => {
    // Amul milk ₹28 × 2 at 5%: ₹56 inclusive = 5333 taxable + 267 tax.
    const { lines, totals } = computeSale([{ unitPaise: 2800, qty: 2, gstPct: 5 }], KA);
    expect(lines[0]).toMatchObject({ taxable: 5333, cgst: 133, sgst: 134, igst: 0, total: 5600, discount: 0 });
    expect(totals).toMatchObject({ payable: 5600, roundOff: 0, gross: 5600 });
  });

  it("spreads a bill discount over lines so the shares add up exactly", () => {
    const { lines, totals } = computeSale(
      [{ unitPaise: 1000, qty: 1, gstPct: 5 }, { unitPaise: 1000, qty: 1, gstPct: 18 }, { unitPaise: 1000, qty: 1, gstPct: 0 }],
      { ...KA, billDiscountPaise: 100 },
    );
    expect(lines.map((l) => l.discount)).toEqual([34, 33, 33]);
    expect(totals.discount).toBe(100);
    expect(totals.total).toBe(2900);
  });

  it("applies line discounts before the bill discount, and caps the bill discount", () => {
    const { lines, totals } = computeSale([{ unitPaise: 5000, qty: 1, gstPct: 5, discountPaise: 500 }], { ...KA, billDiscountPaise: 99999 });
    expect(lines[0]!.discount).toBe(5000);
    expect(totals.total).toBe(0);
  });

  it("rounds the payable to the rupee and keeps loose weights to the paisa", () => {
    // Tomato ₹40/kg × 1.255 kg = ₹50.20 → pay ₹50.
    const { totals } = computeSale([{ unitPaise: 4000, qty: 1.255, gstPct: 0 }], KA);
    expect(totals).toMatchObject({ total: 5020, payable: 5000, roundOff: -20 });
  });

  it("charges IGST when a B2B buyer is in another state", () => {
    expect(placeOfSupply("29", "33AAACS1234F1Z5")).toBe("33");
    expect(placeOfSupply("29", null)).toBe("29");
    const { lines } = computeSale([{ unitPaise: 11800, qty: 1, gstPct: 18 }], { sellerState: "29", supplyState: "33" });
    expect(lines[0]).toMatchObject({ taxable: 10000, igst: 1800, cgst: 0, sgst: 0 });
  });
});

describe("lines and payments", () => {
  it("rejects fractional pieces and oversized discounts", () => {
    expect(saleLineProblem({ unitPaise: 100, qty: 1.5, gstPct: 5 }, "PCS")).toMatch(/whole/);
    expect(saleLineProblem({ unitPaise: 100, qty: 1.5, gstPct: 5 }, "KG")).toBeNull();
    expect(saleLineProblem({ unitPaise: 100, qty: 1, gstPct: 5, discountPaise: 101 }, "PCS")).toMatch(/more than/);
  });

  it("takes split tenders, works out change and needs references", () => {
    const ok = checkPayments(15000, [
      { method: "CASH", amountPaise: 5000, tenderedPaise: 10000 },
      { method: "UPI", amountPaise: 10000, reference: "433512908877" },
    ]);
    expect(ok).toEqual({ errors: [], changePaise: 5000 });
    const bad = checkPayments(15000, [{ method: "UPI", amountPaise: 10000 }, { method: "CARD", amountPaise: 4000, cardLast4: "12" }]);
    expect(bad.errors.map((e) => e.field)).toEqual(["reference", "cardLast4", "approvalCode", "payments"]);
    expect(bad.errors.at(-1)!.message).toMatch(/₹10\.00 still to collect/);
  });
});

describe("numbers and PINs", () => {
  it("formats invoice and credit note numbers within GST's 16 characters", () => {
    expect(invoiceNumber("KRM", "T2", 501)).toBe("KRM-T2-000501");
    expect(parseInvoiceNumber("KRM-T2-000501")).toEqual({ storeCode: "KRM", terminalCode: "T2", n: 501 });
    expect(parseInvoiceNumber("KRM/T2/501")).toBeNull();
    expect(creditNoteNumber("KRM", 7)).toBe("KRM-CN-000007");
    expect(invoiceNumber("ABCDEF", "TZ", 999999).length).toBeLessThanOrEqual(16);
  });

  it("refuses guessable PINs", () => {
    expect(pinProblem("1234")).toMatch(/run/);
    expect(pinProblem("0000")).toMatch(/same digit/);
    expect(pinProblem("12a4")).toMatch(/digits/);
    expect(pinProblem("2580")).toBeNull();
  });
});

describe("returnAmounts", () => {
  const line = { qty: 3, taxable: 10000, cgst: 250, sgst: 251, igst: 0, total: 10501 };
  const none = { qty: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 };

  it("credits pro rata, and the last unit gets exactly what's left", () => {
    const first = returnAmounts(line, none, 1);
    expect(first).toEqual({ taxable: 3333, cgst: 83, sgst: 84, igst: 0, total: 3500 });
    const second = returnAmounts(line, { qty: 1, ...first }, 2);
    expect(second).toEqual({ taxable: 6667, cgst: 167, sgst: 167, igst: 0, total: 7001 });
    expect(first.total + second.total).toBe(line.total);
  });

  it("won't return more than was bought", () => {
    expect(() => returnAmounts(line, { ...none, qty: 2 }, 2)).toThrow();
  });
});
