import {
  Module,
  type Type,
  NestModule,
  MiddlewareConsumer,
  OnApplicationShutdown,
} from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { TenantContextMiddleware } from 'src/lib/tenant';
import { MaintenanceGuard } from 'src/lib/common/guards/maintenance.guard';
import { HttpAuthGuard } from 'src/lib/common/guards/http-auth.guard';
import { GuestStoreGuard } from 'src/lib/common/guards/guest-store.guard';
import { IP_THROTTLE_TIERS } from 'src/lib/common/decorators/skip-ip-throttle.decorator';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { CacheModule } from '@nestjs/cache-manager';
import { ThrottlerModule } from '@nestjs/throttler';
import { ScheduleModule } from '@nestjs/schedule';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { BullModule } from '@nestjs/bullmq';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import {
  RolesGuard,
  ImpersonationGuard,
  BusinessAccessGuard,
  FeatureAccessGuard,
  CodedThrottlerGuard,
  HttpCacheInterceptor,
  RedisThrottlerStorage,
} from './lib/common';
import { closeCronLock } from './lib/locks';
import { closeQrCounterStore } from './lib/qr-abuse/qr-counter-store';
import { createCacheOptions } from './lib/cache';
import { PrismaModule } from './modules/prisma';
import { MailModule } from './modules/mail';
import { AuthModule } from './modules/auth';
import { BusinessModule } from './modules/business';
import { MenuModule } from './modules/menu';
import { CatalogModule } from './modules/catalog';
import { OrderModule } from './modules/order';
import { PaymentModule } from './modules/payment';
import { TableModule } from './modules/table';
import { FloorPlanModule } from './modules/floor-plan';
import { InventoryModule } from './modules/inventory';
import { ExpenseModule } from './modules/expense';
import { AnalyticsModule } from './modules/analytics';
import { TeamModule } from './modules/team';
import { SubscriptionModule } from './modules/subscription';
import { AdminModule } from './modules/admin';
import { MaintenanceModule } from './modules/maintenance';
import { DesktopModule } from './modules/desktop';
import { AnnouncementModule } from './modules/announcement';
import { CustomerModule } from './modules/customer';
import { LoyaltyModule } from './modules/loyalty';
import { SearchModule } from './modules/search';
import { McpModule } from './modules/mcp';
import { AiModule } from './modules/ai';
import { AgentModule } from './modules/agent';
import { TaxModule } from './modules/tax';
import { QrModule } from './modules/qr';
import { OnboardingModule } from './modules/onboarding';
import { CustomerOrderModule } from './modules/customer-order';
import { ServiceRequestModule } from './modules/service-request';
import { DeviceModule } from './modules/device';
import { OfflineModule } from './modules/offline';
import { SyncModule } from './modules/sync';
import { FranchiseModule } from './modules/franchise';
import { ReservationModule } from './modules/reservation';
import { QueuesModule } from './lib/queues';
import { CashDrawerModule } from './modules/cash-drawer';
import { KitchenStationModule } from './modules/kitchen-station';
import { ManagerApprovalModule } from './modules/manager-approval';
import { HealthModule } from './modules/health';
import { NotificationModule } from './modules/notification';
import { PushModule } from './modules/push';
import { CouponModule } from './modules/coupon';
import { ReviewModule } from './modules/review';
import { GuestNotifyModule } from './modules/guest-notify';
import { OnlineBookingModule } from './modules/online-booking';
import { ReceiptDeliveryModule } from './modules/receipt';
import { StaffScheduleModule } from './modules/schedule';
import { AppointmentModule } from './modules/appointment';
import { CommissionModule } from './modules/commission';
import { PromotionModule } from './modules/promotion';
import { ResourceModule } from './modules/resource';
import { DeliveryModule } from './modules/delivery';
import { WaitlistModule } from './modules/waitlist';
import { PurchaseOrderModule } from './modules/purchase-order';
import { ReplenishmentModule } from './modules/replenishment';
import { AggregatorModule } from './modules/aggregator';
import { StorefrontModule } from './modules/storefront';
import { DailySummaryModule } from './modules/daily-summary';
import { AccountingModule } from './modules/accounting';
import { LedgerModule } from './modules/ledger';
import { ReceivablesModule } from './modules/receivables';
import { BulkImportModule } from './modules/bulk-import';
import { StoredValueModule } from './modules/stored-value';
import { AlterationModule } from './modules/alteration';
import { EstimateModule } from './modules/estimate';
import { PaymentCredentialsModule } from './modules/payment-credentials';
import { CustomerAuthModule } from './modules/customer-auth';
import { AccountModule } from './modules/account';
import { MediaModule } from './modules/media';
import { ProductSuggestionModule } from './modules/product-suggestion';
import { CapabilitiesModule } from './modules/capabilities';
import { SyncStateModule } from './modules/sync-state';
import { TelemetryModule } from './modules/telemetry';
import { AuditIntegrityModule } from './modules/audit-integrity';
import { SecurityIncidentModule } from './modules/security-incident';
import { PrivacyRequestModule } from './modules/privacy-request';
import { RetentionModule } from './modules/retention';
import { ProductAnalyticsModule } from './modules/product-analytics';
import { importsForPacks, type PackName } from './app-packs';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env.local', '.env'],
      cache: true,
    }),
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const redisUrl = config.get<string>('REDIS_URL');
        return {
          // One list, shared with `@SkipIpThrottle()` (a renamed tier
          // can't silently stop being skipped).
          throttlers: IP_THROTTLE_TIERS.map((tier) => ({ ...tier })),
          // Shared counters across instances when Redis is available (INF-04);
          // otherwise the default per-process in-memory storage.
          ...(redisUrl ? { storage: new RedisThrottlerStorage(redisUrl) } : {}),
        };
      },
    }),
    CacheModule.registerAsync({
      isGlobal: true,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => createCacheOptions(config),
    }),
    EventEmitterModule.forRoot({ wildcard: true }),
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const redisUrl = config.get<string>('REDIS_URL');
        // BULLMQ_PREFIX (optional, default BullMQ's `bull`): lets a second
        // local API share one Redis without its workers taking the first
        // one's jobs (agents' test APIs on pos_test).
        const prefix = config.get<string>('BULLMQ_PREFIX')?.trim() || undefined;
        if (redisUrl) {
          const url = new URL(redisUrl);
          return {
            ...(prefix && { prefix }),
            connection: {
              host: url.hostname,
              port: parseInt(url.port || '6379'),
              password: url.password || undefined,
            },
          };
        }
        return {
          ...(prefix && { prefix }),
          connection: { host: 'localhost', port: 6379 },
        };
      },
    }),
    ScheduleModule.forRoot(),
    PrismaModule,
    MailModule,
    AuthModule,
    BusinessModule,
    CapabilitiesModule,
    SyncStateModule,
    TelemetryModule,
    AuditIntegrityModule,
    SecurityIncidentModule,
    PrivacyRequestModule,
    RetentionModule,
    ProductAnalyticsModule,
    MenuModule,
    CatalogModule,
    OrderModule,
    PaymentModule,
    TableModule,
    FloorPlanModule,
    InventoryModule,
    ExpenseModule,
    AnalyticsModule,
    CustomerModule,
    LoyaltyModule,
    TeamModule,
    SubscriptionModule,
    AdminModule,
    MaintenanceModule,
    DesktopModule,
    AnnouncementModule,
    SearchModule,
    McpModule,
    AiModule,
    AgentModule,
    TaxModule,
    QrModule,
    OnboardingModule,
    CustomerOrderModule,
    ServiceRequestModule,
    DeviceModule,
    OfflineModule,
    SyncModule,
    FranchiseModule,
    ReservationModule,
    QueuesModule,
    CashDrawerModule,
    KitchenStationModule,
    ManagerApprovalModule,
    HealthModule,
    NotificationModule,
    PushModule,
    CouponModule,
    ReviewModule,
    GuestNotifyModule,
    OnlineBookingModule,
    ReceiptDeliveryModule,
    StaffScheduleModule,
    AppointmentModule,
    CommissionModule,
    PromotionModule,
    ResourceModule,
    DeliveryModule,
    WaitlistModule,
    PurchaseOrderModule,
    ReplenishmentModule,
    AggregatorModule,
    StorefrontModule,
    DailySummaryModule,
    AccountingModule,
    LedgerModule,
    ReceivablesModule,
    BulkImportModule,
    StoredValueModule,
    AlterationModule,
    EstimateModule,
    PaymentCredentialsModule,
    CustomerAuthModule,
    AccountModule,
    MediaModule,
    ProductSuggestionModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_GUARD,
      useClass: MaintenanceGuard,
    },
    {
      // ThrottlerGuard, but its 429 carries `code: 'RATE_LIMITED'` and a
      // `Retry-After` header. The stock exception's body is a bare string, so
      // AllExceptionsFilter had no code to pass through and every throttled
      // client saw a generic failure telling it to retry immediately.
      provide: APP_GUARD,
      useClass: CodedThrottlerGuard,
    },
    {
      /**
       * Better Auth's guard, registered here rather than left to
       * `AuthModule.forRootAsync` (which is why that call passes
       * `disableGlobalAuthGuard`).
       *
       * Global guards run in the order Nest registers them, and Nest registers
       * a module's *own* providers before those of the modules it imports. So
       * an `APP_GUARD` contributed by the imported `AuthModule` ran **after**
       * every guard listed here — including `BusinessAccessGuard`, which reads
       * the `request.user` that this guard is what sets.
       *
       * The effect was silent and total: `BusinessAccessGuard` saw no user on
       * every request, took its "let the auth guard handle it" early return,
       * and so never resolved a membership, never attached
       * `request.businessUser`, and never ran the `@BusinessRoles` /
       * `@RequirePermission` / `@RequireBusinessFeature` checks that hang off
       * it. The only visible symptom was a 500 from the one place that reads
       * the membership back (`@CurrentBusinessUser` on the agent controller);
       * the tenant check itself failed open.
       *
       * Order is load-bearing, so keep this above the three guards below.
       * Maintenance and throttling stay ahead of it on purpose: a request that
       * is refused for being over quota should not first cost a session lookup.
       *
       * `HttpAuthGuard` is `AuthGuard` minus WebSocket messages: the gateways
       * authenticate their own sockets (see the guard for why).
       */
      provide: APP_GUARD,
      useClass: HttpAuthGuard,
    },
    {
      // Support sessions (platform-admin brief §9): read-only by default,
      // money/credential routes always refused. Needs the session AuthGuard
      // just resolved.
      provide: APP_GUARD,
      useClass: ImpersonationGuard,
    },
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
    {
      provide: APP_GUARD,
      useClass: BusinessAccessGuard,
    },
    {
      provide: APP_GUARD,
      useClass: FeatureAccessGuard,
    },
    {
      // RX-08: a warehouse has no guest pages (404 on its guest slug routes).
      provide: APP_GUARD,
      useClass: GuestStoreGuard,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: HttpCacheInterceptor,
    },
  ],
})
export class AppModule implements NestModule, OnApplicationShutdown {
  /**
   * BND-3: this module with only core (platform + commerce) and the given
   * vertical packs (`app-packs.ts`). `AppModule` itself stays the production
   * boot with every pack; `forPacks(ALL_PACKS)` imports exactly the same list
   * in the same order (app-packs.spec.ts). Used by the pack boot test
   * (test/pack-boot.e2e-spec.ts) to prove each pack boots on its own.
   *
   * A subclass with its own `@Module` metadata, because a dynamic module's
   * `imports` are added to the decorator's, never replace them. It inherits
   * the middleware and shutdown hooks; controllers and providers are copied.
   */
  static forPacks(packs: readonly PackName[]): Type<AppModule> {
    const meta = (key: string): unknown[] =>
      (Reflect.getMetadata(key, AppModule) as unknown[] | undefined) ?? [];
    class PackedAppModule extends AppModule {}
    Module({
      imports: importsForPacks(meta('imports'), packs) as never[],
      controllers: meta('controllers') as never[],
      providers: meta('providers') as never[],
      exports: meta('exports') as never[],
    })(PackedAppModule);
    Object.defineProperty(PackedAppModule, 'name', {
      value: `AppModule[${packs.join(',') || 'core'}]`,
    });
    return PackedAppModule;
  }

  async onApplicationShutdown(): Promise<void> {
    // The cron lock's Redis connection lives outside DI (src/lib), so close it
    // here once Nest has stopped the scheduler and workers.
    await closeCronLock();
    await closeQrCounterStore();
  }

  configure(consumer: MiddlewareConsumer) {
    // Opens the AsyncLocalStorage tenant scope at the very start of every
    // request so it wraps guards, handlers, and all Prisma calls. It only
    // seeds a businessId for `business/:businessId` routes; everything else
    // runs unscoped (the tenant extension is a no-op without an active tenant).
    //
    // `/{*path}` is path-to-regexp v8's named, optional catch-all. Nest treats
    // it as a wildcard exactly like the legacy `'*'` (prefixed to
    // `/api/v1/{*path}`, plus every global-prefix exclusion), without the
    // boot-time LegacyRouteConverter warning for `/api/v1/*`.
    consumer.apply(TenantContextMiddleware).forRoutes('/{*path}');
  }
}
