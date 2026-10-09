import { Module } from '@nestjs/common';
import { PaymentController } from './payment.controller';
import { PaymentService } from './payment.service';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { BusinessModule } from 'src/modules/business/business.module';
import { TaxModule } from 'src/modules/tax';
import { CashDrawerModule } from 'src/modules/cash-drawer';
import {
  RazorpayService,
  RazorpaySettlementService,
  RazorpayController,
  RazorpayWebhookController,
} from './razorpay';
import {
  StripeController,
  StripeSettlementService,
  StripeWebhookController,
} from './stripe';
import { StripeGateway } from './gateways/stripe.gateway';
import { PaymentCredentialsModule } from 'src/modules/payment-credentials';
import { InventoryModule } from 'src/modules/inventory/inventory.module';
import { LoyaltyModule } from 'src/modules/loyalty/loyalty.module';
import { GatewayAttemptService } from './gateway-attempt.service';
import { GatewayAttemptController } from './gateway-attempt.controller';

@Module({
  imports: [
    PrismaModule,
    BusinessModule,
    TaxModule,
    CashDrawerModule,
    PaymentCredentialsModule,
    InventoryModule,
    LoyaltyModule,
  ],
  controllers: [
    PaymentController,
    RazorpayController,
    RazorpayWebhookController,
    StripeController,
    StripeWebhookController,
    GatewayAttemptController,
  ],
  providers: [
    PaymentService,
    RazorpayService,
    RazorpaySettlementService,
    StripeGateway,
    StripeSettlementService,
    GatewayAttemptService,
  ],
  exports: [
    PaymentService,
    GatewayAttemptService,
    RazorpayService,
    RazorpaySettlementService,
    StripeGateway,
    StripeSettlementService,
  ],
})
export class PaymentModule {}
