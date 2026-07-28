import { Module, NestModule, MiddlewareConsumer } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { TenantContextMiddleware } from 'src/lib/tenant';
import { MaintenanceGuard } from 'src/lib/common/guards/maintenance.guard';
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
  BusinessAccessGuard,
  FeatureAccessGuard,
  CodedThrottlerGuard,
  HttpCacheInterceptor,
} from './lib/common';
import { PrismaModule } from './modules/prisma/prisma.module';
import { MailModule } from './modules/mail/mail.module';
import { AuthModule } from './modules/auth/auth.module';
import { BusinessModule } from './modules/business/business.module';
import { MenuModule } from './modules/menu/menu.module';
import { OrderModule } from './modules/order/order.module';
import { PaymentModule } from './modules/payment/payment.module';
import { TableModule } from './modules/table/table.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { ExpenseModule } from './modules/expense/expense.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { TeamModule } from './modules/team/team.module';
import { SubscriptionModule } from './modules/subscription/subscription.module';
import { AdminModule } from './modules/admin/admin.module';
import { AnnouncementModule } from './modules/announcement/announcement.module';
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
import { FranchiseModule } from './modules/franchise';
import { ReservationModule } from './modules/reservation';
import { QueuesModule } from './lib/queues';
import { CashDrawerModule } from './modules/cash-drawer';
import { KitchenStationModule } from './modules/kitchen-station';
import { HealthModule } from './modules/health';
import { NotificationModule } from './modules/notification';
import { CouponModule } from './modules/coupon';
import { ReviewModule } from './modules/review';
import { ReceiptDeliveryModule } from './modules/receipt';
import { StaffScheduleModule } from './modules/schedule';
import { DeliveryModule } from './modules/delivery';
import { WaitlistModule } from './modules/waitlist';
import { PurchaseOrderModule } from './modules/purchase-order';
import { AccountingModule } from './modules/accounting';
import { PaymentCredentialsModule } from './modules/payment-credentials';
import { CustomerAuthModule } from './modules/customer-auth';
import { AccountModule } from './modules/account';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env.local', '.env'],
      cache: true,
    }),
    ThrottlerModule.forRoot([
      {
        name: 'short',
        ttl: 1000,
        limit: 15,
      },
      {
        name: 'medium',
        ttl: 10000,
        limit: 100,
      },
      {
        name: 'long',
        ttl: 60000,
        limit: 300,
      },
    ]),
    CacheModule.registerAsync({
      isGlobal: true,
      inject: [ConfigService],
      useFactory: async (config: ConfigService) => {
        const redisUrl = config.get<string>('REDIS_URL');
        if (redisUrl) {
          const { redisStore } = await import('cache-manager-ioredis-yet');
          return {
            store: await redisStore({
              host: new URL(redisUrl).hostname,
              port: parseInt(new URL(redisUrl).port || '6379'),
              password: new URL(redisUrl).password || undefined,
            }),
            ttl: 60_000,
          };
        }
        // Fallback to in-memory if no Redis configured
        return { ttl: 60_000, max: 5000 };
      },
    }),
    EventEmitterModule.forRoot({ wildcard: true }),
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const redisUrl = config.get<string>('REDIS_URL');
        if (redisUrl) {
          const url = new URL(redisUrl);
          return {
            connection: {
              host: url.hostname,
              port: parseInt(url.port || '6379'),
              password: url.password || undefined,
            },
          };
        }
        return { connection: { host: 'localhost', port: 6379 } };
      },
    }),
    ScheduleModule.forRoot(),
    PrismaModule,
    MailModule,
    AuthModule,
    BusinessModule,
    MenuModule,
    OrderModule,
    PaymentModule,
    TableModule,
    InventoryModule,
    ExpenseModule,
    AnalyticsModule,
    CustomerModule,
    LoyaltyModule,
    TeamModule,
    SubscriptionModule,
    AdminModule,
    AnnouncementModule,
    SearchModule,
    McpModule,
    AiModule,
    AgentModule,
    TaxModule,
    QrModule,
    OnboardingModule,
    CustomerOrderModule,
    FranchiseModule,
    ReservationModule,
    QueuesModule,
    CashDrawerModule,
    KitchenStationModule,
    HealthModule,
    NotificationModule,
    CouponModule,
    ReviewModule,
    ReceiptDeliveryModule,
    StaffScheduleModule,
    DeliveryModule,
    WaitlistModule,
    PurchaseOrderModule,
    AccountingModule,
    PaymentCredentialsModule,
    CustomerAuthModule,
    AccountModule,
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
      provide: APP_INTERCEPTOR,
      useClass: HttpCacheInterceptor,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    // Opens the AsyncLocalStorage tenant scope at the very start of every
    // request so it wraps guards, handlers, and all Prisma calls. It only
    // seeds a restaurantId for `business/:businessId` routes; everything else
    // runs unscoped (the tenant extension is a no-op without an active tenant).
    consumer.apply(TenantContextMiddleware).forRoutes('*');
  }
}
