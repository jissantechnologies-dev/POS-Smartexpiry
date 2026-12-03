import { Controller, Get, Injectable, Query, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, Matches, Max, Min } from "class-validator";
import type { Response } from "express";
import { Prisma, type Tx } from "@smartexpiry/db";
import { GST_STATES, storeScope, type Permission } from "@smartexpiry/shared";
import { RequirePermissions } from "../auth/decorators.js";
import { currentStaff } from "../common/context.js";
import { Problems } from "../common/problem.js";
import { DbService } from "../db/db.service.js";
import { addDays, tenantIdOrThrow, todayIst } from "../catalogue/common.js";
import {
  ReportQuery, col, inStores, n, pct, previous, range, reportStores, sumRows, toCsv,
  type Column, type Kpi, type Range, type Report, type Row, type Section,
} from "./report.js";

/** Timestamps are stored as UTC without a zone: read them as UTC, then show India time. */
const TZ = "'UTC' AT TIME ZONE 'Asia/Kolkata'";
const IST = Prisma.raw(TZ);
const SALES: Permission[] = ["reports.read", "sales.read"];
const STOCK: Permission[] = ["reports.read", "stock.read"];
const STATE = new Map(GST_STATES);
const UQC: Record<string, string> = { PCS: "NOS", KG: "KGS", L: "LTR" };
const REASON: Record<string, string> = { EXPIRED: "Expired", DAMAGED: "Damaged", PILFERAGE: "Theft or loss", COUNT_VARIANCE: "Count difference", FOUND: "Found", OTHER: "Other" };

export class SalesQuery extends ReportQuery {
  @ApiPropertyOptional({ enum: ["day", "store", "cashier", "category", "payment", "hour"], default: "day" })
  @IsOptional() @IsIn(["day", "store", "cashier", "category", "payment", "hour"]) by?: "day" | "store" | "cashier" | "category" | "payment" | "hour";
}
export class GstQuery extends ReportQuery {
  @ApiPropertyOptional({ example: "2026-11", description: "A tax period; overrides from/to" }) @IsOptional() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/) month?: string;
}
export class ExpiryQuery extends ReportQuery {
  @ApiPropertyOptional({ default: 30 }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(365) withinDays?: number;
}
export class TopQuery extends ReportQuery {
  @ApiPropertyOptional({ default: 25 }) @IsOptional() @Type(() => Number) @IsInt() @Min(5) @Max(200) limit?: number;
  @ApiPropertyOptional({ enum: ["value", "qty", "margin"], default: "value" }) @IsOptional() @IsIn(["value", "qty", "margin"]) sort?: "value" | "qty" | "margin";
}

const MONEY_COLS = ["gross", "discount", "taxable", "gst", "sales", "returns", "net"];

/** Retailer reports (M9, FR-REP): sales, GST, purchases, stock, expiry, wastage, best sellers, stores. */
@Injectable()
export class RetailReports {
  constructor(private readonly db: DbService) {}

  private async frame(tx: Tx, report: string, title: string, r: Range | null, storeId: string | undefined, stores: string[] | null): Promise<Omit<Report, "sections">> {
    const all = await tx.store.findMany({ where: stores ? { id: { in: stores } } : {}, select: { id: true, code: true, name: true }, orderBy: { code: "asc" } });
    // Row-level security hides another business's store; say so rather than show an empty report.
    if (storeId && !all.some((x) => x.id === storeId)) throw Problems.notFound("Store");
    return { report, title, from: r?.from ?? null, to: r?.to ?? null, storeId: storeId ?? null, stores: all, generatedAt: new Date().toISOString() };
  }

  private async names(tx: Tx, ids: string[]) {
    const users = await tx.user.findMany({ where: { id: { in: ids.filter((x) => /^[0-9a-f-]{36}$/.test(x)) } }, select: { id: true, name: true } });
    return new Map(users.map((u) => [u.id, u.name]));
  }

  /* ---------------------------------------------------------------- sales */

  /** Totals for a period, for the KPI tiles. */
  private async totals(tx: Tx, r: Range, stores: string[] | null) {
    const [s] = await tx.$queryRaw<Record<string, unknown>[]>`
      SELECT count(*) AS bills, coalesce(sum(total_paise), 0) AS sales, coalesce(sum(cgst_paise + sgst_paise + igst_paise), 0) AS gst,
             coalesce(sum(discount_paise), 0) AS discount, count(*) FILTER (WHERE customer_id IS NOT NULL) AS linked
      FROM sales WHERE billed_at >= ${r.start} AND billed_at < ${r.end} ${inStores("store_id", stores)}`;
    const [ret] = await tx.$queryRaw<Record<string, unknown>[]>`
      SELECT coalesce(sum(total_paise), 0) AS returns FROM sale_returns WHERE created_at >= ${r.start} AND created_at < ${r.end} ${inStores("store_id", stores)}`;
    const bills = n(s!.bills), sales = n(s!.sales), returns = n(ret!.returns);
    return { bills, sales, returns, net: sales - returns, gst: n(s!.gst), discount: n(s!.discount), avg: bills ? Math.round(sales / bills) : 0, linked: n(s!.linked) };
  }

  async sales(q: SalesQuery): Promise<Report> {
    const r = range(q);
    const stores = reportStores(SALES, q.storeId);
    const by = q.by ?? "day";
    return this.db.tx(async (tx) => {
      const head = await this.frame(tx, `sales-by-${by}`, `Sales by ${by === "payment" ? "payment mode" : by}`, r, q.storeId, stores);
      const [now, prev] = [await this.totals(tx, r, stores), await this.totals(tx, previous(r), stores)];
      const kpis: Kpi[] = [
        { label: "Net sales", value: now.net, prev: prev.net, kind: "money", hint: "Bills less credit notes, incl. GST" },
        { label: "Bills", value: now.bills, prev: prev.bills, kind: "int" },
        { label: "Average bill", value: now.avg, prev: prev.avg, kind: "money" },
        { label: "GST collected", value: now.gst, prev: prev.gst, kind: "money" },
        { label: "Returns", value: now.returns, prev: prev.returns, kind: "money" },
        { label: "Bills linked to the app", value: pct(now.linked, now.bills), prev: pct(prev.linked, prev.bills), kind: "pct" },
      ];
      const section = by === "category" ? await this.salesByCategory(tx, r, stores)
        : by === "payment" ? await this.salesByPayment(tx, r, stores)
          : await this.salesByKey(tx, r, stores, by);
      return { ...head, kpis, sections: [section] };
    });
  }

