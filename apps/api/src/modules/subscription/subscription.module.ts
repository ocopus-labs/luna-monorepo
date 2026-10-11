import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../prisma/prisma.module';
import { MailModule } from '../mail/mail.module';
import { PlatformInvoiceModule } from '../platform-invoice';
import { SubscriptionController } from './subscription.controller';
import { BusinessBillingController } from './business-billing.controller';
import { SubscriptionService } from './subscription.service';
import { BusinessBillingService } from './business-billing.service';
import { BillingWebhookService } from './billing-webhook.service';
import { BillingNoticeService } from './billing-notice.service';
import { BillingReconcileService } from './billing-reconcile.service';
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
  imports: [PrismaModule, ConfigModule, MailModule, PlatformInvoiceModule],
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
    BillingReconcileService,
    PlanService,
    UsageTrackingService,
    DodoService,
    DodoOrderSettlement,
    DodoWebhookRetryService,
    {
      // Dodo, or the network-free fake for e2e (never in production).
      provide: BILLING_GATEWAY,
      useFactory: (dodo: DodoService) => {
        const cfg = billingConfig();
        // Fail closed: asking for the fake in production must stop the boot,
        // never fall back to the real Dodo while a test believes it's fake.
        if (cfg.fakeRefused) {
          throw new Error(
            'BILLING_GATEWAY=fake is refused when NODE_ENV=production. Start the API with NODE_ENV=development for e2e.',
          );
        }
        return cfg.gateway === 'fake' ? new FakeBillingGateway() : dodo;
      },
      inject: [DodoService],
    },
  ],
  exports: [
    SubscriptionService,
    BusinessBillingService,
    BillingWebhookService,
    BillingNoticeService,
    BillingReconcileService,
    PlanService,
    UsageTrackingService,
    DodoService,
    BILLING_GATEWAY,
  ],
})
export class SubscriptionModule {}
