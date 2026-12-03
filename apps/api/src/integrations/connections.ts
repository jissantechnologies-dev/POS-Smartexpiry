import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsObject, IsOptional, IsString, IsUUID, MaxLength, MinLength, ValidateIf } from "class-validator";
import type { Prisma } from "@smartexpiry/db";
import { DELIVERY_STATUSES, allowlistEntryProblem, fieldMappingProblem, type DeliveryStatus } from "@smartexpiry/shared";
import { CONFIG, type AppConfig } from "../config.js";
import { DbService } from "../db/db.service.js";
import { AuditService } from "../common/infra.js";
import { AppError, Problems } from "../common/problem.js";
import { currentStaff } from "../common/context.js";
import { RequirePermissions } from "../auth/decorators.js";
import { fieldError, tenantIdOrThrow } from "../catalogue/common.js";
import { IntegrationSecrets, WebhooksService, webhookUrlProblem } from "./webhooks.js";
import { SecretBox, newCredentials } from "./secrets.js";

const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);

export class ConnectionCreateDto {
  @ApiProperty({ example: "GoFrugal – RS Puram" }) @Transform(trim) @IsString() @MinLength(2) @MaxLength(80) name: string;
  @ApiPropertyOptional({ format: "uuid", description: "Store for bills that don't send a storeCode" }) @IsOptional() @IsUUID() defaultStoreId?: string;
  @ApiPropertyOptional({ example: "https://pos.example.in/smartexpiry/webhook" }) @IsOptional() @Transform(trim) @IsString() @MaxLength(500) webhookUrl?: string;
  @ApiPropertyOptional({ type: [String], example: ["203.0.113.0/24"] }) @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) ipAllowlist?: string[];
  @ApiPropertyOptional({ example: { externalTxnId: "billNo", lines: "items" } }) @IsOptional() @IsObject() fieldMapping?: Record<string, string>;
}
export class ConnectionUpdateDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MinLength(2) @MaxLength(80) name?: string;
  @ApiPropertyOptional({ format: "uuid", nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID() defaultStoreId?: string | null;
  @ApiPropertyOptional({ nullable: true, description: "null or empty removes the webhook" }) @IsOptional() @ValidateIf((_, v) => v !== null) @Transform(trim) @IsString() @MaxLength(500) webhookUrl?: string | null;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) ipAllowlist?: string[];
  @ApiPropertyOptional() @IsOptional() @IsObject() fieldMapping?: Record<string, string>;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}
export class DeliveriesQuery {
  @ApiPropertyOptional({ format: "uuid" }) @IsOptional() @IsUUID() connectionId?: string;
  @ApiPropertyOptional({ enum: DELIVERY_STATUSES }) @IsOptional() @IsIn(DELIVERY_STATUSES) status?: DeliveryStatus;
}

/**
 * Integration connections (FR-INT-01) and their health (FR-INT-06). The API key and signing
 * secret are shown once, when created or rotated; afterwards only the key's prefix is.
 */
