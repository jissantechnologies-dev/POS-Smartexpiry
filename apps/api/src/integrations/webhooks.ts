import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Inject, Injectable } from "@nestjs/common";
import type { Prisma, Tx } from "@smartexpiry/db";
import { WEBHOOK_MAX_ATTEMPTS, webhookRetryDelayMs, type WebhookEvent } from "@smartexpiry/shared";
import { CONFIG, type AppConfig } from "../config.js";
import { DbService } from "../db/db.service.js";
import { AppError } from "../common/problem.js";
import { IntegrationQueue } from "./queue.js";
import { SecretBox, signature } from "./secrets.js";

/** Signing secrets, unsealed with the server's key. */
@Injectable()
export class IntegrationSecrets extends SecretBox {
  constructor(@Inject(CONFIG) config: AppConfig) { super(config.jwtSecret); }
}

/* ---------------------------------------------------------------- where webhooks may go */

function privateV4(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number) as [number, number];
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
}
function privateV6(ip: string): boolean {
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:") && v.includes(".")) return privateV4(v.slice(7));
  return v === "::" || v === "::1" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe8") || v.startsWith("fe9")
    || v.startsWith("fea") || v.startsWith("feb") || v.startsWith("ff");
}

/**
 * Webhooks go to the retailer's POS on the internet, never to our own network: https only,
 * and the host mustn't resolve to a private, loopback or link-local address (SSRF). Checked
 * when the URL is saved and again before each delivery, because DNS can change.
 */
export async function webhookUrlProblem(raw: string, allowPrivate: boolean): Promise<string | null> {
  let u: URL;
  try { u = new URL(raw); } catch { return "Enter a full URL, starting with https://."; }
  if (u.username || u.password) return "Don't put credentials in the URL; we sign every request instead.";
  if (u.protocol !== "https:" && !(allowPrivate && u.protocol === "http:")) return "Webhook URLs must use https.";
  if (allowPrivate) return null;
  const host = u.hostname.replace(/^\[|\]$/g, "");
  let addrs: string[];
  try {
    addrs = isIP(host) ? [host] : (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);
  } catch {
    return `${host} doesn't resolve.`;
  }
  if (!addrs.length || addrs.some((a) => (isIP(a) === 4 ? privateV4(a) : privateV6(a)))) return "Webhook URLs must point to a public internet address.";
  return null;
}

/* ---------------------------------------------------------------- deliveries */

