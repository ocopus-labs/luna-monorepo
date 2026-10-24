import { Module } from '@nestjs/common';
import { PaymentController } from './payment.controller';
import { PaymentService } from './payment.service';
import { PrismaModule } from 'src/modules/prisma';
import { BusinessModule } from 'src/modules/business';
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
import { InventoryModule } from 'src/modules/inventory';
import { LoyaltyModule, LoyaltyService } from 'src/modules/loyalty';
import { PAYMENT_LOYALTY } from 'src/lib/loyalty/payment-loyalty';
import { GatewayAttemptService } from './gateway-attempt.service';
import { GatewayAttemptController } from './gateway-attempt.controller';
import { INSTANT_SALE_PAYMENTS } from 'src/lib/orders/instant-sale';
import { RETURN_REFUNDS } from 'src/lib/orders/returns';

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
    // ORD-3: the order core's instant sale port.
    { provide: INSTANT_SALE_PAYMENTS, useExisting: PaymentService },
    // ORD-4: the returns module's refund port.
    { provide: RETURN_REFUNDS, useExisting: PaymentService },
    // The loyalty work of the money path, without importing the module there.
    { provide: PAYMENT_LOYALTY, useExisting: LoyaltyService },
  ],
  exports: [
    INSTANT_SALE_PAYMENTS,
    RETURN_REFUNDS,
    PaymentService,
    GatewayAttemptService,
    RazorpayService,
    RazorpaySettlementService,
    StripeGateway,
    StripeSettlementService,
  ],
})
export class PaymentModule {}