@Injectable()
export class ConnectionsService {
  constructor(
    private readonly db: DbService, private readonly audit: AuditService, private readonly secrets: IntegrationSecrets,
    private readonly webhooks: WebhooksService, @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private async checkSettings(dto: { webhookUrl?: string | null; ipAllowlist?: string[]; fieldMapping?: Record<string, string> }) {
    if (dto.webhookUrl) {
      const p = await webhookUrlProblem(dto.webhookUrl, this.config.integrations.allowPrivateWebhooks);
      if (p) throw fieldError("webhookUrl", p);
    }
    dto.ipAllowlist?.forEach((e, i) => {
      const p = allowlistEntryProblem(e);
      if (p) throw fieldError(`ipAllowlist.${i}`, p);
    });
    if (dto.fieldMapping) {
      const p = fieldMappingProblem(dto.fieldMapping);
      if (p) throw fieldError("fieldMapping", p);
    }
  }

  async list() {
    tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const since = new Date(Date.now() - 86_400_000);
      const conns = await tx.integrationConnection.findMany({ orderBy: { createdAt: "asc" }, include: { defaultStore: { select: { id: true, code: true, name: true } } } });
      const counts = await tx.importedTransaction.groupBy({ by: ["connectionId", "status"], where: { receivedAt: { gte: since } }, _count: { _all: true } });
      const waiting = await tx.importedTransaction.groupBy({ by: ["connectionId", "status"], where: { status: { in: ["NEEDS_MAPPING", "RETRYING", "DEAD"] } }, _count: { _all: true } });
      const last = await tx.importedTransaction.groupBy({ by: ["connectionId"], _max: { receivedAt: true } });
      const latency = await tx.$queryRaw<{ connection_id: string; ms: number | null }[]>`
        SELECT connection_id, (avg(EXTRACT(EPOCH FROM processed_at - received_at)) * 1000)::float AS ms
        FROM imported_transactions WHERE status = 'COMPLETED' AND attempts = 1 AND received_at >= ${since} GROUP BY connection_id`; // first-attempt bills: waiting on a person to map an item isn't processing time
      const pendingMaps = await tx.itemMapping.groupBy({ by: ["connectionId"], where: { status: "PENDING" }, _count: { _all: true } });
      const failingHooks = await tx.webhookDelivery.groupBy({ by: ["connectionId"], where: { status: { in: ["RETRYING", "DEAD"] } }, _count: { _all: true } });
      return conns.map((c) => {
        const n = (s: string) => counts.find((x) => x.connectionId === c.id && x.status === s)?._count._all ?? 0;
        const w = (s: string) => waiting.find((x) => x.connectionId === c.id && x.status === s)?._count._all ?? 0;
        const received = counts.filter((x) => x.connectionId === c.id).reduce((a, x) => a + x._count._all, 0);
        const dead = w("DEAD");
        const mapping = w("NEEDS_MAPPING");
        return {
          id: c.id, name: c.name, keyPrefix: c.keyPrefix, needsKey: SecretBox.isUnset(c.secretEnc), isActive: c.isActive, webhookUrl: c.webhookUrl, ipAllowlist: c.ipAllowlist, fieldMapping: c.fieldMapping,
          defaultStore: c.defaultStore, createdAt: c.createdAt, rotatedAt: c.rotatedAt, lastUsedAt: c.lastUsedAt,
          lastReceivedAt: last.find((x) => x.connectionId === c.id)?._max.receivedAt ?? null,
          last24h: { received, completed: n("COMPLETED"), failed: n("DEAD") },
          backlog: { needsMapping: mapping, retrying: w("RETRYING"), dead },
          pendingMappings: pendingMaps.find((x) => x.connectionId === c.id)?._count._all ?? 0,
          failingWebhooks: failingHooks.find((x) => x.connectionId === c.id)?._count._all ?? 0,
          avgLatencyMs: latency.find((x) => x.connection_id === c.id)?.ms ?? null,
          health: !c.isActive ? "off" : dead > 0 ? "failing" : mapping > 0 || w("RETRYING") > 0 ? "attention" : "ok",
        };
      });
    });
  }

  async create(dto: ConnectionCreateDto) {
    const tenantId = tenantIdOrThrow();
    const p = currentStaff();
    await this.checkSettings(dto);
    const cred = newCredentials();
    return this.db.tx(async (tx) => {
      const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { offering: true } });
      if (tenant.offering === "POS") throw new AppError(403, "OFFERING_NOT_INCLUDED", "Your plan is Smart POS only. Ask SmartExpiry to add the integration module to connect another POS.");
      if (dto.defaultStoreId && !(await tx.store.count({ where: { id: dto.defaultStoreId } }))) throw fieldError("defaultStoreId", "That store isn't in your business.");
      const c = await tx.integrationConnection.create({
        data: {
          tenantId, name: dto.name, keyPrefix: cred.keyPrefix, apiKeyHash: cred.apiKeyHash, secretEnc: this.secrets.seal(cred.secret),
          webhookUrl: dto.webhookUrl || null, ipAllowlist: dto.ipAllowlist?.map((e) => e.trim()) ?? [], fieldMapping: (dto.fieldMapping ?? {}) as Prisma.InputJsonValue,
          defaultStoreId: dto.defaultStoreId ?? null, createdBy: p.userId,
        },
      });
      await this.audit.write(tx, { tenantId, action: "integration.connection.create", entity: "integration_connection", entityId: c.id, after: { name: c.name, keyPrefix: c.keyPrefix } });
      return { connection: { id: c.id, name: c.name, keyPrefix: c.keyPrefix }, apiKey: cred.apiKey, secret: cred.secret };
    });
  }

  async update(id: string, dto: ConnectionUpdateDto) {
    const tenantId = tenantIdOrThrow();
    await this.checkSettings(dto);
    return this.db.tx(async (tx) => {
      const c = await tx.integrationConnection.findUnique({ where: { id } });
      if (!c) throw Problems.notFound("Connection");
      if (dto.defaultStoreId && !(await tx.store.count({ where: { id: dto.defaultStoreId } }))) throw fieldError("defaultStoreId", "That store isn't in your business.");
      const data = {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.defaultStoreId !== undefined ? { defaultStoreId: dto.defaultStoreId } : {}),
        ...(dto.webhookUrl !== undefined ? { webhookUrl: dto.webhookUrl || null } : {}),
        ...(dto.ipAllowlist !== undefined ? { ipAllowlist: dto.ipAllowlist.map((e) => e.trim()) } : {}),
        ...(dto.fieldMapping !== undefined ? { fieldMapping: dto.fieldMapping as Prisma.InputJsonValue } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      };
      const u = await tx.integrationConnection.update({ where: { id }, data });
      await this.audit.write(tx, {
        tenantId, action: "integration.connection.update", entity: "integration_connection", entityId: id,
        before: { name: c.name, webhookUrl: c.webhookUrl, ipAllowlist: c.ipAllowlist, isActive: c.isActive }, after: dto,
      });
      return { id: u.id, name: u.name, isActive: u.isActive };
    });
  }

  /** New key and secret; the old ones stop working at once. */
  async rotate(id: string) {
    const tenantId = tenantIdOrThrow();
    const cred = newCredentials();
    return this.db.tx(async (tx) => {
      if (!(await tx.integrationConnection.count({ where: { id } }))) throw Problems.notFound("Connection");
      await tx.integrationConnection.update({ where: { id }, data: { keyPrefix: cred.keyPrefix, apiKeyHash: cred.apiKeyHash, secretEnc: this.secrets.seal(cred.secret), rotatedAt: new Date() } });
      await this.audit.write(tx, { tenantId, action: "integration.connection.rotate", entity: "integration_connection", entityId: id, after: { keyPrefix: cred.keyPrefix } });
      return { id, keyPrefix: cred.keyPrefix, apiKey: cred.apiKey, secret: cred.secret };
    });
  }

  /** Sends a signed "ping" so the POS team can check their receiver. */
  async ping(id: string) {
    const tenantId = tenantIdOrThrow();
    const did = await this.db.tx(async (tx) => {
      const c = await tx.integrationConnection.findUnique({ where: { id } });
      if (!c) throw Problems.notFound("Connection");
      if (!c.webhookUrl) throw new AppError(409, "NO_WEBHOOK_URL", "Add a webhook URL to this connection first.");
      return this.webhooks.record(tx, tenantId, id, "ping", { connectionId: id, message: "Test from SmartExpiry" });
    });
    await this.webhooks.send([did], tenantId);
    return { deliveryId: did };
  }

  async deliveries(q: DeliveriesQuery) {
    tenantIdOrThrow();
    return this.db.tx(async (tx) => {
      const rows = await tx.webhookDelivery.findMany({
        where: { ...(q.connectionId ? { connectionId: q.connectionId } : {}), ...(q.status ? { status: q.status } : {}) },
        include: { connection: { select: { name: true } } }, orderBy: { createdAt: "desc" }, take: 200,
      });
      return rows.map((d) => ({
        id: d.id, connection: { id: d.connectionId, name: d.connection.name }, event: d.event, status: d.status, attempts: d.attempts,
        lastStatusCode: d.lastStatusCode, error: d.lastError, createdAt: d.createdAt, deliveredAt: d.deliveredAt, nextAttemptAt: d.nextAttemptAt, payload: d.payload,
      }));
    });
  }

  async replayDelivery(id: string) {
    const tenantId = tenantIdOrThrow();
    const did = await this.db.tx(async (tx) => {
      const r = await this.webhooks.replay(tx, id);
      await this.audit.write(tx, { tenantId, action: "integration.webhook.replay", entity: "webhook_delivery", entityId: id });
      return r;
    });
    await this.webhooks.send([did], tenantId);
    return { id: did, status: "PENDING" };
  }
}

