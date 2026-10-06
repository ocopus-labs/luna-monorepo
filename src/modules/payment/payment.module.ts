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

@Module({
  imports: [
    PrismaModule,
    BusinessModule,
    TaxModule,
    CashDrawerModule,
    PaymentCredentialsModule,
  ],
  controllers: [
    PaymentController,
    RazorpayController,
    RazorpayWebhookController,
    StripeController,
    StripeWebhookController,
  ],
  providers: [
    PaymentService,
    RazorpayService,
    RazorpaySettlementService,
    StripeGateway,
    StripeSettlementService,
  ],
  exports: [
    PaymentService,
    RazorpayService,
    RazorpaySettlementService,
    StripeGateway,
    StripeSettlementService,
  ],
})
export class PaymentModule {}
