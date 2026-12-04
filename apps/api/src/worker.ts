import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";
import { appLogger, loadConfig } from "./config.js";

/**
 * The worker image (design §7): the same codebase without HTTP. Runs imports and webhooks (BullMQ),
 * the reminder planner and sender, push and email delivery, the outbox relay, stock alert scans and
 * the staff digest. Start it with `node dist/worker.js` and set WORKERS=off on the API service.
 */
async function bootstrap() {
  const base = loadConfig();
  const config = { ...base, workers: true, integrations: { ...base.integrations, workers: true } };
  const app = await NestFactory.createApplicationContext(AppModule.forRoot(config), { bufferLogs: false, ...appLogger(config) });
  app.enableShutdownHooks();
  Logger.log(`Worker running (push: ${config.notify.push.provider}, mail: ${config.notify.mail.provider}, sms: ${config.sms.provider})`, "Worker");
}

bootstrap().catch((e) => {
  console.error(e);
  process.exit(1);
});
