import { Module } from '@nestjs/common';
import { PaymentController } from './payment.controller';
import { PaymentService } from './payment.service';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { BusinessModule } from 'src/modules/business/business.module';
import { TaxModule } from 'src/modules/tax';
import {
  RazorpayService,
  RazorpayController,
  RazorpayWebhookController,
} from './razorpay';

@Module({
  imports: [PrismaModule, BusinessModule, TaxModule],
  controllers: [
    PaymentController,
    RazorpayController,
    RazorpayWebhookController,
  ],
  providers: [PaymentService, RazorpayService],
  exports: [PaymentService, RazorpayService],
})
export class PaymentModule {}
