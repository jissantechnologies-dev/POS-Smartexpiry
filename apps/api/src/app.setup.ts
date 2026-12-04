import { ValidationPipe, type INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import cookieParser from "cookie-parser";
import { json, type Express } from "express";
import helmet from "helmet";
import type { AppConfig } from "./config.js";
import { validationException } from "./common/problem.js";
import { metricsHandler, metricsMiddleware } from "./common/metrics.js";

/** Shared by main and the e2e tests so both run the same pipeline. */
export function configureApp(app: INestApplication, config: AppConfig) {
  const express = app as NestExpressApplication;
  express.set("trust proxy", config.trustProxyHops); // behind Caddy / Cloudflare / Render (+ Vercel rewrite in the demo)
  app.use(metricsMiddleware);
  // Outside /api/v1: Caddy only forwards /api/*, so this is reachable from the private network only.
  (express.getHttpAdapter().getInstance() as Express).get("/metrics", metricsHandler(config.metricsToken, config.isProduction));
  app.use(helmet());
  app.use(cookieParser());
  // Integration requests are signed over the exact bytes sent, so keep them (before Nest's own JSON parser).
  // Wrapped in a named function: Nest skips its own JSON parser if it sees one called "jsonParser".
  const rawJson = json({ limit: "1mb", verify: (req, _res, buf) => { (req as { rawBody?: Buffer }).rawBody = Buffer.from(buf); } });
  app.use("/api/v1/integrations", function integrationRawBody(req: never, res: never, next: never) { rawJson(req, res, next); });
  app.enableCors({ origin: config.webOrigin, credentials: true });
  app.setGlobalPrefix("api/v1");
  app.useGlobalPipes(new ValidationPipe({
    whitelist: true, forbidNonWhitelisted: true, transform: true,
    exceptionFactory: validationException,
  }));
}
