import { Controller, Get, Module, type MiddlewareConsumer, type NestModule } from "@nestjs/common";
import { APP_FILTER, APP_GUARD } from "@nestjs/core";
import { ApiTags } from "@nestjs/swagger";
import { ThrottlerGuard, ThrottlerModule, ThrottlerStorage } from "@nestjs/throttler";
import type { NextFunction, Request, Response } from "express";
import { CONFIG, loadConfig, type AppConfig } from "./config.js";
import { requestContext } from "./common/context.js";
import { ProblemFilter } from "./common/problem.js";
import { AuditService, PasswordService, RedisService, RedisThrottlerStorage } from "./common/infra.js";
import { DbService } from "./db/db.service.js";
import { Public } from "./auth/decorators.js";
import { AuthGuard } from "./auth/auth.guard.js";
import { AuthController } from "./auth/auth.controller.js";
import { AuthService } from "./auth/auth.service.js";
import { OtpService } from "./auth/otp.service.js";
import { CHANNEL_PROVIDERS, ChannelInfo } from "./notify/channels.js";
import { ReminderPlanner } from "./notify/planner.js";
import { NotificationService } from "./notify/notifications.js";
import { OutboxRelay, StaffDigest, WorkerLoop } from "./notify/worker.js";
import { CustomerNotifyController, CustomerNotifyService, NotifyAdminController, NotifyAdminService } from "./notify/controllers.js";
import { RetailReports, RetailReportsController } from "./reports/retail.js";
import { AuditSearchService, PlatformReports, PlatformReportsController, TenantAuditController } from "./reports/platform.js";
import { TemplateService, TemplatesController } from "./reports/templates.js";
import { PrincipalService } from "./auth/principal.service.js";
import { TokensService } from "./auth/tokens.service.js";
import { RegistrationController, RegistrationService } from "./registration/registration.js";
import { PlatformController, PlatformService } from "./platform/platform.js";
import { TenantController, TenantService } from "./tenant/tenant.js";
import { CustomerController, CustomerService } from "./customer/customer.js";
import { HouseholdsController, HouseholdsService } from "./customer/households.js";
import { ItemsController, ItemsService } from "./customer/items.js";
import { ConsentsController, ConsentsService, TillConsentController, TillConsentService } from "./customer/consents.js";
import { ProductsController, ProductsService } from "./catalogue/products.js";
import { CatalogueController, CatalogueService } from "./catalogue/catalogue.js";
import { StockLedger } from "./catalogue/common.js";
import { PurchasingController, PurchasingService } from "./inventory/purchasing.js";
import { StockOpsController, StockOpsService } from "./inventory/stock-ops.js";
import { AlertsController, AlertsService } from "./inventory/alerts.js";
import { TerminalsController, TerminalsService } from "./pos/terminals.js";
import { SalesController, SalesService } from "./pos/sales.js";
import { PosOpsController, ReturnsService, ShiftsService, SyncIssuesService } from "./pos/returns.js";
import { IntegrationQueue } from "./integrations/queue.js";
import { IntegrationSecrets, WebhooksService } from "./integrations/webhooks.js";
import { ImportsService, InboundAuthService, IntegrationApiController, IntegrationMonitorController } from "./integrations/imports.js";
import { ConnectionsController, ConnectionsService } from "./integrations/connections.js";

@ApiTags("health")
@Controller("health")
class HealthController {
  constructor(private readonly db: DbService, private readonly redis: RedisService) {}

  @Public() @Get()
  async health() {
    const [db, redis] = await Promise.all([
      this.db.prisma.$queryRaw`SELECT 1`.then(() => "ok").catch(() => "down"),
      this.redis.client.ping().then(() => "ok").catch(() => "down"),
    ]);
    return { status: db === "ok" && redis === "ok" ? "ok" : "degraded", db, redis, version: "0.11.0", build: process.env.APP_VERSION ?? process.env.RENDER_GIT_COMMIT?.slice(0, 7) ?? "dev" };
  }
}

export function contextMiddleware(req: Request, _res: Response, next: NextFunction) {
  requestContext.run({ ip: req.ip ?? null, userAgent: req.headers["user-agent"] ?? null }, () => next());
}

@Module({})
export class AppModule implements NestModule {
  static forRoot(config: AppConfig = loadConfig()) {
    return {
      module: AppModule,
      imports: [ThrottlerModule.forRoot({ throttlers: [{ name: "default", ttl: 60_000, limit: config.rateLimitPerMin }], skipIf: () => !config.rateLimit })],
      controllers: [HealthController, AuthController, RegistrationController, PlatformController, TenantController, CustomerController, ProductsController, CatalogueController,
        PurchasingController, StockOpsController, AlertsController, TerminalsController, SalesController, PosOpsController,
        IntegrationApiController, IntegrationMonitorController, ConnectionsController,
        HouseholdsController, ItemsController, ConsentsController, TillConsentController,
        CustomerNotifyController, NotifyAdminController,
        RetailReportsController, PlatformReportsController, TenantAuditController, TemplatesController],
      providers: [
        { provide: CONFIG, useValue: config },
        DbService, RedisService, PasswordService, AuditService,
        TokensService, PrincipalService, ...CHANNEL_PROVIDERS, ChannelInfo, OtpService, AuthService,
        RegistrationService, PlatformService, TenantService,
        ProductsService, CatalogueService, StockLedger, PurchasingService, StockOpsService, AlertsService,
        TerminalsService, SalesService, ReturnsService, ShiftsService, SyncIssuesService,
        IntegrationQueue, IntegrationSecrets, WebhooksService, InboundAuthService, ImportsService, ConnectionsService,
        CustomerService, HouseholdsService, ItemsService, ConsentsService, TillConsentService,
        ReminderPlanner, NotificationService, OutboxRelay, StaffDigest, WorkerLoop, CustomerNotifyService, NotifyAdminService,
        RetailReports, PlatformReports, AuditSearchService, TemplateService,
        // Counts in Redis so every API replica shares them (overrides the in-memory default).
        RedisThrottlerStorage, { provide: ThrottlerStorage, useExisting: RedisThrottlerStorage },
        // Order matters: rate limit first, then authentication and authorisation.
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: ProblemFilter },
      ],
    };
  }

  configure(consumer: MiddlewareConsumer) {
    consumer.apply(contextMiddleware).forRoutes("*");
  }
}
