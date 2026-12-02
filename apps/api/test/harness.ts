import "reflect-metadata";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { Redis } from "ioredis";
import { seed } from "@smartexpiry/db/seed";
import { TEST_ENV } from "./env.js";
import { AppModule } from "../src/app.module.js";
import { configureApp } from "../src/app.setup.js";
import { loadConfig } from "../src/config.js";

export const PASSWORD = "SmartExpiry@2026";
export const LOGINS = {
  superAdmin: "ananya@smartexpiry.in",
  freshAdmin: "vikram@freshmartstores.in",
  krmManager: "lakshmi@freshmartstores.in",
  krmCashier: "ravi.k@freshmartstores.in",
  indManager: "deepa@freshmartstores.in",
  annaAdmin: "karthik@annapoorna.in",
  kochiAdmin: "thomas@kochifreshmart.in",
} as const;

export interface Harness {
  app: INestApplication;
  http: () => ReturnType<typeof request>;
  login(login: string, password?: string): Promise<Session>;
  close(): Promise<void>;
}

export interface Session {
  token: string;
  cookie: string;
  me: any;
  get(path: string): request.Test;
  post(path: string, body?: object): request.Test;
  patch(path: string, body?: object): request.Test;
  del(path: string): request.Test;
}

/** Fresh seed + empty Redis + a running app, per test file. */
export async function startHarness(): Promise<Harness> {
  await seed(TEST_ENV.DATABASE_URL, { quiet: true });
  const redis = new Redis(TEST_ENV.REDIS_URL);
  await redis.flushdb();
  await redis.quit();

  const config = loadConfig();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(config)] }).compile();
  const app = moduleRef.createNestApplication({ logger: ["error"] });
  configureApp(app, config);
  await app.init();
  const server = app.getHttpServer();

  const session = (token: string, cookie: string, me: unknown): Session => {
    const auth = (t: request.Test) => t.set("authorization", `Bearer ${token}`);
    return {
      token, cookie, me,
      get: (p) => auth(request(server).get(`/api/v1${p}`)),
      post: (p, b) => auth(request(server).post(`/api/v1${p}`)).send(b ?? {}),
      patch: (p, b) => auth(request(server).patch(`/api/v1${p}`)).send(b ?? {}),
      del: (p) => auth(request(server).delete(`/api/v1${p}`)),
    };
  };

  return {
    app,
    http: () => request(server),
    async login(login, password = PASSWORD) {
      const res = await request(server).post("/api/v1/auth/login").send({ login, password });
      if (res.status !== 200) throw new Error(`login ${login} -> ${res.status} ${JSON.stringify(res.body)}`);
      return session(res.body.accessToken, refreshCookie(res), res.body.me);
    },
    async close() {
      await app.close();
    },
  };
}

export function refreshCookie(res: request.Response): string {
  const raw = res.headers["set-cookie"] as unknown as string[] | undefined;
  const c = raw?.find((x) => x.startsWith("se_rt="));
  return c ? c.split(";")[0]! : "";
}
