import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module.js";
import { appLogger, loadConfig } from "./config.js";
import { configureApp } from "./app.setup.js";

async function bootstrap() {
  const config = loadConfig();
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(config), { bufferLogs: false, ...appLogger(config) });
  configureApp(app, config);

  const doc = new DocumentBuilder()
    .setTitle("SmartExpiry API")
    .setDescription("Portal, POS and customer API. Errors use RFC 9457 problem details with a stable `code`.")
    .setVersion("0.11.0")
    .addBearerAuth()
    .addCookieAuth("se_rt")
    .addApiKey({ type: "apiKey", in: "header", name: "X-SE-Key", description: "Integration API key; also send X-SE-Timestamp and X-SE-Signature. See docs/integration-guide.md." }, "integration-key")
    .build();
  if (config.apiDocs) SwaggerModule.setup("docs", app, SwaggerModule.createDocument(app, doc));

  app.enableShutdownHooks();
  await app.listen(config.port, "0.0.0.0");
  Logger.log(`API on http://localhost:${config.port}/api/v1${config.apiDocs ? " · docs at /docs" : ""}`, "Bootstrap");
}

bootstrap().catch((e) => {
  console.error(e);
  process.exit(1);
});
