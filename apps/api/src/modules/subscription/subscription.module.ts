import { Logger, Module } from '@nestjs/common';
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
import { GrantNoticeService } from './grant-notice.service';
import { BillingReconcileService } from './billing-reconcile.service';
import { PlanService } from './plan.service';
import { UsageTrackingService } from './usage-tracking.service';
import { FeatureGrantService } from './feature-grant.service';
import { DodoService } from './dodo/dodo.service';
import { DodoOrderSettlement } from './dodo/dodo-order-settlement';
import { DodoWebhookController } from './dodo/dodo-webhook.controller';
import { DodoWebhookRetryService } from './dodo/dodo-webhook-retry.service';
import { BILLING_GATEWAY, RZP_BILLING_GATEWAY } from './billing-gateway';
import { FakeBillingGateway } from './fake-billing-gateway';
import { billingConfig, rzpBillingBootProblems } from 'src/lib/billing';
import {
  FakeRazorpayGateway,
  RazorpayBillingClient,
  RzpBillingAdminController,
  RzpBillingWebhookController,
  RzpBillingWebhookRetryService,
  RzpBillingWebhookService,
  RzpCheckoutService,
  RzpFakeAdvanceController,
} from './razorpay';

@Module({
  imports: [PrismaModule, ConfigModule, MailModule, PlatformInvoiceModule],
  controllers: [
    SubscriptionController,
    BusinessBillingController,
    DodoWebhookController,
    RzpBillingWebhookController,
    RzpBillingAdminController,
    RzpFakeAdvanceController,
  ],
  providers: [
    SubscriptionService,
    BusinessBillingService,
    BillingWebhookService,
    BillingNoticeService,
    GrantNoticeService,
    BillingReconcileService,
    PlanService,
    UsageTrackingService,
    FeatureGrantService,
    DodoService,
    DodoOrderSettlement,
    DodoWebhookRetryService,
    RzpBillingWebhookService,
    RzpBillingWebhookRetryService,
    RzpCheckoutService,
    {
      // The Razorpay-shaped gateway (BE-RZP-01/-17): the fake in e2e, the
      // real client when RZP_BILLING_* keys are set and allowed, else null
      // (Razorpay off; new checkouts stay on Dodo). Key/mode problems stop
      // the boot: a live key outside production never starts.
      provide: RZP_BILLING_GATEWAY,
      useFactory: () => {
        const cfg = billingConfig();
        if (cfg.fakeRefused) {
          throw new Error(
            'BILLING_GATEWAY=fake is refused when NODE_ENV=production (unless BILLING_ALLOW_FAKE=1 and no live billing key is configured).',
          );
        }
        if (cfg.gateway === 'fake') return new FakeRazorpayGateway();
        const problems = rzpBillingBootProblems();
        if (problems.length > 0) {
          throw new Error(
            `Razorpay billing misconfigured: ${problems.join('; ')}`,
          );
        }
        return cfg.rzp.keyId ? new RazorpayBillingClient() : null;
      },
    },
    {
      // Dodo, or the network-free fake for e2e (never in production).
      provide: BILLING_GATEWAY,
      useFactory: (dodo: DodoService) => {
        const cfg = billingConfig();
        // Fail closed: asking for the fake in production must stop the boot,
        // never fall back to the real Dodo while a test believes it's fake.
        if (cfg.fakeRefused) {
          throw new Error(
            'BILLING_GATEWAY=fake / BILLING_DODO_FAKE is refused when NODE_ENV=production (unless BILLING_ALLOW_FAKE=1 and no live billing key is configured). Start the API with NODE_ENV=development for e2e.',
          );
        }
        // Dodo rows only (`isDodoRow`): the Dodo-shaped fake in e2e, or with
        // BILLING_DODO_FAKE=1 next to real Razorpay, so nothing reaches Dodo
        // even for a legacy row or the reconcile read.
        if (cfg.dodoFake && process.env.NODE_ENV === 'production') {
          new Logger('Billing').warn(
            'BILLING_ALLOW_FAKE: the fake billing gateway is serving NODE_ENV=production. Preview/load-test boxes only.',
          );
        }
        return cfg.dodoFake ? new FakeBillingGateway() : dodo;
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
    FeatureGrantService,
    DodoService,
    BILLING_GATEWAY,
    RZP_BILLING_GATEWAY,
    RzpBillingWebhookService,
    RzpCheckoutService,
  ],
})
export class SubscriptionModule {}
