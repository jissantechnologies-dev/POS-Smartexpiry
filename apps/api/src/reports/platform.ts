import { Controller, Get, Injectable, Query, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, IsUUID, Matches, Max, MaxLength, Min } from "class-validator";
import type { Response } from "express";
import { Prisma } from "@smartexpiry/db";
import { RequirePermissions } from "../auth/decorators.js";
import { currentStaff } from "../common/context.js";
import { DbService } from "../db/db.service.js";
import { maskMobile } from "../customer/common.js";
import { addDays, todayIst } from "../catalogue/common.js";
import { ReportQuery, col, n, pct, range, sumRows, toCsv, type Report, type Row } from "./report.js";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class AuditSearch {
  @ApiPropertyOptional({ description: "Words in the action, entity or id" }) @IsOptional() @MaxLength(80) q?: string;
  @ApiPropertyOptional({ example: "batch.expiry.correct", description: "Exact action, or a prefix ending in a dot (batch.)" }) @IsOptional() @MaxLength(60) action?: string;
  @ApiPropertyOptional({ example: "batch" }) @IsOptional() @MaxLength(40) entity?: string;
  @ApiPropertyOptional() @IsOptional() @MaxLength(80) entityId?: string;
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() actorId?: string;
  @ApiPropertyOptional({ format: "uuid", description: "Super Admin only" }) @IsOptional() @IsUUID() tenantId?: string;
  @ApiPropertyOptional({ enum: ["platform"], description: "Super Admin only: platform-level events (no business)" }) @IsOptional() @IsIn(["platform"]) scope?: "platform";
  @ApiPropertyOptional({ example: "2026-11-01" }) @IsOptional() @Matches(DATE) from?: string;
  @ApiPropertyOptional({ example: "2026-11-30" }) @IsOptional() @Matches(DATE) to?: string;
  @ApiPropertyOptional({ description: "id of the last row from the previous page" }) @IsOptional() @Type(() => Number) @IsInt() cursor?: number;
  @ApiPropertyOptional({ default: 50 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  @ApiPropertyOptional({ enum: ["json", "csv"] }) @IsOptional() @IsIn(["json", "csv"]) format?: "json" | "csv";
}

/**
 * Audit log search (Phase 10). Row-level security already limits a retailer to its own rows; the
 * platform sees everything. Actor names (staff) and masked mobiles (shoppers) are filled in.
 */
@Injectable()
export class AuditSearchService {
  constructor(private readonly db: DbService) {}

  async search(q: AuditSearch, platform: boolean) {
    const limit = q.format === "csv" ? 5000 : (q.limit ?? 50);
    const where: Prisma.AuditLogWhereInput = {
      ...(platform && q.tenantId ? { tenantId: q.tenantId } : {}),
      ...(platform && q.scope === "platform" ? { tenantId: null } : {}),
      ...(q.action ? (q.action.endsWith(".") ? { action: { startsWith: q.action } } : { action: q.action }) : {}),
      ...(q.entity ? { entity: q.entity } : {}),
      ...(q.entityId ? { entityId: q.entityId } : {}),
      ...(q.actorId ? { actorId: q.actorId } : {}),
      ...(q.q ? { OR: [{ action: { contains: q.q, mode: "insensitive" } }, { entity: { contains: q.q, mode: "insensitive" } }, { entityId: { contains: q.q } }] } : {}),
      ...(q.from || q.to ? { at: { ...(q.from ? { gte: new Date(`${q.from}T00:00:00+05:30`) } : {}), ...(q.to ? { lt: new Date(`${addDays(q.to, 1)}T00:00:00+05:30`) } : {}) } } : {}),
      ...(q.cursor ? { id: { lt: BigInt(q.cursor) } } : {}),
    };
    return this.db.tx(async (tx) => {
      const rows = await tx.auditLog.findMany({ where, orderBy: { id: "desc" }, take: limit + 1 });
      const page = rows.slice(0, limit);
      const ids = [...new Set(page.map((r) => r.actorId).filter((a): a is string => !!a))];
      const users = new Map((await tx.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } })).map((u) => [u.id, u]));
      const missing = ids.filter((i) => !users.has(i));
      const customers = platform && missing.length
        ? new Map((await tx.customer.findMany({ where: { id: { in: missing } }, select: { id: true, mobile: true } })).map((c) => [c.id, c]))
        : new Map<string, { id: string; mobile: string }>();
      const tenants = platform
        ? new Map((await tx.tenant.findMany({ where: { id: { in: [...new Set(page.map((r) => r.tenantId).filter((t): t is string => !!t))] } }, select: { id: true, legalName: true } })).map((t) => [t.id, t.legalName]))
        : new Map<string, string>();
      const actions = q.cursor ? undefined : (await tx.auditLog.groupBy({ by: ["action"], where: platform && q.tenantId ? { tenantId: q.tenantId } : {}, _count: { _all: true }, orderBy: { action: "asc" } })).map((a) => ({ action: a.action, count: a._count._all }));
      return {
        items: page.map((r) => {
          const u = r.actorId ? users.get(r.actorId) : undefined;
          const c = r.actorId && !u ? customers.get(r.actorId) : undefined;
          return {
            id: Number(r.id), at: r.at, action: r.action, entity: r.entity, entityId: r.entityId, tenantId: r.tenantId,
            tenant: r.tenantId ? (tenants.get(r.tenantId) ?? null) : null,
            actor: u ? { kind: "staff", id: u.id, name: u.name, email: u.email } : c ? { kind: "customer", id: c.id, name: maskMobile(c.mobile), email: null } : r.actorId ? { kind: "unknown", id: r.actorId, name: platform ? "A shopper" : "A shopper or former staff", email: null } : null,
            before: r.before, after: r.after, ip: r.ip,
          };
        }),
        nextCursor: rows.length > limit ? Number(page[page.length - 1]!.id) : null,
        ...(actions ? { actions } : {}),
      };
    });
  }

  /** CSV of up to 5,000 matching events. */
  async csv(q: AuditSearch, platform: boolean, res: Response) {
    const out = await this.search({ ...q, format: "csv" }, platform);
    const report: Report = {
      report: "audit", title: "Audit log", from: q.from ?? null, to: q.to ?? null, storeId: null, stores: [], generatedAt: new Date().toISOString(),
      sections: [{
        key: "events", title: "Events",
        columns: [col("at", "When (UTC)"), col("tenant", "Business"), col("actor", "Who"), col("action", "Action"), col("entity", "Entity"), col("entityId", "Id"), col("before", "Before"), col("after", "After"), col("ip", "IP")],
        rows: out.items.map((i) => ({
          at: i.at.toISOString(), tenant: i.tenant ?? (i.tenantId ? "" : "Platform"), actor: i.actor ? `${i.actor.name}${i.actor.email ? ` <${i.actor.email}>` : ""}` : "System",
          action: i.action, entity: i.entity, entityId: i.entityId, before: i.before ? JSON.stringify(i.before) : "", after: i.after ? JSON.stringify(i.after) : "", ip: i.ip ?? "",
        })),
      }],
    };
    const csv = toCsv(report);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${csv.filename}"`);
    return csv.body;
  }
}