  private async salesByKey(tx: Tx, r: Range, stores: string[] | null, by: "day" | "store" | "cashier" | "hour"): Promise<Section> {
    const key = {
      day: [`to_char(billed_at AT TIME ZONE ${TZ}, 'YYYY-MM-DD')`, `to_char(created_at AT TIME ZONE ${TZ}, 'YYYY-MM-DD')`],
      store: ["store_id::text", "store_id::text"],
      cashier: ["coalesce(cashier_id::text, 'import')", "created_by::text"],
      hour: [`extract(hour FROM billed_at AT TIME ZONE ${TZ})::int::text`, `extract(hour FROM created_at AT TIME ZONE ${TZ})::int::text`],
    }[by];
    const rows = await tx.$queryRaw<Record<string, unknown>[]>`
      WITH s AS (
        SELECT ${Prisma.raw(key[0]!)} AS k, count(*) AS bills, sum(gross_paise) AS gross, sum(discount_paise) AS discount, sum(taxable_paise) AS taxable,
               sum(cgst_paise + sgst_paise + igst_paise) AS gst, sum(total_paise) AS sales
        FROM sales WHERE billed_at >= ${r.start} AND billed_at < ${r.end} ${inStores("store_id", stores)} GROUP BY 1),
      rt AS (
        SELECT ${Prisma.raw(key[1]!)} AS k, sum(total_paise) AS returns, count(*) AS notes
        FROM sale_returns WHERE created_at >= ${r.start} AND created_at < ${r.end} ${inStores("store_id", stores)} GROUP BY 1)
      SELECT coalesce(s.k, rt.k) AS k, s.bills, s.gross, s.discount, s.taxable, s.gst, s.sales, rt.returns, rt.notes
      FROM s FULL JOIN rt ON rt.k = s.k ORDER BY 1`;
    let label: (k: string) => string = (k) => k;
    if (by === "store") {
      const st = new Map((await tx.store.findMany({ select: { id: true, name: true } })).map((s) => [s.id, s.name]));
      label = (k) => st.get(k) ?? k;
    } else if (by === "cashier") {
      const names = await this.names(tx, rows.map((x) => String(x.k)));
      label = (k) => (k === "import" ? "Imported from another POS" : names.get(k) ?? "Former staff");
    } else if (by === "hour") label = (k) => `${k.padStart(2, "0")}:00–${String(Number(k) + 1).padStart(2, "0")}:00`;
    let out: Row[] = rows.map((x) => {
      const sales = n(x.sales), returns = n(x.returns), bills = n(x.bills);
      return { key: label(String(x.k)), bills, gross: n(x.gross), discount: n(x.discount), taxable: n(x.taxable), gst: n(x.gst), sales, returns, net: sales - returns, avg: bills ? Math.round(sales / bills) : 0 };
    });
    if (by === "day") out = fillDays(r, out);
    if (by === "hour") out.sort((a, b) => String(a.key).localeCompare(String(b.key)));
    if (by === "store" || by === "cashier") out.sort((a, b) => n(b.net) - n(a.net));
    const columns: Column[] = [
      col("key", { day: "Day", store: "Store", cashier: "Cashier", hour: "Hour" }[by], by === "day" ? "date" : "text"),
      col("bills", "Bills", "int"), col("gross", "Gross", "money"), col("discount", "Discounts", "money"), col("taxable", "Taxable value", "money"),
      col("gst", "GST", "money"), col("sales", "Billed", "money"), col("returns", "Returns", "money"), col("net", "Net sales", "money"), col("avg", "Avg bill", "money"),
    ];
    const totals = sumRows(out, ["bills", ...MONEY_COLS], { key: "Total" });
    totals.avg = n(totals.bills) ? Math.round(n(totals.sales) / n(totals.bills)) : 0;
    let cashierExtra: Section | null = null;
    if (by === "cashier") {
      // Cash differences at shift close, by who ran the till.
      const shifts = await tx.$queryRaw<Record<string, unknown>[]>`
        SELECT cashier_id::text AS k, count(*) AS shifts, coalesce(sum(variance_paise), 0) AS variance, count(*) FILTER (WHERE variance_paise <> 0) AS off
        FROM shifts WHERE status = 'CLOSED' AND closed_at >= ${r.start} AND closed_at < ${r.end} ${inStores("store_id", stores)} GROUP BY 1`;
      const names = await this.names(tx, shifts.map((s) => String(s.k)));
      cashierExtra = {
        key: "shifts", title: "Shifts and cash differences",
        columns: [col("cashier", "Cashier"), col("shifts", "Shifts closed", "int"), col("off", "Shifts with a difference", "int"), col("variance", "Net cash difference", "money")],
        rows: shifts.map((s) => ({ cashier: names.get(String(s.k)) ?? "Former staff", shifts: n(s.shifts), off: n(s.off), variance: n(s.variance) })),
      };
    }
    const main: Section = { key: `by_${by}`, title: `Sales by ${by}`, columns, rows: out, totals, note: "Billed includes GST. Returns are credit notes issued in the period." };
    return cashierExtra ? { ...main, extra: cashierExtra } : main;
  }

  private async salesByCategory(tx: Tx, r: Range, stores: string[] | null): Promise<Section> {
    const rows = await tx.$queryRaw<Record<string, unknown>[]>`
      WITH s AS (
        SELECT coalesce(p.category, 'Uncategorised') AS k, count(*) AS lines, count(DISTINCT l.sale_id) AS bills, sum(l.taxable_paise) AS taxable,
               sum(l.cgst_paise + l.sgst_paise + l.igst_paise) AS gst, sum(l.total_paise) AS sales
        FROM sale_lines l JOIN sales s ON s.id = l.sale_id JOIN tenant_products tp ON tp.id = l.tenant_product_id JOIN products p ON p.id = tp.product_id
        WHERE s.billed_at >= ${r.start} AND s.billed_at < ${r.end} ${inStores("s.store_id", stores)} GROUP BY 1),
      rt AS (
        SELECT coalesce(p.category, 'Uncategorised') AS k, sum(rl.total_paise) AS returns
        FROM sale_return_lines rl JOIN sale_returns sr ON sr.id = rl.return_id JOIN sale_lines l ON l.id = rl.sale_line_id
        JOIN tenant_products tp ON tp.id = l.tenant_product_id JOIN products p ON p.id = tp.product_id
        WHERE sr.created_at >= ${r.start} AND sr.created_at < ${r.end} ${inStores("sr.store_id", stores)} GROUP BY 1)
      SELECT coalesce(s.k, rt.k) AS k, s.lines, s.bills, s.taxable, s.gst, s.sales, rt.returns FROM s FULL JOIN rt ON rt.k = s.k`;
    const out: Row[] = rows.map((x) => ({ key: String(x.k), bills: n(x.bills), lines: n(x.lines), taxable: n(x.taxable), gst: n(x.gst), sales: n(x.sales), returns: n(x.returns), net: n(x.sales) - n(x.returns) }));
    const total = out.reduce((s, x) => s + n(x.net), 0);
    for (const x of out) x.share = pct(n(x.net), total);
    out.sort((a, b) => n(b.net) - n(a.net));
    // Bills round to the rupee; that difference belongs to no category, so it gets its own row and the total matches what was billed.
    const [ro] = await tx.$queryRaw<Record<string, unknown>[]>`
      SELECT (SELECT coalesce(sum(round_off_paise), 0) FROM sales WHERE billed_at >= ${r.start} AND billed_at < ${r.end} ${inStores("store_id", stores)}) AS billed,
             (SELECT coalesce(sum(round_off_paise), 0) FROM sale_returns WHERE created_at >= ${r.start} AND created_at < ${r.end} ${inStores("store_id", stores)}) AS returned`;
    if (n(ro!.billed) || n(ro!.returned)) out.push({ key: "Bill round-off", bills: null, lines: null, taxable: 0, gst: 0, sales: n(ro!.billed), returns: n(ro!.returned), net: n(ro!.billed) - n(ro!.returned), share: null });
    return {
      key: "by_category", title: "Sales by category", note: "Bills counts each bill once per category it appears in.",
      columns: [col("key", "Category"), col("bills", "Bills", "int"), col("lines", "Lines", "int"), col("taxable", "Taxable value", "money"), col("gst", "GST", "money"),
        col("sales", "Billed", "money"), col("returns", "Returns", "money"), col("net", "Net sales", "money"), col("share", "Share", "pct")],
      rows: out, totals: { ...sumRows(out, ["lines", "taxable", "gst", "sales", "returns", "net"], { key: "Total" }), share: out.length ? 100 : 0 },
    };
  }

  private async salesByPayment(tx: Tx, r: Range, stores: string[] | null): Promise<Section> {
    const rows = await tx.$queryRaw<Record<string, unknown>[]>`
      SELECT p.method::text AS k,
             count(*) FILTER (WHERE p.sale_id IS NOT NULL) AS payments, coalesce(sum(p.amount_paise) FILTER (WHERE p.sale_id IS NOT NULL), 0) AS received,
             count(*) FILTER (WHERE p.return_id IS NOT NULL) AS refunds, coalesce(-sum(p.amount_paise) FILTER (WHERE p.return_id IS NOT NULL), 0) AS refunded
      FROM payments p LEFT JOIN sales s ON s.id = p.sale_id LEFT JOIN sale_returns sr ON sr.id = p.return_id
      WHERE coalesce(s.billed_at, sr.created_at) >= ${r.start} AND coalesce(s.billed_at, sr.created_at) < ${r.end} ${inStores("coalesce(s.store_id, sr.store_id)", stores)}
      GROUP BY 1`;
    const label: Record<string, string> = { CASH: "Cash", UPI: "UPI", CARD: "Card" };
    const out: Row[] = rows.map((x) => ({ key: label[String(x.k)] ?? String(x.k), payments: n(x.payments), received: n(x.received), refunds: n(x.refunds), refunded: n(x.refunded), net: n(x.received) - n(x.refunded) }));
    const total = out.reduce((s, x) => s + n(x.net), 0);
    for (const x of out) x.share = pct(n(x.net), total);
    out.sort((a, b) => n(b.net) - n(a.net));
    return {
      key: "by_payment", title: "Sales by payment mode", note: "A split bill counts once for each mode used.",
      columns: [col("key", "Mode"), col("payments", "Payments", "int"), col("received", "Received", "money"), col("refunds", "Refunds", "int"), col("refunded", "Refunded", "money"), col("net", "Net", "money"), col("share", "Share", "pct")],
      rows: out, totals: { ...sumRows(out, ["payments", "received", "refunds", "refunded", "net"], { key: "Total" }), share: out.length ? 100 : 0 },
    };
  }