/** Outbound webhooks (import.completed, import.failed, batch.expiry_corrected), signed and retried 8 times over about a day. */
@Injectable()
export class WebhooksService {
  constructor(
    private readonly db: DbService, private readonly queue: IntegrationQueue, private readonly secrets: IntegrationSecrets,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {
    queue.register("delivery", (id, tenantId) => this.deliver(id, tenantId));
  }

  /** Records a delivery in the caller's transaction. Queue the returned id once it commits. */
  async record(tx: Tx, tenantId: string, connectionId: string, event: WebhookEvent, data: Record<string, unknown>): Promise<string | null> {
    const c = await tx.integrationConnection.findUnique({ where: { id: connectionId }, select: { webhookUrl: true, isActive: true } });
    if (!c?.webhookUrl || !c.isActive) return null;
    const d = await tx.webhookDelivery.create({ data: { tenantId, connectionId, event, payload: data as Prisma.InputJsonValue }, select: { id: true } });
    return d.id;
  }

  /** The same event to every connection of the tenant that has a webhook. */
  async recordForTenant(tx: Tx, tenantId: string, event: WebhookEvent, data: Record<string, unknown>): Promise<string[]> {
    const conns = await tx.integrationConnection.findMany({ where: { isActive: true, webhookUrl: { not: null } }, select: { id: true } });
    const ids: string[] = [];
    for (const c of conns) {
      const id = await this.record(tx, tenantId, c.id, event, data);
      if (id) ids.push(id);
    }
    return ids;
  }

  send(ids: (string | null)[], tenantId: string) {
    return Promise.all(ids.filter((x): x is string => !!x).map((id) => this.queue.add("delivery", id, tenantId)));
  }

  /** One delivery attempt. The row is leased for a minute so a second worker leaves it alone. */
  async deliver(id: string, tenantId: string) {
    const now = new Date();
    const claim = await this.db.as({ tenantId }, async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM webhook_deliveries WHERE id = ${id}::uuid FOR UPDATE SKIP LOCKED`;
      if (!locked.length) return null;
      const d = await tx.webhookDelivery.findUnique({ where: { id }, include: { connection: true } });
      if (!d || (d.status !== "PENDING" && d.status !== "RETRYING")) return null;
      if (d.nextAttemptAt && d.nextAttemptAt.getTime() > now.getTime() + 1000) return null;
      await tx.webhookDelivery.update({ where: { id }, data: { attempts: { increment: 1 }, nextAttemptAt: new Date(now.getTime() + 60_000) } });
      return { ...d, attempts: d.attempts + 1 };
    });
    if (!claim) return;

    let statusCode: number | null = null;
    let error: string | null = null;
    const url = claim.connection.webhookUrl;
    if (!url || !claim.connection.isActive) {
      error = "The connection has no webhook URL any more, or was switched off.";
    } else if (SecretBox.isUnset(claim.connection.secretEnc)) {
      error = "This connection has no signing secret yet. Rotate its key, then send again.";
    } else {
      const problem = await webhookUrlProblem(url, this.config.integrations.allowPrivateWebhooks);
      if (problem) {
        error = problem;
      } else {
        const ts = String(Math.floor(Date.now() / 1000));
        const body = JSON.stringify({ id: claim.id, event: claim.event, createdAt: claim.createdAt.toISOString(), data: claim.payload });
        try {
          const res = await fetch(url, {
            method: "POST", redirect: "manual", signal: AbortSignal.timeout(10_000), body,
            headers: {
              "content-type": "application/json", "user-agent": "SmartExpiry-Webhooks/1",
              "x-se-event": claim.event, "x-se-delivery": claim.id, "x-se-timestamp": ts,
              "x-se-signature": signature(this.secrets.open(claim.connection.secretEnc), ts, body),
            },
          });
          statusCode = res.status;
          if (res.status < 200 || res.status >= 300) {
            const text = (await res.text().catch(() => "")).slice(0, 200).replace(/\s+/g, " ").trim();
            error = `HTTP ${res.status}${text ? `: ${text}` : ""}`;
          }
        } catch (e) {
          error = (e as Error).name === "TimeoutError" ? "No response within 10 seconds." : `Couldn't connect: ${(e as Error).message}`;
        }
      }
    }

    const done = !error;
    const dead = !done && claim.attempts >= WEBHOOK_MAX_ATTEMPTS;
    const delay = webhookRetryDelayMs(claim.attempts) * this.config.integrations.retryScale;
    await this.db.as({ tenantId }, (tx) => tx.webhookDelivery.update({
      where: { id },
      data: done
        ? { status: "DELIVERED", deliveredAt: new Date(), lastStatusCode: statusCode, lastError: null, nextAttemptAt: null }
        : { status: dead ? "DEAD" : "RETRYING", lastStatusCode: statusCode, lastError: error!.slice(0, 500), nextAttemptAt: dead ? null : new Date(Date.now() + delay) },
    }));
    if (!done && !dead) await this.queue.add("delivery", id, tenantId, { delayMs: delay, attempt: claim.attempts });
  }

  /** Portal: send again now (from the monitor, FR-INT-06). Delivered ones go again too, e.g. after the POS lost one. */
  async replay(tx: Tx, id: string) {
    const d = await tx.webhookDelivery.findUnique({ where: { id }, select: { id: true, status: true } });
    if (!d) throw new AppError(404, "NOT_FOUND", "Webhook delivery was not found.");
    await tx.webhookDelivery.update({ where: { id }, data: { status: "PENDING", attempts: 0, nextAttemptAt: null, lastError: null } });
    return d.id;
  }
}
