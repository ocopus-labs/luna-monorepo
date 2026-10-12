import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { PdfService } from 'src/lib/common/services/pdf.service';
import { AdminTwoFactorGuard } from 'src/modules/admin/admin-two-factor.guard';
import { PlatformInvoiceService } from './platform-invoice.service';
import { PlatformInvoiceController } from './platform-invoice.controller';
import { PlatformInvoiceAdminController } from './platform-invoice-admin.controller';

/**
 * Ocopus Labs' own GST invoices to the businesses it bills (Razorpay brief §8).
 * SubscriptionModule imports this to issue inside its payment transactions;
 * this module imports nothing from billing, so there is no cycle. No
 * `EINVOICE_PROVIDER` is bound (D13): see einvoice-provider.ts.
 */
@Module({
  imports: [PrismaModule],
  controllers: [PlatformInvoiceController, PlatformInvoiceAdminController],
  providers: [PlatformInvoiceService, PdfService, AdminTwoFactorGuard],
  exports: [PlatformInvoiceService],
})
export class PlatformInvoiceModule {}
