import { Controller, Get, HttpCode, Inject, Injectable, Logger, Param, ParseUUIDPipe, Post, Query, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { IsIn, IsOptional, IsUUID } from "class-validator";
import type { AlertType, Tx } from "@smartexpiry/db";
import { DEFAULT_ALERT_WINDOWS, alertWindowFor, round3 } from "@smartexpiry/shared";
import { DbService } from "../db/db.service.js";
import { RedisService } from "../common/infra.js";
import { AppError, Problems } from "../common/problem.js";
import { currentStaff } from "../common/context.js";
import { RequirePermissions } from "../auth/decorators.js";
import { CONFIG, type AppConfig } from "../config.js";
import { emit, num, scopedStores, tenantIdOrThrow, todayIst, ymd } from "../catalogue/common.js";

export class AlertQuery {
  @ApiPropertyOptional({ enum: ["open", "all"], default: "open" }) @IsOptional() @IsIn(["open", "all"]) status?: "open" | "all";
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() storeId?: string;
}

interface Wanted {
  key: string; type: AlertType; storeId: string; tenantProductId: string; batchId: string | null; title: string; detail: Record<string, unknown>;
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/**
 * FR-INV-05: low stock, batches entering the near-expiry windows, and expired stock on hand.
 * Alerts are derived from stock, so a scan both raises new ones and resolves those whose
 * condition has cleared. One open alert per condition (unique index on the key).
 */
@Injectable()
export class AlertsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger("Alerts");
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly db: DbService, private readonly redis: RedisService, @Inject(CONFIG) private readonly config: AppConfig) {}

  onModuleInit() {
    if (this.config.alertScanMinutes > 0) {
      this.timer = setInterval(() => void this.scanAll().catch((e) => this.log.error(e)), this.config.alertScanMinutes * 60_000);
      this.timer.unref();
    }
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Every active tenant. Until the worker exists (Phase 9) the API runs this on a timer. */
  async scanAll() {
    const tenants = await this.db.as({ platform: true }, (tx) => tx.tenant.findMany({ where: { status: { in: ["ACTIVE", "PAST_DUE"] } }, select: { id: true } }));
    for (const t of tenants) await this.db.as({ tenantId: t.id }, (tx) => this.scan(tx, t.id));
  }

  async scan(tx: Tx, tenantId: string) {
    const today = todayIst();
    const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { settings: true } });
    const windows = ((tenant.settings ?? {}) as { alertWindows?: number[] }).alertWindows ?? [...DEFAULT_ALERT_WINDOWS];

    const levels = await tx.stockLevel.findMany({
      where: { batch: { tenantProduct: { isActive: true } } },
      include: { batch: { include: { tenantProduct: { include: { product: true } } } }, location: { include: { store: { select: { id: true, code: true, isActive: true } } } } },
    });
    const wanted = new Map<string, Wanted>();
    const sellable = new Map<string, { storeId: string; storeCode: string; tp: (typeof levels)[number]["batch"]["tenantProduct"]; qty: number }>();
    const byBatchStore = new Map<string, { storeId: string; storeCode: string; batch: (typeof levels)[number]["batch"]; qty: number }>();

    for (const l of levels) {
      if (!l.location.store.isActive) continue;
      const qty = num(l.qty)!;
      const expiry = ymd(l.batch.expiryDate);
      const expired = expiry !== null && expiry < today;
      const k = `${l.batch.tenantProductId}:${l.location.storeId}`;
      const s = sellable.get(k) ?? { storeId: l.location.storeId, storeCode: l.location.store.code, tp: l.batch.tenantProduct, qty: 0 };
      if (!expired) s.qty += qty;
      sellable.set(k, s);
      if (qty > 0 && expiry) {
        const bk = `${l.batchId}:${l.location.storeId}`;
        const b = byBatchStore.get(bk) ?? { storeId: l.location.storeId, storeCode: l.location.store.code, batch: l.batch, qty: 0 };
        b.qty += qty;
        byBatchStore.set(bk, b);
      }
    }

    for (const s of sellable.values()) {
      const reorder = num(s.tp.reorderLevel);
      if (reorder == null || round3(s.qty) > reorder) continue;
      wanted.set(`LOW_STOCK:${s.tp.id}:${s.storeId}`, {
        key: `LOW_STOCK:${s.tp.id}:${s.storeId}`, type: "LOW_STOCK", storeId: s.storeId, tenantProductId: s.tp.id, batchId: null,
        title: `${s.tp.product.name} is low at ${s.storeCode}`, detail: { qty: round3(s.qty), reorderLevel: reorder, uom: s.tp.product.uom },
      });
    }
    for (const b of byBatchStore.values()) {
      const expiry = ymd(b.batch.expiryDate)!;
      const daysLeft = daysBetween(today, expiry);
      const name = b.batch.tenantProduct.product.name;
      const base = { storeId: b.storeId, tenantProductId: b.batch.tenantProductId, batchId: b.batch.id };
      const detail = { batchNo: b.batch.batchNo, expiryDate: expiry, daysLeft, qty: round3(b.qty), uom: b.batch.tenantProduct.product.uom };
      if (daysLeft < 0) {
        const key = `EXPIRED:${b.batch.id}:${b.storeId}`;
        wanted.set(key, { key, type: "EXPIRED_ON_HAND", ...base, title: `${name} (${b.batch.batchNo}) expired, still on hand at ${b.storeCode}`, detail });
        continue;
      }
      const w = alertWindowFor(daysLeft, windows);
      if (w === null) continue;
      const key = `NEAR_EXPIRY:${b.batch.id}:${b.storeId}:${w}`;
      const when = daysLeft === 0 ? "today" : daysLeft === 1 ? "tomorrow" : `in ${daysLeft} days`;
      wanted.set(key, { key, type: "NEAR_EXPIRY", ...base, title: `${name} (${b.batch.batchNo}) expires ${when} at ${b.storeCode}`, detail: { ...detail, window: w } });
    }

    const open = await tx.alert.findMany({ where: { status: { not: "RESOLVED" } }, select: { id: true, key: true } });
    const stale = open.filter((a) => !wanted.has(a.key)).map((a) => a.id);
    if (stale.length) await tx.alert.updateMany({ where: { id: { in: stale } }, data: { status: "RESOLVED", resolvedAt: new Date() } });
    const openKeys = new Set(open.map((a) => a.key));
    const fresh = [...wanted.values()].filter((w) => !openKeys.has(w.key));
    if (fresh.length) {
      await tx.alert.createMany({
        data: fresh.map((w) => ({ tenantId, storeId: w.storeId, type: w.type, key: w.key, tenantProductId: w.tenantProductId, batchId: w.batchId, title: w.title, detail: w.detail as object })),
        skipDuplicates: true,
      });
      // Notifications (push, email, digest) pick these up in Phase 9.
      for (const w of fresh) await emit(tx, tenantId, "alert.raised", { type: w.type, key: w.key, storeId: w.storeId, title: w.title });
    }
    return { raised: fresh.length, resolved: stale.length, open: wanted.size };
  }

  /** Scans the caller's tenant if it hasn't been scanned in the last few minutes. */
  private async scanIfStale(tenantId: string) {
    const fresh = await this.redis.client.set(`alerts:scanned:${tenantId}`, "1", "EX", 300, "NX");
    if (fresh) await this.db.as({ tenantId }, (tx) => this.scan(tx, tenantId));
  }

  async list(q: AlertQuery) {
    const tenantId = tenantIdOrThrow();
    await this.scanIfStale(tenantId);
    const stores = scopedStores("alerts.read");
    if (q.storeId && stores && !stores.includes(q.storeId)) throw Problems.forbidden("This store isn't one of yours.");
    const storeIds = q.storeId ? [q.storeId] : stores;
    return this.db.tx(async (tx) => {
      const rows = await tx.alert.findMany({
        where: { ...(q.status === "all" ? {} : { status: { not: "RESOLVED" } }), ...(storeIds ? { storeId: { in: storeIds } } : {}) },
        orderBy: { createdAt: "desc" }, take: 300,
      });
      const rank: Record<AlertType, number> = { EXPIRED_ON_HAND: 0, NEAR_EXPIRY: 1, LOW_STOCK: 2 };
      const items = rows
        .map((a) => ({ ...a, detail: a.detail as Record<string, unknown> }))
        .sort((a, b) => (a.status === "OPEN" ? 0 : 1) - (b.status === "OPEN" ? 0 : 1) || rank[a.type] - rank[b.type] || (Number(a.detail.daysLeft ?? 999) - Number(b.detail.daysLeft ?? 999)));
      const counts = { open: rows.filter((r) => r.status === "OPEN").length, acknowledged: rows.filter((r) => r.status === "ACKNOWLEDGED").length };
      return { counts, items };
    });
  }

  async scanNow() {
    const tenantId = tenantIdOrThrow();
    await this.redis.client.set(`alerts:scanned:${tenantId}`, "1", "EX", 300);
    return this.db.as({ tenantId }, (tx) => this.scan(tx, tenantId));
  }

  async acknowledge(id: string) {
    const p = currentStaff();
    tenantIdOrThrow();
    const stores = scopedStores("alerts.read");
    return this.db.tx(async (tx) => {
      const a = await tx.alert.findUnique({ where: { id } });
      if (!a || (stores && a.storeId && !stores.includes(a.storeId))) throw Problems.notFound("Alert");
      if (a.status !== "OPEN") throw new AppError(409, "ALERT_NOT_OPEN", "This alert is no longer open.");
      await tx.alert.update({ where: { id }, data: { status: "ACKNOWLEDGED", acknowledgedBy: p.userId, acknowledgedAt: new Date() } });
      return { id, status: "ACKNOWLEDGED" };
    });
  }
}

@ApiTags("alerts")
@ApiBearerAuth()
@Controller("alerts")
export class AlertsController {
  constructor(private readonly svc: AlertsService) {}

  @Get() @RequirePermissions("alerts.read")
  @ApiOperation({ summary: "Low stock, near-expiry and expired-on-hand alerts for your stores" })
  list(@Query() q: AlertQuery) { return this.svc.list(q); }

  @Post("scan") @HttpCode(200) @RequirePermissions("alerts.read")
  @ApiOperation({ summary: "Re-check stock now (also runs on a timer)" })
  scan() { return this.svc.scanNow(); }

  @Post(":id/acknowledge") @HttpCode(200) @RequirePermissions("alerts.read")
  acknowledge(@Param("id", ParseUUIDPipe) id: string) { return this.svc.acknowledge(id); }
}
