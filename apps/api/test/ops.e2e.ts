/** Phase 11: operations endpoints and hardening (metrics, headers, CORS, production bootstrap). */
import express from "express";
import request from "supertest";
import { Logger } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ConsoleSms } from "../src/notify/channels.js";
import { bootstrap } from "@smartexpiry/db/bootstrap";
import { Redis } from "ioredis";
import { metricsHandler } from "../src/common/metrics.js";
import { RedisThrottlerStorage, type RedisService } from "../src/common/infra.js";
import { LOGINS, startHarness, type Harness } from "./harness.js";
import { TEST_ENV } from "./env.js";
import { Test } from "@nestjs/testing";
import { AppModule } from "../src/app.module.js";
import { configureApp } from "../src/app.setup.js";
import { loadConfig } from "../src/config.js";

let h: Harness;
beforeAll(async () => { h = await startHarness(); });
afterAll(async () => { await h.close(); });

describe("metrics", () => {
  it("records request latency by route pattern, not the raw URL", async () => {
    const sa = await h.login(LOGINS.superAdmin);
    await sa.get("/admin/tenants?limit=5").expect(200);
    const res = await h.http().get("/metrics").expect(200);
    expect(res.headers["content-type"]).toMatch(/text\/plain/);
    expect(res.text).toMatch(/se_http_request_duration_seconds_bucket\{[^}]*route="\/api\/v1\/admin\/tenants"/);
    expect(res.text).not.toContain("limit=5");
    expect(res.text).toContain("se_process_cpu_user_seconds_total");
  });

  it("is off in production without a token, and needs the exact token when one is set", async () => {
    const app = (token: string | null, prod: boolean) => express().get("/metrics", metricsHandler(token, prod));
    await request(app(null, true)).get("/metrics").expect(404);
    const token = "m".repeat(32);
    await request(app(token, true)).get("/metrics").expect(401);
    await request(app(token, true)).get("/metrics").set("authorization", `Bearer ${"x".repeat(32)}`).expect(401);
    await request(app(token, true)).get("/metrics").set("authorization", `Bearer ${token}`).expect(200);
  });
});

describe("hardening", () => {
  it("sends security headers and no framework banner", async () => {
    const res = await h.http().get("/api/v1/health");
    expect(res.headers["x-powered-by"]).toBeUndefined();
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["strict-transport-security"]).toBeDefined();
    expect(res.headers["content-security-policy"]).toBeDefined();
    expect(res.headers["x-frame-options"]).toBe("SAMEORIGIN");
  });

  it("only allows the web origin to make credentialed cross-site calls", async () => {
    const evil = await h.http().options("/api/v1/auth/refresh").set("origin", "https://evil.example").set("access-control-request-method", "POST");
    expect(evil.headers["access-control-allow-origin"]).toBeUndefined();
    const ours = await h.http().options("/api/v1/auth/refresh").set("origin", "http://localhost:5173").set("access-control-request-method", "POST");
    expect(ours.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    expect(ours.headers["access-control-allow-credentials"]).toBe("true");
  });

  it("shares rate-limit counts between API replicas through Redis", async () => {
    const make = () => new RedisThrottlerStorage({ client: new Redis(TEST_ENV.REDIS_URL) } as RedisService);
    const [a, b] = [make(), make()];
    const key = `ops-test-${Date.now()}`;
    for (let i = 0; i < 3; i++) expect((await a.increment(key, 60_000, 5, 30_000, "default")).isBlocked).toBe(false);
    expect((await b.increment(key, 60_000, 5, 30_000, "default")).totalHits).toBe(4);
    await a.increment(key, 60_000, 5, 30_000, "default");
    const over = await b.increment(key, 60_000, 5, 30_000, "default");
    expect(over).toMatchObject({ totalHits: 6, isBlocked: true });
    expect(over.timeToBlockExpire).toBeGreaterThan(25);
    expect((await a.increment(key, 60_000, 5, 30_000, "default")).isBlocked).toBe(true);
    for (const s of [a, b]) await (s as unknown as { redis: RedisService }).redis.client.quit();
  });

  it("locks out guessing per account, so staff sharing a shop's IP don't lock each other out", async () => {
    const config = { ...loadConfig(), rateLimit: true };
    const mod = await Test.createTestingModule({ imports: [AppModule.forRoot(config)] }).compile();
    const app = mod.createNestApplication({ logger: ["error"] });
    configureApp(app, config);
    await app.init();
    try {
      const login = (who: string) => request(app.getHttpServer()).post("/api/v1/auth/login").send({ login: who, password: "Wrong-password-1" });
      const guessed = `guess-${Date.now()}@example.in`;
      // Guessing one account: locked after 5 wrong passwords, however the login is written.
      for (let i = 0; i < 5; i++) expect((await login(guessed)).status).toBe(401);
      const locked = await login(` ${guessed.toUpperCase()} `);
      expect(locked.status).toBe(429);
      expect(locked.body.detail).toMatch(/failed sign-in attempts/);
      // The rest of the shop, behind the same IP, keeps signing in (the old cap was 10 a minute per IP).
      for (let i = 0; i < 12; i++) expect((await login(`colleague-${i}-${Date.now()}@example.in`)).status).toBe(401);
    } finally {
      await app.close();
    }
  }, 120_000);

  it("rejects unknown fields and oversized bodies", async () => {
    const extra = await h.http().post("/api/v1/auth/login").send({ login: LOGINS.superAdmin, password: "x".repeat(12), isAdmin: true });
    expect(extra.status).toBe(400);
    const big = await h.http().post("/api/v1/auth/login").set("content-type", "application/json").send(JSON.stringify({ login: "a", password: "x".repeat(2_000_000) }));
    expect(big.status).toBe(413);
  });
});

describe("logs", () => {
  it("never write one-time codes in production, where logs are shipped and kept", async () => {
    const spy = vi.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const msg = { key: "otp_customer_login", text: "Your SmartExpiry code is 482913. Valid for 5 minutes.", vars: {} } as never;
    await new ConsoleSms(true).send("+919845012345", msg);
    await new ConsoleSms(false).send("+919845012345", msg);
    const [prod, dev] = spy.mock.calls.map((c) => String(c[0]));
    expect(prod).not.toContain("482913");
    expect(prod).toContain("••••••");
    expect(prod).not.toContain("9845012345");
    expect(dev).toContain("482913");
    expect(warn).toHaveBeenCalledOnce();
    spy.mockRestore(); warn.mockRestore();
  });
});

describe("production bootstrap", () => {
  it("leaves an environment that already has a Super Admin and GST rates alone", async () => {
    const r = await bootstrap(TEST_ENV.DATABASE_URL, {});
    expect(r).toEqual({ taxRates: 0, superAdmin: null });
  });
});
