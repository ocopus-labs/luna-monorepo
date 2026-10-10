import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../prisma/prisma.module';
import { MailModule } from '../mail/mail.module';
import { SubscriptionController } from './subscription.controller';
import { BusinessBillingController } from './business-billing.controller';
import { SubscriptionService } from './subscription.service';
import { BusinessBillingService } from './business-billing.service';
import { BillingWebhookService } from './billing-webhook.service';
import { BillingNoticeService } from './billing-notice.service';
import { PlanService } from './plan.service';
import { UsageTrackingService } from './usage-tracking.service';
import { DodoService } from './dodo/dodo.service';
import { DodoOrderSettlement } from './dodo/dodo-order-settlement';
import { DodoWebhookController } from './dodo/dodo-webhook.controller';
import { DodoWebhookRetryService } from './dodo/dodo-webhook-retry.service';
import { BILLING_GATEWAY } from './billing-gateway';
import { FakeBillingGateway } from './fake-billing-gateway';
import { billingConfig } from 'src/lib/billing';

@Module({
  imports: [PrismaModule, ConfigModule, MailModule],
  controllers: [
    SubscriptionController,
    BusinessBillingController,
    DodoWebhookController,
  ],
  providers: [
    SubscriptionService,
    BusinessBillingService,
    BillingWebhookService,
    BillingNoticeService,
    PlanService,
    UsageTrackingService,
    DodoService,
    DodoOrderSettlement,
    DodoWebhookRetryService,
    {
      // Dodo, or the network-free fake for e2e (never in production).
      provide: BILLING_GATEWAY,
      useFactory: (dodo: DodoService) =>
        billingConfig().gateway === 'fake' ? new FakeBillingGateway() : dodo,
      inject: [DodoService],
    },
  ],
  exports: [
    SubscriptionService,
    BusinessBillingService,
    BillingWebhookService,
    BillingNoticeService,
    PlanService,
    UsageTrackingService,
    DodoService,
    BILLING_GATEWAY,
  ],
})
export class SubscriptionModule {}