  /* ---------------------------------------------------------------- GST */

  /** GSTR-1 style summary for a period: B2B, B2C large and small, credit notes, HSN summary, documents. */
  async gst(q: GstQuery): Promise<Report> {
    const r = q.month ? range({ from: `${q.month}-01`, to: lastDay(q.month) }) : range(q);
    const stores = reportStores(SALES, q.storeId);
    return this.db.tx(async (tx) => {
      const head = await this.frame(tx, "gst", "GST summary (GSTR-1 style)", r, q.storeId, stores);
      const lines = await tx.$queryRaw<Record<string, unknown>[]>`
        SELECT s.id AS sale_id, s.invoice_no, to_char(s.billed_at AT TIME ZONE ${IST}, 'YYYY-MM-DD') AS day, s.buyer_gstin, s.buyer_name, s.supply_state,
               st.state_code AS seller_state, s.total_paise AS invoice_value, l.gst_pct AS rate, l.hsn_code, p.uom::text AS uom, l.qty,
               l.taxable_paise AS taxable, l.cgst_paise AS cgst, l.sgst_paise AS sgst, l.igst_paise AS igst
        FROM sale_lines l JOIN sales s ON s.id = l.sale_id JOIN stores st ON st.id = s.store_id
        JOIN tenant_products tp ON tp.id = l.tenant_product_id JOIN products p ON p.id = tp.product_id
        WHERE s.billed_at >= ${r.start} AND s.billed_at < ${r.end} ${inStores("s.store_id", stores)}`;
      const cn = await tx.$queryRaw<Record<string, unknown>[]>`
        SELECT sr.number, to_char(sr.created_at AT TIME ZONE ${IST}, 'YYYY-MM-DD') AS day, s.invoice_no, to_char(s.billed_at AT TIME ZONE ${IST}, 'YYYY-MM-DD') AS invoice_day,
               s.buyer_gstin, s.buyer_name, s.supply_state, st.state_code AS seller_state, l.gst_pct AS rate, l.hsn_code, p.uom::text AS uom, rl.qty,
               rl.taxable_paise AS taxable, rl.cgst_paise AS cgst, rl.sgst_paise AS sgst, rl.igst_paise AS igst, sr.total_paise AS note_value
        FROM sale_return_lines rl JOIN sale_returns sr ON sr.id = rl.return_id JOIN sale_lines l ON l.id = rl.sale_line_id JOIN sales s ON s.id = sr.sale_id
        JOIN stores st ON st.id = sr.store_id JOIN tenant_products tp ON tp.id = l.tenant_product_id JOIN products p ON p.id = tp.product_id
        WHERE sr.created_at >= ${r.start} AND sr.created_at < ${r.end} ${inStores("sr.store_id", stores)}`;
      const rates = await tx.taxRate.findMany({ select: { hsnCode: true, description: true } });
      const hsnName = (h: string) => rates.filter((t) => h.startsWith(t.hsnCode)).sort((a, b) => b.hsnCode.length - a.hsnCode.length)[0]?.description ?? "";
      const pos = (code: string) => `${code}-${STATE.get(code) ?? ""}`;
      const tax = (x: Record<string, unknown>) => n(x.cgst) + n(x.sgst) + n(x.igst);
      const money = ["taxable", "igst", "cgst", "sgst"];

      // Summary by rate.
      const byRate = new Map<number, Row>();
      for (const [list, sign] of [[lines, 1], [cn, -1]] as const) for (const x of list) {
        const k = n(x.rate);
        const row = byRate.get(k) ?? { rate: k, inv_taxable: 0, cn_taxable: 0, taxable: 0, igst: 0, cgst: 0, sgst: 0, tax: 0 };
        row[sign > 0 ? "inv_taxable" : "cn_taxable"] = n(row[sign > 0 ? "inv_taxable" : "cn_taxable"]) + n(x.taxable);
        for (const m of money) row[m] = n(row[m]) + sign * n(x[m]);
        row.tax = n(row.tax) + sign * tax(x);
        byRate.set(k, row);
      }
      const summaryRows = [...byRate.values()].sort((a, b) => n(a.rate) - n(b.rate)).map((x) => ({ ...x, rate: `${n(x.rate)}%` }));

      // B2B: invoice × rate.
      const b2bMap = new Map<string, Row>();
      for (const x of lines.filter((l) => l.buyer_gstin)) {
        const k = `${x.invoice_no}|${n(x.rate)}`;
        const row = b2bMap.get(k) ?? { gstin: String(x.buyer_gstin), buyer: String(x.buyer_name ?? ""), invoice: String(x.invoice_no), date: String(x.day), value: n(x.invoice_value), pos: pos(String(x.supply_state)), rate: `${n(x.rate)}%`, taxable: 0, igst: 0, cgst: 0, sgst: 0 };
        for (const m of money) row[m] = n(row[m]) + n(x[m]);
        b2bMap.set(k, row);
      }
      // B2C large: inter-state, unregistered, invoice over ₹1,00,000.
      const isLarge = (x: Record<string, unknown>) => !x.buyer_gstin && x.supply_state !== x.seller_state && n(x.invoice_value) > B2CL_LIMIT;
      const b2clMap = new Map<string, Row>();
      for (const x of lines.filter(isLarge)) {
        const k = `${x.invoice_no}|${n(x.rate)}`;
        const row = b2clMap.get(k) ?? { invoice: String(x.invoice_no), date: String(x.day), value: n(x.invoice_value), pos: pos(String(x.supply_state)), rate: `${n(x.rate)}%`, taxable: 0, igst: 0 };
        row.taxable = n(row.taxable) + n(x.taxable); row.igst = n(row.igst) + n(x.igst);
        b2clMap.set(k, row);
      }
      // B2C small: everything else unregistered, by place of supply and rate, net of credit notes.
      const b2csMap = new Map<string, Row>();
      for (const [list, sign] of [[lines, 1], [cn, -1]] as const) for (const x of list.filter((l) => !l.buyer_gstin && !(sign > 0 && isLarge(l)))) {
        const k = `${x.supply_state}|${n(x.rate)}`;
        const row = b2csMap.get(k) ?? { pos: pos(String(x.supply_state)), type: x.supply_state === x.seller_state ? "Intra-state" : "Inter-state", rate: `${n(x.rate)}%`, taxable: 0, igst: 0, cgst: 0, sgst: 0 };
        for (const m of money) row[m] = n(row[m]) + sign * n(x[m]);
        b2csMap.set(k, row);
      }
      // Credit notes to registered buyers.
      const cdnrMap = new Map<string, Row>();
      for (const x of cn.filter((l) => l.buyer_gstin)) {
        const k = `${x.number}|${n(x.rate)}`;
        const row = cdnrMap.get(k) ?? { gstin: String(x.buyer_gstin), buyer: String(x.buyer_name ?? ""), note: String(x.number), date: String(x.day), invoice: String(x.invoice_no), invoice_date: String(x.invoice_day), value: n(x.note_value), pos: pos(String(x.supply_state)), rate: `${n(x.rate)}%`, taxable: 0, igst: 0, cgst: 0, sgst: 0 };
        for (const m of money) row[m] = n(row[m]) + n(x[m]);
        cdnrMap.set(k, row);
      }
      // HSN summary, net of credit notes.
      const hsnMap = new Map<string, Row>();
      for (const [list, sign] of [[lines, 1], [cn, -1]] as const) for (const x of list) {
        const h = String(x.hsn_code ?? "");
        const k = `${h}|${n(x.rate)}|${x.uom}`;
        const row = hsnMap.get(k) ?? { hsn: h || "Not set", description: h ? hsnName(h) : "", uqc: UQC[String(x.uom)] ?? "OTH", rate: `${n(x.rate)}%`, qty: 0, value: 0, taxable: 0, igst: 0, cgst: 0, sgst: 0 };
        row.qty = Math.round((n(row.qty) + sign * n(x.qty)) * 1000) / 1000;
        for (const m of money) row[m] = n(row[m]) + sign * n(x[m]);
        row.value = n(row.value) + sign * (n(x.taxable) + tax(x));
        hsnMap.set(k, row);
      }
      // Documents issued: invoice series per counter, and credit notes.
      const docs = await tx.$queryRaw<Record<string, unknown>[]>`
        SELECT 'Invoices for outward supply' AS nature, split_part(invoice_no, '-', 1) || '-' || split_part(invoice_no, '-', 2) AS series,
               min(invoice_no) AS first, max(invoice_no) AS last, count(*) AS issued
        FROM sales WHERE billed_at >= ${r.start} AND billed_at < ${r.end} AND source = 'POS' ${inStores("store_id", stores)} GROUP BY 2
        UNION ALL
        SELECT 'Credit notes', split_part(number, '-', 1), min(number), max(number), count(*)
        FROM sale_returns WHERE created_at >= ${r.start} AND created_at < ${r.end} ${inStores("store_id", stores)} GROUP BY 2
        ORDER BY 1 DESC, 2`;

      const b2b = [...b2bMap.values()].sort((a, b) => String(a.invoice).localeCompare(String(b.invoice)));
      const b2cl = [...b2clMap.values()];
      const b2cs = [...b2csMap.values()].sort((a, b) => String(a.pos).localeCompare(String(b.pos)) || String(a.rate).localeCompare(String(b.rate), undefined, { numeric: true }));
      const cdnr = [...cdnrMap.values()];
      const hsn = [...hsnMap.values()].sort((a, b) => String(a.hsn).localeCompare(String(b.hsn)));
      const gstins = await tx.store.findMany({ where: stores ? { id: { in: stores } } : {}, select: { gstin: true } });
      const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantIdOrThrow() }, select: { gstin: true } });
      const distinct = new Set(gstins.map((g) => g.gstin ?? tenant.gstin));
      const sections: Section[] = [
        { key: "summary", title: "Outward supplies by rate, net of credit notes", columns: [col("rate", "GST rate"), col("inv_taxable", "Invoiced taxable value", "money"), col("cn_taxable", "Credit notes", "money"), col("taxable", "Net taxable value", "money"), col("igst", "IGST", "money"), col("cgst", "CGST", "money"), col("sgst", "SGST", "money"), col("tax", "Total tax", "money")], rows: summaryRows, totals: sumRows(summaryRows, ["inv_taxable", "cn_taxable", "taxable", "igst", "cgst", "sgst", "tax"], { rate: "Total" }) },
        { key: "b2b", title: "B2B invoices (4A)", note: "One row per invoice and rate.", columns: [col("gstin", "Buyer GSTIN"), col("buyer", "Buyer"), col("invoice", "Invoice"), col("date", "Date", "date"), col("value", "Invoice value", "money"), col("pos", "Place of supply"), col("rate", "Rate"), col("taxable", "Taxable value", "money"), col("igst", "IGST", "money"), col("cgst", "CGST", "money"), col("sgst", "SGST", "money")], rows: b2b, totals: sumRows(b2b, money, { gstin: "Total" }) },
        { key: "b2cl", title: "B2C large (5)", note: "Inter-state supplies to unregistered buyers where the invoice is over ₹1,00,000.", columns: [col("invoice", "Invoice"), col("date", "Date", "date"), col("value", "Invoice value", "money"), col("pos", "Place of supply"), col("rate", "Rate"), col("taxable", "Taxable value", "money"), col("igst", "IGST", "money")], rows: b2cl, totals: sumRows(b2cl, ["taxable", "igst"], { invoice: "Total" }) },
        { key: "b2cs", title: "B2C small (7)", note: "Other supplies to unregistered buyers, by place of supply and rate, net of their credit notes.", columns: [col("pos", "Place of supply"), col("type", "Type"), col("rate", "Rate"), col("taxable", "Taxable value", "money"), col("igst", "IGST", "money"), col("cgst", "CGST", "money"), col("sgst", "SGST", "money")], rows: b2cs, totals: sumRows(b2cs, money, { pos: "Total" }) },
        { key: "cdnr", title: "Credit notes to registered buyers (9B)", columns: [col("gstin", "Buyer GSTIN"), col("buyer", "Buyer"), col("note", "Credit note"), col("date", "Date", "date"), col("invoice", "Against invoice"), col("invoice_date", "Invoice date", "date"), col("value", "Note value", "money"), col("pos", "Place of supply"), col("rate", "Rate"), col("taxable", "Taxable value", "money"), col("igst", "IGST", "money"), col("cgst", "CGST", "money"), col("sgst", "SGST", "money")], rows: cdnr, totals: sumRows(cdnr, money, { gstin: "Total" }) },
        { key: "hsn", title: "HSN summary (12)", note: "Net of credit notes. UQC: NOS pieces, KGS kilograms, LTR litres.", columns: [col("hsn", "HSN"), col("description", "Description"), col("uqc", "UQC"), col("rate", "Rate"), col("qty", "Quantity", "qty"), col("value", "Total value", "money"), col("taxable", "Taxable value", "money"), col("igst", "IGST", "money"), col("cgst", "CGST", "money"), col("sgst", "SGST", "money")], rows: hsn, totals: sumRows(hsn, ["value", ...money], { hsn: "Total" }) },
        { key: "docs", title: "Documents issued (13)", columns: [col("nature", "Nature of document"), col("series", "Series"), col("first", "From"), col("last", "To"), col("issued", "Total", "int"), col("cancelled", "Cancelled", "int")], rows: docs.map((d) => ({ nature: String(d.nature), series: String(d.series), first: String(d.first), last: String(d.last), issued: n(d.issued), cancelled: 0 })) },
      ];
      const notes = [
        "Prepared from SmartExpiry's invoices and credit notes; have your accountant check it before filing.",
        ...(distinct.size > 1 ? ["These stores file under different GSTINs: choose one store at a time for each return."] : []),
        "Bills imported from another POS are included; their invoice series are in that POS.",
      ];
      return { ...head, notes, sections };
    });
  }

  /* ---------------------------------------------------------------- purchases */

  async purchases(q: ReportQuery): Promise<Report> {
    const r = range(q);
    const stores = reportStores(["reports.read", "goods.receive"], q.storeId);
    return this.db.tx(async (tx) => {
      const head = await this.frame(tx, "purchases", "Purchases", r, q.storeId, stores);
      const grns = await tx.$queryRaw<Record<string, unknown>[]>`
        SELECT g.number, to_char(g.created_at AT TIME ZONE ${IST}, 'YYYY-MM-DD') AS day, sp.name AS supplier, sp.gstin, g.supplier_invoice_no, st.name AS store,
               g.taxable_paise AS taxable, g.cgst_paise AS cgst, g.sgst_paise AS sgst, g.igst_paise AS igst, g.total_paise AS total, g.po_id IS NOT NULL AS against_po
        FROM goods_receipts g JOIN suppliers sp ON sp.id = g.supplier_id JOIN stores st ON st.id = g.store_id
        WHERE g.created_at >= ${r.start} AND g.created_at < ${r.end} ${inStores("g.store_id", stores)} ORDER BY g.created_at`;
      const bySupplier = new Map<string, Row>();
      for (const g of grns) {
        const k = String(g.supplier);
        const row = bySupplier.get(k) ?? { supplier: k, gstin: g.gstin ? String(g.gstin) : "", receipts: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 };
        row.receipts = n(row.receipts) + 1;
        for (const m of ["taxable", "cgst", "sgst", "igst", "total"]) row[m] = n(row[m]) + n(g[m]);
        bySupplier.set(k, row);
      }
      const sup = [...bySupplier.values()].sort((a, b) => n(b.total) - n(a.total));
      const list: Row[] = grns.map((g) => ({ day: String(g.day), number: String(g.number), supplier: String(g.supplier), invoice: g.supplier_invoice_no ? String(g.supplier_invoice_no) : "", store: String(g.store), po: g.against_po ? "Yes" : "No", taxable: n(g.taxable), tax: n(g.cgst) + n(g.sgst) + n(g.igst), total: n(g.total) }));
      const total = sup.reduce((s, x) => s + n(x.total), 0);
      const kpis: Kpi[] = [
        { label: "Purchases", value: total, kind: "money", hint: "Goods received, incl. GST" },
        { label: "Input GST", value: sup.reduce((s, x) => s + n(x.cgst) + n(x.sgst) + n(x.igst), 0), kind: "money" },
        { label: "Goods receipts", value: grns.length, kind: "int" },
        { label: "Suppliers", value: sup.length, kind: "int" },
      ];
      return {
        ...head, kpis, sections: [
          { key: "suppliers", title: "By supplier", columns: [col("supplier", "Supplier"), col("gstin", "GSTIN"), col("receipts", "Receipts", "int"), col("taxable", "Taxable value", "money"), col("cgst", "CGST", "money"), col("sgst", "SGST", "money"), col("igst", "IGST", "money"), col("total", "Total", "money")], rows: sup, totals: sumRows(sup, ["receipts", "taxable", "cgst", "sgst", "igst", "total"], { supplier: "Total" }) },
          { key: "receipts", title: "Goods receipts", columns: [col("day", "Date", "date"), col("number", "GRN"), col("supplier", "Supplier"), col("invoice", "Supplier invoice"), col("store", "Store"), col("po", "Against a PO"), col("taxable", "Taxable value", "money"), col("tax", "GST", "money"), col("total", "Total", "money")], rows: list, totals: sumRows(list, ["taxable", "tax", "total"], { day: "Total" }) },
        ],
      };
    });
  }

  /* ---------------------------------------------------------------- stock value */

  private async onHand(tx: Tx, stores: string[] | null) {
    return tx.$queryRaw<Record<string, unknown>[]>`
      SELECT st.id::text AS store_id, st.name AS store, coalesce(p.category, 'Uncategorised') AS category, tp.id::text AS listing, p.name AS product, p.uom::text AS uom,
             b.id::text AS batch_id, b.batch_no, to_char(b.expiry_date, 'YYYY-MM-DD') AS expiry, sum(sl.qty) AS qty,
             coalesce(b.cost_paise, tp.cost_paise, 0) AS unit_cost, tp.sell_paise AS unit_sell, coalesce(tp.mrp_paise, tp.sell_paise) AS unit_mrp
      FROM stock_levels sl JOIN batches b ON b.id = sl.batch_id JOIN tenant_products tp ON tp.id = b.tenant_product_id JOIN products p ON p.id = tp.product_id
      JOIN locations loc ON loc.id = sl.location_id JOIN stores st ON st.id = loc.store_id
      WHERE sl.qty > 0 ${inStores("st.id", stores)}
      GROUP BY st.id, st.name, p.category, tp.id, p.name, p.uom, b.id, b.batch_no, b.expiry_date, b.cost_paise, tp.cost_paise, tp.sell_paise, tp.mrp_paise`;
  }

  async stock(q: ReportQuery): Promise<Report> {
    const stores = reportStores(STOCK, q.storeId);
    return this.db.tx(async (tx) => {
      const head = await this.frame(tx, "stock-value", "Stock value", null, q.storeId, stores);
      const today = todayIst();
      const rows = await this.onHand(tx, stores);
      const group = (key: "store" | "category") => {
        const m = new Map<string, Row & { _skus: Set<string> }>();
        for (const x of rows) {
          const k = String(x[key]);
          const g = m.get(k) ?? Object.assign({ key: k, skus: 0, batches: 0, cost: 0, retail: 0, mrp: 0, expired: 0 } as Row, { _skus: new Set<string>() });
          const qty = n(x.qty);
          g._skus.add(String(x.listing));
          g.batches = n(g.batches) + 1;
          g.cost = n(g.cost) + Math.round(qty * n(x.unit_cost));
          g.retail = n(g.retail) + Math.round(qty * n(x.unit_sell));
          g.mrp = n(g.mrp) + Math.round(qty * n(x.unit_mrp));
          if (x.expiry && String(x.expiry) < today) g.expired = n(g.expired) + Math.round(qty * n(x.unit_cost));
          m.set(k, g);
        }
        return [...m.values()].map(({ _skus, ...g }): Row => ({ ...(g as Row), skus: _skus.size, margin: n((g as Row).retail) - n((g as Row).cost) })).sort((a, b) => n(b.cost) - n(a.cost));
      };
      const byStore = group("store"), byCat = group("category");
      const cols = (first: string): Column[] => [col("key", first), col("skus", "Products", "int"), col("batches", "Batches", "int"), col("cost", "At cost", "money"), col("retail", "At selling price", "money"), col("mrp", "At MRP", "money"), col("margin", "Margin in stock", "money"), col("expired", "Expired, at cost", "money")];
      const keys = ["batches", "cost", "retail", "mrp", "margin", "expired"];
      const t = sumRows(byStore, keys, { key: "Total" });
      t.skus = new Set(rows.map((x) => String(x.listing))).size;
      const kpis: Kpi[] = [
        { label: "Stock at cost", value: n(t.cost), kind: "money" },
        { label: "At selling price", value: n(t.retail), kind: "money" },
        { label: "Expired on the shelf", value: n(t.expired), kind: "money", hint: "At cost; write it off from Inventory" },
        { label: "Products in stock", value: n(t.skus), kind: "int" },
      ];
      return {
        ...head, kpis, notes: ["Valued at each batch's cost (or the product's cost where the batch has none), as of now."],
        sections: [
          { key: "by_store", title: "By store", columns: cols("Store"), rows: byStore, totals: t },
          { key: "by_category", title: "By category", columns: cols("Category"), rows: byCat, totals: { ...sumRows(byCat, keys, { key: "Total" }), skus: t.skus } },
        ],
      };
    });
  }

  /* ---------------------------------------------------------------- expiry */

  async expiry(q: ExpiryQuery): Promise<Report> {
    const stores = reportStores(STOCK, q.storeId);
    const within = q.withinDays ?? 30;
    return this.db.tx(async (tx) => {
      const head = await this.frame(tx, "expiry", `Near-expiry and expired stock (next ${within} days)`, null, q.storeId, stores);
      const today = todayIst();
      const until = addDays(today, within);
      const rows = (await this.onHand(tx, stores)).filter((x) => x.expiry && String(x.expiry) <= until);
      const bucket = (d: number) => (d < 0 ? "Expired" : d <= 7 ? "0–7 days" : d <= 15 ? "8–15 days" : "16–30 days+");
      const action = (d: number) => (d < 0 ? "Write off" : d <= 2 ? "Mark down" : d <= 7 ? "Move to the front" : "Return to supplier or promote");
      const list: Row[] = rows.map((x) => {
        const days = Math.round((Date.parse(String(x.expiry)) - Date.parse(today)) / 86_400_000);
        const qty = n(x.qty);
        return { product: String(x.product), batch: String(x.batch_no), store: String(x.store), expiry: String(x.expiry), days, bucket: bucket(days), qty, cost: Math.round(qty * n(x.unit_cost)), retail: Math.round(qty * n(x.unit_sell)), action: action(days) };
      }).sort((a, b) => n(a.days) - n(b.days) || n(b.cost) - n(a.cost));
      const buckets = ["Expired", "0–7 days", "8–15 days", "16–30 days+"].map((b) => {
        const l = list.filter((x) => x.bucket === b);
        return { bucket: b, batches: l.length, qty: l.reduce((s, x) => s + n(x.qty), 0), cost: l.reduce((s, x) => s + n(x.cost), 0), retail: l.reduce((s, x) => s + n(x.retail), 0) };
      });
      const kpis: Kpi[] = [
        { label: "Expired, at cost", value: n(buckets[0]!.cost), kind: "money" },
        { label: "Expiring in 7 days, at cost", value: n(buckets[1]!.cost), kind: "money" },
        { label: "Batches to act on", value: list.length, kind: "int" },
      ];
      return {
        ...head, kpis, sections: [
          { key: "summary", title: "By how soon", columns: [col("bucket", "Expiry"), col("batches", "Batches", "int"), col("cost", "At cost", "money"), col("retail", "At selling price", "money")], rows: buckets, totals: sumRows(buckets, ["batches", "cost", "retail"], { bucket: "Total" }) },
          { key: "batches", title: "Batches", columns: [col("product", "Product"), col("batch", "Batch"), col("store", "Store"), col("expiry", "Expiry", "date"), col("days", "Days left", "int"), col("qty", "Qty", "qty"), col("cost", "At cost", "money"), col("retail", "At selling price", "money"), col("action", "Suggested action")], rows: list, totals: sumRows(list, ["cost", "retail"], { product: "Total" }) },
        ],
      };
    });
  }

  /* ---------------------------------------------------------------- wastage */

  async wastage(q: ReportQuery): Promise<Report> {
    const r = range(q);
    const stores = reportStores(STOCK, q.storeId);
    return this.db.tx(async (tx) => {
      const head = await this.frame(tx, "wastage", "Wastage", r, q.storeId, stores);
      const lines = await tx.$queryRaw<Record<string, unknown>[]>`
        SELECT a.reason::text AS reason, st.name AS store, coalesce(p.category, 'Uncategorised') AS category, p.name AS product, p.uom::text AS uom,
               -al.qty AS qty, round(-al.qty * al.unit_cost_paise) AS value, to_char(a.created_at AT TIME ZONE ${IST}, 'YYYY-MM') AS month
        FROM stock_adjustment_lines al JOIN stock_adjustments a ON a.id = al.adjustment_id JOIN stores st ON st.id = a.store_id
        JOIN batches b ON b.id = al.batch_id JOIN tenant_products tp ON tp.id = b.tenant_product_id JOIN products p ON p.id = tp.product_id
        WHERE a.kind = 'WASTAGE' AND a.created_at >= ${r.start} AND a.created_at < ${r.end} ${inStores("a.store_id", stores)}`;
      let salesByStore = new Map<string, number>();
      let canSeeSales = true;
      try { reportStores(SALES, q.storeId); } catch { canSeeSales = false; }
      if (canSeeSales) {
        const s = await tx.$queryRaw<Record<string, unknown>[]>`
          SELECT st.name AS store, sum(s.taxable_paise) AS taxable FROM sales s JOIN stores st ON st.id = s.store_id
          WHERE s.billed_at >= ${r.start} AND s.billed_at < ${r.end} ${inStores("s.store_id", stores)} GROUP BY 1`;
        salesByStore = new Map(s.map((x) => [String(x.store), n(x.taxable)]));
      }
      const group = (key: string, label: (k: string) => string = (k) => k) => {
        const m = new Map<string, Row>();
        for (const x of lines) {
          const k = String(x[key]);
          const g = m.get(k) ?? { key: label(k), entries: 0, value: 0 };
          g.entries = n(g.entries) + 1; g.value = n(g.value) + n(x.value);
          m.set(k, g);
        }
        return [...m.values()].sort((a, b) => n(b.value) - n(a.value));
      };
      const total = lines.reduce((s, x) => s + n(x.value), 0);
      const withShare = (rows: Row[]) => rows.map((x) => ({ ...x, share: pct(n(x.value), total) }));
      const byStore = group("store").map((x) => ({ ...x, sales: salesByStore.get(String(x.key)) ?? null, ofSales: canSeeSales ? pct(n(x.value), salesByStore.get(String(x.key)) ?? 0) : null }));
      const products = new Map<string, Row>();
      for (const x of lines) {
        const k = String(x.product);
        const g = products.get(k) ?? { product: k, category: String(x.category), uom: String(x.uom), qty: 0, value: 0 };
        g.qty = Math.round((n(g.qty) + n(x.qty)) * 1000) / 1000; g.value = n(g.value) + n(x.value);
        products.set(k, g);
      }
      const top = [...products.values()].sort((a, b) => n(b.value) - n(a.value));
      const totalSales = [...salesByStore.values()].reduce((s, v) => s + v, 0);
      const kpis: Kpi[] = [
        { label: "Wasted, at cost", value: total, kind: "money" },
        ...(canSeeSales ? [{ label: "Of sales (taxable value)", value: pct(total, totalSales), kind: "pct" as const }] : []),
        { label: "Of which expired", value: lines.filter((x) => x.reason === "EXPIRED").reduce((s, x) => s + n(x.value), 0), kind: "money" },
        { label: "Write-off lines", value: lines.length, kind: "int" },
      ];
      const valueCols = (first: string): Column[] => [col("key", first), col("entries", "Lines", "int"), col("value", "Value at cost", "money"), col("share", "Share", "pct")];
      const sections: Section[] = [
          { key: "by_reason", title: "By reason", columns: valueCols("Reason"), rows: withShare(group("reason", (k) => REASON[k] ?? k)), totals: { key: "Total", entries: lines.length, value: total, share: lines.length ? 100 : 0 } },
          { key: "by_category", title: "By category", columns: valueCols("Category"), rows: withShare(group("category")), totals: { key: "Total", entries: lines.length, value: total, share: lines.length ? 100 : 0 } },
          { key: "by_store", title: "By store", columns: [col("key", "Store"), col("entries", "Lines", "int"), col("value", "Value at cost", "money"), ...(canSeeSales ? [col("sales", "Sales (taxable)", "money"), col("ofSales", "Of sales", "pct")] : [])], rows: byStore, totals: { key: "Total", entries: lines.length, value: total, ...(canSeeSales ? { sales: totalSales, ofSales: pct(total, totalSales) } : {}) } },
          { key: "by_product", title: "By product", columns: [col("product", "Product"), col("category", "Category"), col("qty", "Qty", "qty"), col("uom", "Unit"), col("value", "Value at cost", "money")], rows: top, totals: { product: "Total", value: total } },
          { key: "by_month", title: "By month", columns: [col("key", "Month"), col("entries", "Lines", "int"), col("value", "Value at cost", "money")], rows: group("month").sort((a, b) => String(a.key).localeCompare(String(b.key))) },
      ];
      return { ...head, kpis, sections };
    });
  }

  /* ---------------------------------------------------------------- best sellers */

  async bestSellers(q: TopQuery): Promise<Report> {
    const r = range(q);
    const stores = reportStores(SALES, q.storeId);
    const limit = q.limit ?? 25;
    return this.db.tx(async (tx) => {
      const head = await this.frame(tx, "best-sellers", "Best sellers", r, q.storeId, stores);
      // Cost from the batches actually sold (FEFO allocations), else the product's cost.
      const rows = await tx.$queryRaw<Record<string, unknown>[]>`
        SELECT tp.id::text AS listing, p.name AS product, coalesce(p.category, 'Uncategorised') AS category, p.uom::text AS uom,
               sum(l.qty - l.returned_qty) AS qty, count(DISTINCT l.sale_id) AS bills, sum(l.total_paise) AS sales, sum(l.taxable_paise) AS taxable,
               sum(coalesce(a.cost, round(l.qty * coalesce(tp.cost_paise, 0)))) AS cost
        FROM sale_lines l JOIN sales s ON s.id = l.sale_id JOIN tenant_products tp ON tp.id = l.tenant_product_id JOIN products p ON p.id = tp.product_id
        LEFT JOIN LATERAL (
          SELECT round(sum(sa.qty * coalesce(b.cost_paise, tp.cost_paise, 0))) AS cost FROM sale_allocations sa JOIN batches b ON b.id = sa.batch_id WHERE sa.sale_line_id = l.id
        ) a ON true
        WHERE s.billed_at >= ${r.start} AND s.billed_at < ${r.end} ${inStores("s.store_id", stores)}
        GROUP BY tp.id, p.name, p.category, p.uom`;
      const all: Row[] = rows.map((x) => {
        const taxable = n(x.taxable), cost = n(x.cost);
        return { product: String(x.product), category: String(x.category), uom: String(x.uom), qty: Math.round(n(x.qty) * 1000) / 1000, bills: n(x.bills), sales: n(x.sales), taxable, cost, margin: taxable - cost, marginPct: pct(taxable - cost, taxable) };
      });
      const sortKey = q.sort === "qty" ? "qty" : q.sort === "margin" ? "margin" : "sales";
      all.sort((a, b) => n(b[sortKey]) - n(a[sortKey]));
      const total = all.reduce((s, x) => s + n(x.sales), 0);
      const top = all.slice(0, limit).map((x, i) => ({ rank: i + 1, ...x, share: pct(n(x.sales), total) }));
      // In stock, not sold in the period.
      const sold = new Set(rows.map((x) => String(x.listing)));
      const stock = (await this.onHand(tx, stores)).filter((x) => !sold.has(String(x.listing)));
      const slowMap = new Map<string, Row>();
      for (const x of stock) {
        const g = slowMap.get(String(x.listing)) ?? { product: String(x.product), category: String(x.category), qty: 0, uom: String(x.uom), cost: 0 };
        g.qty = Math.round((n(g.qty) + n(x.qty)) * 1000) / 1000; g.cost = n(g.cost) + Math.round(n(x.qty) * n(x.unit_cost));
        slowMap.set(String(x.listing), g);
      }
      const slow = [...slowMap.values()].sort((a, b) => n(b.cost) - n(a.cost));
      return {
        ...head, sections: [
          {
            key: "top", title: `Top ${limit} by ${sortKey === "sales" ? "sales" : sortKey === "qty" ? "quantity" : "margin"}`, note: "Margin is taxable value less the cost of the batches sold.",
            columns: [col("rank", "#", "int"), col("product", "Product"), col("category", "Category"), col("qty", "Qty sold", "qty"), col("uom", "Unit"), col("bills", "Bills", "int"), col("sales", "Sales", "money"), col("share", "Share", "pct"), col("cost", "Cost", "money"), col("margin", "Margin", "money"), col("marginPct", "Margin %", "pct")],
            rows: top,
          },
          { key: "not_sold", title: "In stock but not sold in this period", columns: [col("product", "Product"), col("category", "Category"), col("qty", "Qty in stock", "qty"), col("uom", "Unit"), col("cost", "At cost", "money")], rows: slow, totals: sumRows(slow, ["cost"], { product: "Total" }) },
        ],
      };
    });
  }

  /* ---------------------------------------------------------------- stores */

  async stores(q: ReportQuery): Promise<Report> {
    const r = range(q);
    const stores = reportStores(SALES, q.storeId);
    return this.db.tx(async (tx) => {
      const head = await this.frame(tx, "stores", "Store comparison", r, q.storeId, stores);
      const rows = await tx.$queryRaw<Record<string, unknown>[]>`
        WITH s AS (
          SELECT store_id, count(*) AS bills, sum(total_paise) AS sales, count(*) FILTER (WHERE customer_id IS NOT NULL) AS linked
          FROM sales WHERE billed_at >= ${r.start} AND billed_at < ${r.end} ${inStores("store_id", stores)} GROUP BY 1),
        li AS (
          SELECT s.store_id, count(*) AS lines FROM sale_lines l JOIN sales s ON s.id = l.sale_id
          WHERE s.billed_at >= ${r.start} AND s.billed_at < ${r.end} ${inStores("s.store_id", stores)} GROUP BY 1),
        rt AS (SELECT store_id, sum(total_paise) AS returns FROM sale_returns WHERE created_at >= ${r.start} AND created_at < ${r.end} ${inStores("store_id", stores)} GROUP BY 1),
        w AS (
          SELECT a.store_id, round(sum(-al.qty * al.unit_cost_paise)) AS wastage FROM stock_adjustment_lines al JOIN stock_adjustments a ON a.id = al.adjustment_id
          WHERE a.kind = 'WASTAGE' AND a.created_at >= ${r.start} AND a.created_at < ${r.end} ${inStores("a.store_id", stores)} GROUP BY 1)
        SELECT st.id::text AS id, st.name, s.bills, s.sales, s.linked, li.lines, rt.returns, w.wastage
        FROM stores st LEFT JOIN s ON s.store_id = st.id LEFT JOIN li ON li.store_id = st.id LEFT JOIN rt ON rt.store_id = st.id LEFT JOIN w ON w.store_id = st.id
        WHERE st.is_active ${inStores("st.id", stores)}`;
      const today = todayIst(), week = addDays(today, 7);
      const stock = await this.onHand(tx, stores);
      const stockBy = new Map<string, { value: number; near: number }>();
      for (const x of stock) {
        const g = stockBy.get(String(x.store_id)) ?? { value: 0, near: 0 };
        const cost = Math.round(n(x.qty) * n(x.unit_cost));
        g.value += cost;
        if (x.expiry && String(x.expiry) >= today && String(x.expiry) <= week) g.near += cost;
        stockBy.set(String(x.store_id), g);
      }
      const out: Row[] = rows.map((x) => {
        const bills = n(x.bills), sales = n(x.sales), returns = n(x.returns), wastage = n(x.wastage);
        return {
          store: String(x.name), bills, net: sales - returns, avg: bills ? Math.round(sales / bills) : 0, items: bills ? Math.round((n(x.lines) / bills) * 10) / 10 : 0,
          returns, wastage, wastagePct: pct(wastage, sales - returns), linkedPct: pct(n(x.linked), bills),
          stock: stockBy.get(String(x.id))?.value ?? 0, near7: stockBy.get(String(x.id))?.near ?? 0,
        };
      }).sort((a, b) => n(b.net) - n(a.net));
      const t = sumRows(out, ["bills", "net", "returns", "wastage", "stock", "near7"], { store: "All stores" });
      t.avg = n(t.bills) ? Math.round((n(t.net) + n(t.returns)) / n(t.bills)) : 0;
      t.wastagePct = pct(n(t.wastage), n(t.net));
      return {
        ...head, sections: [{
          key: "stores", title: "Stores side by side", note: "Stock and near-expiry are as of now; everything else is for the period.",
          columns: [col("store", "Store"), col("bills", "Bills", "int"), col("net", "Net sales", "money"), col("avg", "Avg bill", "money"), col("items", "Lines per bill", "qty"), col("returns", "Returns", "money"),
            col("wastage", "Wastage at cost", "money"), col("wastagePct", "Wastage % of sales", "pct"), col("linkedPct", "Bills linked to the app", "pct"), col("stock", "Stock at cost", "money"), col("near7", "Expiring in 7 days", "money")],
          rows: out, totals: t,
        }],
      };
    });
  }

  /* ---------------------------------------------------------------- dashboard */

  /** The retail home page: what each role may see of today, the last two weeks, and what needs action. */
  async dashboard(storeId?: string) {
    const p = currentStaff();
    const tenantId = tenantIdOrThrow();
    const can = (perm: Permission) => {
      const s = storeScope(p.assignments, tenantId, perm);
      return s === "ALL" ? null : s.length ? s : false;
    };
    const salesScope = can("sales.read"), stockScope = can("stock.read");
    const narrow = (s: string[] | null | false) => (s === false ? false : storeId ? (s === null || s.includes(storeId) ? [storeId] : false) : s);
    const ss = narrow(salesScope), ks = narrow(stockScope);
    return this.db.tx(async (tx) => {
      const today = todayIst();
      const day = range({ from: today, to: today });
      const out: Record<string, unknown> = { today, storeId: storeId ?? null };
      if (ss !== false) {
        const now = await this.totals(tx, day, ss);
        // Same time yesterday, for a fair comparison mid-day.
        const sinceMidnight = Date.now() - day.start.getTime();
        const y = range({ from: addDays(today, -1), to: addDays(today, -1) });
        const [yest] = await tx.$queryRaw<Record<string, unknown>[]>`
          SELECT coalesce(sum(total_paise), 0) AS sales, count(*) AS bills FROM sales
          WHERE billed_at >= ${y.start} AND billed_at < ${new Date(y.start.getTime() + sinceMidnight)} ${inStores("store_id", ss)}`;
        const two = range({ from: addDays(today, -13), to: today });
        const series = (await this.salesByKey(tx, two, ss, "day")).rows.map((x) => ({ date: String(x.key), net: n(x.net), bills: n(x.bills) }));
        const st = await tx.$queryRaw<Record<string, unknown>[]>`
          SELECT st.id::text AS id, st.name, count(s.id) AS bills, coalesce(sum(s.total_paise), 0) AS sales FROM stores st
          LEFT JOIN sales s ON s.store_id = st.id AND s.billed_at >= ${day.start} AND s.billed_at < ${day.end}
          WHERE st.is_active ${inStores("st.id", ss)} GROUP BY st.id, st.name ORDER BY 4 DESC`;
        const consents = await tx.retailerConsent.count({ where: { tenantId, revokedAt: null } });
        const newConsents = await tx.retailerConsent.count({ where: { tenantId, revokedAt: null, grantedAt: { gte: addDaysDate(day.start, -6) } } });
        out.sales = {
          today: now.sales - now.returns, bills: now.bills, avg: now.avg, linkedToday: now.linked,
          sameTimeYesterday: n(yest!.sales), billsSameTimeYesterday: n(yest!.bills),
          series, stores: st.map((x) => ({ id: String(x.id), name: String(x.name), sales: n(x.sales), bills: n(x.bills) })),
          customers: { linked: consents, new7d: newConsents },
        };
      }
      if (ks !== false) {
        const stock = await this.onHand(tx, ks);
        const week = addDays(today, 7);
        const near = stock.filter((x) => x.expiry && String(x.expiry) <= week);
        const expiring = near.map((x) => ({
          product: String(x.product), batchNo: String(x.batch_no), store: String(x.store), expiryDate: String(x.expiry),
          qty: n(x.qty), uom: String(x.uom), value: Math.round(n(x.qty) * n(x.unit_cost)),
          daysLeft: Math.round((Date.parse(String(x.expiry)) - Date.parse(today)) / 86_400_000),
        })).sort((a, b) => a.daysLeft - b.daysLeft || b.value - a.value);
        const month = range({ from: `${today.slice(0, 7)}-01`, to: today });
        const lastMonthStart = `${addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7)}-01`;
        const last = range({ from: lastMonthStart, to: addDays(`${today.slice(0, 7)}-01`, -1) });
        const waste = async (rr: Range) => n((await tx.$queryRaw<Record<string, unknown>[]>`
          SELECT round(coalesce(sum(-al.qty * al.unit_cost_paise), 0)) AS v FROM stock_adjustment_lines al JOIN stock_adjustments a ON a.id = al.adjustment_id
          WHERE a.kind = 'WASTAGE' AND a.created_at >= ${rr.start} AND a.created_at < ${rr.end} ${inStores("a.store_id", ks)}`)[0]!.v);
        const low = await tx.alert.findMany({ where: { tenantId, status: "OPEN", type: "LOW_STOCK", ...(ks ? { storeId: { in: ks } } : {}) }, orderBy: { createdAt: "desc" }, take: 6 });
        const storeNames = new Map((await tx.store.findMany({ select: { id: true, name: true } })).map((s) => [s.id, s.name]));
        out.stock = {
          expired: { value: expiring.filter((x) => x.daysLeft < 0).reduce((s, x) => s + x.value, 0), batches: expiring.filter((x) => x.daysLeft < 0).length },
          next7: { value: expiring.filter((x) => x.daysLeft >= 0).reduce((s, x) => s + x.value, 0), batches: expiring.filter((x) => x.daysLeft >= 0).length },
          wastageMonth: await waste(month), wastageLastMonth: await waste(last),
          expiring: expiring.slice(0, 8),
          lowStock: low.map((a) => ({ id: a.id, title: a.title, store: a.storeId ? storeNames.get(a.storeId) ?? "" : "", at: a.createdAt })),
        };
      }
      return out;
    });
  }
}