/** Super Admin: the platform dashboard and per-retailer usage (M10). */
@Injectable()
export class PlatformReports {
  constructor(private readonly db: DbService) {}

  async dashboard() {
    return this.db.tx(async (tx) => {
      const today = todayIst();
      const month = range({ from: addDays(today, -29), to: today });
      const byStatus = Object.fromEntries((await tx.tenant.groupBy({ by: ["status"], _count: { _all: true } })).map((r) => [r.status, r._count._all]));
      const paying = await tx.tenant.findMany({
        where: { status: { in: ["ACTIVE", "PAST_DUE"] } },
        select: { subscription: { select: { pricePaise: true } }, _count: { select: { stores: { where: { isActive: true } } } } },
      });
      const weekAgo = new Date(Date.now() - 7 * 86_400_000), dayAgo = new Date(Date.now() - 86_400_000);
      const volume = await tx.$queryRaw<Record<string, unknown>[]>`
        SELECT to_char(billed_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day, count(*) AS bills, sum(total_paise) AS gmv,
               count(*) FILTER (WHERE source = 'IMPORT') AS imported, count(DISTINCT tenant_id) AS retailers
        FROM sales WHERE billed_at >= ${month.start} AND billed_at < ${month.end} GROUP BY 1 ORDER BY 1`;
      const byDay = new Map(volume.map((v) => [String(v.day), v]));
      const series = [];
      for (let d = month.from; d <= month.to; d = addDays(d, 1)) {
        const v = byDay.get(d);
        series.push({ date: d, bills: n(v?.bills), gmv: n(v?.gmv), imported: n(v?.imported), retailers: n(v?.retailers) });
      }
      const reminders24h = await tx.notification.count({ where: { channel: "IN_APP", kind: { in: ["REMINDER", "DIGEST"] }, createdAt: { gte: dayAgo } } });
      const push = await tx.notification.groupBy({ by: ["status"], where: { channel: "PUSH", createdAt: { gte: dayAgo }, status: { not: "SUPPRESSED" } }, _count: { _all: true } });
      const pushTotal = push.reduce((s, x) => s + x._count._all, 0);
      const pushOk = push.filter((x) => ["SENT", "DELIVERED", "OPENED"].includes(x.status)).reduce((s, x) => s + x._count._all, 0);

      // Integration health per connection: last activity, last 24 h success, backlog.
      const conns = await tx.$queryRaw<Record<string, unknown>[]>`
        SELECT c.id::text AS id, c.name, c.is_active, c.last_used_at, t.legal_name AS tenant,
               count(i.id) FILTER (WHERE i.received_at >= ${dayAgo}) AS received,
               count(i.id) FILTER (WHERE i.received_at >= ${dayAgo} AND i.status = 'COMPLETED') AS processed,
               count(i.id) FILTER (WHERE i.status = 'DEAD' AND i.received_at >= ${dayAgo}) AS failed,
               count(i.id) FILTER (WHERE i.status IN ('RECEIVED', 'PROCESSING', 'RETRYING')) AS queued,
               count(i.id) FILTER (WHERE i.status = 'NEEDS_MAPPING') AS waiting,
               (SELECT count(*) FROM webhook_deliveries w WHERE w.connection_id = c.id AND w.status = 'DEAD' AND w.created_at >= ${dayAgo}) AS webhook_failed
        FROM integration_connections c JOIN tenants t ON t.id = c.tenant_id LEFT JOIN imported_transactions i ON i.connection_id = c.id
        GROUP BY c.id, c.name, c.is_active, c.last_used_at, t.legal_name ORDER BY t.legal_name, c.name`;
      const integrations = conns.map((c) => {
        const received = n(c.received), failed = n(c.failed), queued = n(c.queued), waiting = n(c.waiting);
        const last = c.last_used_at ? new Date(String(c.last_used_at)) : null;
        const state = !c.is_active ? "Off" : failed > 0 && failed >= received / 2 ? "Failing" : failed > 0 || n(c.webhook_failed) > 0 || queued > 20 || waiting > 0 ? "Needs attention" : "Healthy";
        return {
          id: String(c.id), name: String(c.name), tenant: String(c.tenant), state, lastUsedAt: last,
          received24h: received, successRate: received ? pct(n(c.processed), received) : null, failed24h: failed, queued, waitingForMapping: waiting, webhookFailed24h: n(c.webhook_failed),
        };
      });
      const audit = await tx.auditLog.findMany({ orderBy: { id: "desc" }, take: 8 });
      const actorNames = new Map((await tx.user.findMany({ where: { id: { in: audit.map((a) => a.actorId).filter((x): x is string => !!x) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
      const tenantNames = new Map((await tx.tenant.findMany({ where: { id: { in: audit.map((a) => a.tenantId).filter((x): x is string => !!x) } }, select: { id: true, legalName: true } })).map((t) => [t.id, t.legalName]));
      return {
        kpis: {
          activeRetailers: (byStatus.ACTIVE ?? 0) + (byStatus.PAST_DUE ?? 0), pending: byStatus.PENDING ?? 0, byStatus,
          stores: await tx.store.count({ where: { isActive: true } }),
          mrrPaise: paying.reduce((s, t) => s + (t.subscription?.pricePaise ?? 0) * t._count.stores, 0),
          customers: await tx.customer.count(), customersNew7d: await tx.customer.count({ where: { createdAt: { gte: weekAgo } } }),
          bills30d: series.reduce((s, x) => s + x.bills, 0), gmv30dPaise: series.reduce((s, x) => s + x.gmv, 0),
          reminders24h, pushDeliveredPct: pushTotal ? pct(pushOk, pushTotal) : null,
        },
        series, integrations,
        audit: audit.map((a) => ({ id: Number(a.id), at: a.at, action: a.action, entity: a.entity, actor: a.actorId ? (actorNames.get(a.actorId) ?? "A shopper") : "System", tenant: a.tenantId ? (tenantNames.get(a.tenantId) ?? null) : null })),
      };
    });
  }

  /** Per-retailer usage for a period (billing checks, adoption, who is quiet). */
  async usage(q: ReportQuery): Promise<Report> {
    const r = range(q);
    return this.db.tx(async (tx) => {
      const rows = await tx.$queryRaw<Record<string, unknown>[]>`
        WITH s AS (
          SELECT tenant_id, count(*) AS bills, sum(total_paise) AS gmv, count(*) FILTER (WHERE source = 'IMPORT') AS imported,
                 count(*) FILTER (WHERE customer_id IS NOT NULL) AS linked, max(billed_at) AS last_bill
          FROM sales WHERE billed_at >= ${r.start} AND billed_at < ${r.end} GROUP BY 1),
        lb AS (SELECT tenant_id, max(billed_at) AS last_bill FROM sales GROUP BY 1)
        SELECT t.id::text AS id, t.legal_name AS name, t.status::text AS status, t.city, sub.plan::text AS plan, sub.price_paise,
               (SELECT count(*) FROM stores st WHERE st.tenant_id = t.id AND st.is_active) AS stores,
               (SELECT count(*) FROM terminals te WHERE te.tenant_id = t.id AND te.is_active) AS terminals,
               (SELECT count(DISTINCT ur.user_id) FROM user_roles ur WHERE ur.tenant_id = t.id) AS staff,
               (SELECT count(*) FROM retailer_consents rc WHERE rc.tenant_id = t.id AND rc.revoked_at IS NULL) AS customers,
               (SELECT count(*) FROM integration_connections ic WHERE ic.tenant_id = t.id AND ic.is_active) AS connections,
               s.bills, s.gmv, s.imported, s.linked, lb.last_bill
        FROM tenants t LEFT JOIN subscriptions sub ON sub.tenant_id = t.id LEFT JOIN s ON s.tenant_id = t.id LEFT JOIN lb ON lb.tenant_id = t.id
        ORDER BY s.gmv DESC NULLS LAST, t.legal_name`;
      const status: Record<string, string> = { ACTIVE: "Active", PENDING: "Pending approval", PAST_DUE: "Past due", SUSPENDED: "Suspended", REJECTED: "Rejected", TRIAL: "Trial" };
      const out: Row[] = rows.map((x) => ({
        name: String(x.name), city: String(x.city ?? ""), status: status[String(x.status)] ?? String(x.status), plan: x.plan ? String(x.plan) : "",
        stores: n(x.stores), terminals: n(x.terminals), staff: n(x.staff), connections: n(x.connections),
        bills: n(x.bills), gmv: n(x.gmv), imported: n(x.imported), linkedPct: pct(n(x.linked), n(x.bills)), customers: n(x.customers),
        mrr: n(x.price_paise) * n(x.stores), lastBill: x.last_bill ? new Date(String(x.last_bill)).toISOString().slice(0, 10) : "",
      }));
      return {
        report: "usage", title: "Retailer usage", from: r.from, to: r.to, storeId: null, stores: [], generatedAt: new Date().toISOString(),
        kpis: [
          { label: "Bills", value: out.reduce((s, x) => s + n(x.bills), 0), kind: "int" },
          { label: "Value billed (GMV)", value: out.reduce((s, x) => s + n(x.gmv), 0), kind: "money" },
          { label: "Imported from other POS", value: out.reduce((s, x) => s + n(x.imported), 0), kind: "int" },
          { label: "Retailers with no bills", value: out.filter((x) => x.status === "Active" && !n(x.bills)).length, kind: "int" },
        ],
        sections: [{
          key: "retailers", title: "By retailer", note: "Linked: bills attached to a shopper's SmartExpiry kitchen with consent.",
          columns: [col("name", "Retailer"), col("city", "City"), col("status", "Status"), col("plan", "Plan"), col("stores", "Stores", "int"), col("terminals", "Tills", "int"), col("staff", "Staff", "int"),
            col("connections", "POS connections", "int"), col("bills", "Bills", "int"), col("gmv", "Value billed", "money"), col("imported", "Imported bills", "int"), col("linkedPct", "Linked", "pct"),
            col("customers", "App customers", "int"), col("mrr", "MRR", "money"), col("lastBill", "Last bill", "date")],
          rows: out, totals: sumRows(out, ["stores", "terminals", "staff", "connections", "bills", "gmv", "imported", "customers", "mrr"], { name: "All retailers" }),
        }],
      };
    });
  }
}

@ApiTags("platform")
@ApiBearerAuth()
@Controller("admin")
export class PlatformReportsController {
  constructor(private readonly svc: PlatformReports, private readonly audit: AuditSearchService) {}

  @Get("dashboard") @RequirePermissions("platform.tenants.read") @ApiOperation({ summary: "Platform overview: retailers, MRR, 30-day volume, reminders, integration health, recent audit" })
  dashboard() { return this.svc.dashboard(); }

  @Get("reports/usage") @RequirePermissions("platform.tenants.read") @ApiOperation({ summary: "Per-retailer usage for a period; format=csv to download" })
  async usage(@Query() q: ReportQuery, @Res({ passthrough: true }) res: Response) {
    const r = await this.svc.usage(q);
    if (q.format !== "csv") return r;
    const csv = toCsv(r);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${csv.filename}"`);
    return csv.body;
  }

  @Get("audit") @RequirePermissions("platform.audit.read") @ApiOperation({ summary: "Search the audit log across the platform; format=csv to download (up to 5,000 rows)" })
  search(@Query() q: AuditSearch, @Res({ passthrough: true }) res: Response) {
    return q.format === "csv" ? this.audit.csv(q, true, res) : this.audit.search(q, true);
  }
}

@ApiTags("tenant")
@ApiBearerAuth()
@Controller()
export class TenantAuditController {
  constructor(private readonly audit: AuditSearchService) {}

  @Get("audit") @RequirePermissions("audit.read") @ApiOperation({ summary: "Search your business's audit log; format=csv to download" })
  search(@Query() q: AuditSearch, @Res({ passthrough: true }) res: Response) {
    currentStaff();
    const own = { ...q, tenantId: undefined, scope: undefined };
    return q.format === "csv" ? this.audit.csv(own, false, res) : this.audit.search(own, false);
  }
}
