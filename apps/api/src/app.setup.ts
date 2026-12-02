import { ValidationPipe, type INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import type { AppConfig } from "./config.js";
import { validationException } from "./common/problem.js";

/** Shared by main and the e2e tests so both run the same pipeline. */
export function configureApp(app: INestApplication, config: AppConfig) {
  const express = app as NestExpressApplication;
  express.set("trust proxy", config.trustProxyHops); // behind Caddy / Cloudflare / Render (+ Vercel rewrite in the demo)
  app.use(helmet());
  app.use(cookieParser());
  app.enableCors({ origin: config.webOrigin, credentials: true });
  app.setGlobalPrefix("api/v1");
  app.useGlobalPipes(new ValidationPipe({
    whitelist: true, forbidNonWhitelisted: true, transform: true,
    exceptionFactory: validationException,
  }));
}