@ApiTags("integrations")
@ApiBearerAuth()
@Controller("integrations")
export class ConnectionsController {
  constructor(private readonly svc: ConnectionsService) {}

  @Get("connections") @RequirePermissions("integrations.manage")
  @ApiOperation({ summary: "Connections with their health over the last 24 hours" })
  list() { return this.svc.list(); }

  @Post("connections") @RequirePermissions("integrations.manage")
  @ApiOperation({ summary: "Connect a POS: returns the API key and signing secret once" })
  create(@Body() dto: ConnectionCreateDto) { return this.svc.create(dto); }

  @Patch("connections/:id") @RequirePermissions("integrations.manage")
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: ConnectionUpdateDto) { return this.svc.update(id, dto); }

  @Post("connections/:id/rotate") @HttpCode(200) @RequirePermissions("integrations.manage")
  @ApiOperation({ summary: "Issue a new API key and secret; the old ones stop working immediately" })
  rotate(@Param("id", ParseUUIDPipe) id: string) { return this.svc.rotate(id); }

  @Post("connections/:id/ping") @HttpCode(200) @RequirePermissions("integrations.manage")
  @ApiOperation({ summary: "Send a signed test webhook" })
  ping(@Param("id", ParseUUIDPipe) id: string) { return this.svc.ping(id); }

  @Get("deliveries") @RequirePermissions("integrations.manage")
  @ApiOperation({ summary: "Outbound webhooks and their delivery state" })
  deliveries(@Query() q: DeliveriesQuery) { return this.svc.deliveries(q); }

  @Post("deliveries/:id/replay") @HttpCode(200) @RequirePermissions("integrations.manage")
  replayDelivery(@Param("id", ParseUUIDPipe) id: string) { return this.svc.replayDelivery(id); }
}
