import { Prisma } from "@smartexpiry/db";
import { storeScope, type Permission } from "@smartexpiry/shared";
import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsIn, IsOptional, IsUUID, Matches } from "class-validator";
import { currentStaff } from "../common/context.js";
import { AppError, Problems } from "../common/problem.js";
import { addDays, tenantIdOrThrow, todayIst } from "../catalogue/common.js";

/**
 * Every report is one or more tables ("sections") of typed columns, so the web renders and the CSV
 * export writes them the same way. Money is in paise; quantities in their unit.
 */
export type ColumnKind = "text" | "money" | "qty" | "int" | "pct" | "date";
export interface Column { key: string; label: string; kind: ColumnKind }
export type Row = Record<string, string | number | null>;
export interface Section { key: string; title: string; note?: string; columns: Column[]; rows: Row[]; totals?: Row; /** A companion table, sent as its own section. */ extra?: Section }
export interface Kpi { label: string; value: number; kind: ColumnKind; prev?: number | null; hint?: string }
export interface Report {
  report: string; title: string; from: string | null; to: string | null; storeId: string | null;
  stores: { id: string; code: string; name: string }[];
  generatedAt: string; kpis?: Kpi[]; notes?: string[]; sections: Section[];
}

export const col = (key: string, label: string, kind: ColumnKind = "text"): Column => ({ key, label, kind });

const DATE = /^\d{4}-\d{2}-\d{2}$/;
export class ReportQuery {
  @ApiPropertyOptional({ example: "2026-11-01", description: "First day (India time); default 29 days before `to`" }) @IsOptional() @Matches(DATE) from?: string;
  @ApiPropertyOptional({ example: "2026-11-30", description: "Last day, inclusive; default today" }) @IsOptional() @Matches(DATE) to?: string;
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() storeId?: string;
  @ApiPropertyOptional({ enum: ["json", "csv"] }) @IsOptional() @IsIn(["json", "csv"]) format?: "json" | "csv";
  @ApiPropertyOptional({ description: "With format=csv: which table (default the first)" }) @IsOptional() @Matches(/^[a-z0-9_]{1,30}$/) section?: string;
}

export interface Range { from: string; to: string; start: Date; end: Date; days: number }

/** Inclusive India-time days → [start, end) instants. At most 400 days. */
export function range(q: { from?: string; to?: string }, defaultDays = 30): Range {
  const to = q.to ?? todayIst();
  const from = q.from ?? addDays(to, -(defaultDays - 1));
  if (from > to) throw new AppError(400, "VALIDATION_FAILED", "The start date is after the end date.", { errors: [{ field: "from", message: "Must be on or before the end date." }] });
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  if (days > 400) throw new AppError(400, "VALIDATION_FAILED", "Choose at most 400 days.", { errors: [{ field: "from", message: "At most 400 days." }] });
  return { from, to, days, start: new Date(`${from}T00:00:00+05:30`), end: new Date(`${addDays(to, 1)}T00:00:00+05:30`) };
}

/** The period just before, the same length (for "vs previous period"). */
export const previous = (r: Range): Range => range({ from: addDays(r.from, -r.days), to: addDays(r.from, -1) });

/**
 * Stores the caller may report on, needing every permission given (e.g. reports.read and sales.read).
 * null = all stores. A storeId narrows to that one store (403 if it isn't theirs).
 */
export function reportStores(perms: Permission[], storeId?: string): string[] | null {
  const p = currentStaff();
  const tenantId = tenantIdOrThrow();
  let scope: string[] | null = null;
  for (const perm of perms) {
    const s = storeScope(p.assignments, tenantId, perm);
    if (s === "ALL") continue;
    if (!s.length) throw Problems.forbidden("Your role doesn't include this report.");
    scope = scope === null ? s : scope.filter((x) => s.includes(x));
  }
  if (scope && !scope.length) throw Problems.forbidden("Your role doesn't include this report.");
  if (storeId) {
    if (scope && !scope.includes(storeId)) throw Problems.forbidden("This store isn't one of yours.");
    return [storeId];
  }
  return scope;
}

/** `AND <column> = ANY(stores)` or nothing. */
export const inStores = (column: string, stores: string[] | null) =>
  stores ? Prisma.sql`AND ${Prisma.raw(column)} = ANY(${stores}::uuid[])` : Prisma.empty;

/** bigint, Decimal, string or null from a raw query → number. */
export const n = (v: unknown): number => (v === null || v === undefined ? 0 : typeof v === "number" ? v : Number(String(v)));

export function sumRows(rows: Row[], keys: string[], label: Row = {}): Row {
  const out: Row = { ...label };
  for (const k of keys) out[k] = rows.reduce((s, r) => s + n(r[k]), 0);
  return out;
}

export const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : 0);

/* ------------------------------------------------------------------ CSV */

function cell(c: Column, v: string | number | null | undefined): string {
  if (v === null || v === undefined) return "";
  let s: string;
  if (c.kind === "money") s = (n(v) / 100).toFixed(2);
  else if (c.kind === "qty") s = String(Math.round(n(v) * 1000) / 1000);
  else s = String(v);
  // Spreadsheet formula injection: text that starts like a formula is shown as text.
  if (c.kind === "text" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** One section as CSV (UTF-8 with BOM so Excel reads Hindi and ₹ correctly). Money in rupees. */
export function toCsv(report: Report, sectionKey?: string): { filename: string; body: string } {
  const sec = report.sections.find((s) => s.key === sectionKey) ?? report.sections[0];
  if (!sec) throw Problems.notFound("Report section");
  const head = sec.columns.map((c) => cell({ ...c, kind: "text" }, c.kind === "money" ? `${c.label} (₹)` : c.label)).join(",");
  const lines = [...sec.rows, ...(sec.totals ? [sec.totals] : [])].map((r) => sec.columns.map((c) => cell(c, r[c.key])).join(","));
  const period = report.from ? `_${report.from}_${report.to}` : `_${report.generatedAt.slice(0, 10)}`;
  return { filename: `${report.report}-${sec.key}${period}.csv`.replace(/[^a-zA-Z0-9_.-]/g, "-"), body: "﻿" + [head, ...lines].join("\r\n") + "\r\n" };
}
