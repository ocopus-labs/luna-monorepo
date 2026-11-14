import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma';
import { PaymentModule } from 'src/modules/payment';
import { ReturnsController } from './returns.controller';
import { ReturnsService } from './returns.service';
import { ReturnsLookupService } from './returns-lookup.service';
import { ORDER_INVOICE_LOOKUP } from 'src/lib/orders/returns';

/**
 * ORD-4 line returns. The money goes through the payment module's
 * `RETURN_REFUNDS` port (src/lib/orders/returns.ts); this module only imports
 * the payment module to receive that provider.
 */
@Module({
  imports: [PrismaModule, PaymentModule],
  controllers: [ReturnsController],
  providers: [
    ReturnsService,
    ReturnsLookupService,
    // The order controller's by-invoice lookup.
    { provide: ORDER_INVOICE_LOOKUP, useExisting: ReturnsService },
  ],
  exports: [ReturnsService, ORDER_INVOICE_LOOKUP],
})
export class ReturnsModule {}