const B2CL_LIMIT = 100_000_00;
const lastDay = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10);
};
const addDaysDate = (d: Date, days: number) => new Date(d.getTime() + days * 86_400_000);

/** Every day in the range, with zeros where nothing was billed. */
function fillDays(r: Range, rows: Row[]): Row[] {
  const by = new Map(rows.map((x) => [String(x.key), x]));
  const out: Row[] = [];
  for (let d = r.from; d <= r.to; d = addDays(d, 1)) out.push(by.get(d) ?? { key: d, bills: 0, gross: 0, discount: 0, taxable: 0, gst: 0, sales: 0, returns: 0, net: 0, avg: 0 });
  return out;
}

/* -------------------------------------------------------------------- controller */

async function send(res: Response, q: ReportQuery, report: Promise<Report>) {
  const r = await report;
  // A section's companion table (cashier shifts) is its own section in the response.
  r.sections = r.sections.flatMap((s) => (s.extra ? [{ ...s, extra: undefined }, s.extra] : [s]));
  if (q.format !== "csv") return r;
  const csv = toCsv(r, q.section);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${csv.filename}"`);
  return csv.body;
}

@ApiTags("reports")
@ApiBearerAuth()
@Controller("reports")
export class RetailReportsController {
  constructor(private readonly svc: RetailReports) {}

  @Get("dashboard") @RequirePermissions("tenant.read") @ApiOperation({ summary: "Home page: today's sales, the last 14 days, stores, expiring batches, wastage, low stock (each part by role)" })
  dashboard(@Query() q: ReportQuery) { return this.svc.dashboard(q.storeId); }

  @Get("sales") @RequirePermissions("reports.read") @ApiOperation({ summary: "Sales by day, store, cashier, category, payment mode or hour; KPIs vs the previous period. format=csv to download" })
  sales(@Query() q: SalesQuery, @Res({ passthrough: true }) res: Response) { return send(res, q, this.svc.sales(q)); }

  @Get("gst") @RequirePermissions("reports.read") @ApiOperation({ summary: "GSTR-1 style: by rate, B2B, B2C large/small, credit notes, HSN summary, documents" })
  gst(@Query() q: GstQuery, @Res({ passthrough: true }) res: Response) { return send(res, q, this.svc.gst(q)); }

  @Get("purchases") @RequirePermissions("reports.read") @ApiOperation({ summary: "Goods received by supplier, with input GST" })
  purchases(@Query() q: ReportQuery, @Res({ passthrough: true }) res: Response) { return send(res, q, this.svc.purchases(q)); }

  @Get("stock-value") @RequirePermissions("reports.read") @ApiOperation({ summary: "Stock on hand at cost, selling price and MRP, by store and category" })
  stock(@Query() q: ReportQuery, @Res({ passthrough: true }) res: Response) { return send(res, q, this.svc.stock(q)); }

  @Get("expiry") @RequirePermissions("reports.read") @ApiOperation({ summary: "Near-expiry and expired stock by batch, with value and a suggested action" })
  expiry(@Query() q: ExpiryQuery, @Res({ passthrough: true }) res: Response) { return send(res, q, this.svc.expiry(q)); }

  @Get("wastage") @RequirePermissions("reports.read") @ApiOperation({ summary: "Wastage at cost by reason, category, store, product and month" })
  wastage(@Query() q: ReportQuery, @Res({ passthrough: true }) res: Response) { return send(res, q, this.svc.wastage(q)); }

  @Get("best-sellers") @RequirePermissions("reports.read") @ApiOperation({ summary: "Top products by sales, quantity or margin; and stock that didn't sell" })
  bestSellers(@Query() q: TopQuery, @Res({ passthrough: true }) res: Response) { return send(res, q, this.svc.bestSellers(q)); }

  @Get("stores") @RequirePermissions("reports.read") @ApiOperation({ summary: "Stores side by side: sales, average bill, returns, wastage, app linking, stock" })
  stores(@Query() q: ReportQuery, @Res({ passthrough: true }) res: Response) { return send(res, q, this.svc.stores(q)); }
}
