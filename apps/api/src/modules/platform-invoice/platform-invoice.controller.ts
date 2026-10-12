import { Controller, Get, Param, Res } from '@nestjs/common';
import { ApiOkResponse, ApiProduces } from '@nestjs/swagger';
import type { Response } from 'express';
import { AllowInactiveBusiness, BusinessRoles } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { PlatformInvoiceService } from './platform-invoice.service';

/**
 * Owners and the accountant read this business's invoices from Ocopus Labs
 * (Razorpay brief §8.7, BE-INV-09). The list is
 * `GET /business/:businessId/billing/invoices` (BusinessBillingController);
 * this is the PDF. The global guards prove membership of `:businessId` and
 * the query is scoped to it, so another business's invoice id is a 404.
 */
export const PLATFORM_INVOICE_READERS = [
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.ACCOUNTANT,
] as const;

@Controller('business/:businessId/billing/invoices')
export class PlatformInvoiceController {
  constructor(private readonly invoices: PlatformInvoiceService) {}

  @Get(':invoiceId/pdf')
  @AllowInactiveBusiness()
  @BusinessRoles(...PLATFORM_INVOICE_READERS)
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    description: 'The tax invoice or credit note as a PDF.',
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
  })
  async pdf(
    @Param('businessId') businessId: string,
    @Param('invoiceId') invoiceId: string,
    @Res() res: Response,
  ) {
    const { buffer, filename } = await this.invoices.pdfForBusiness(
      businessId,
      invoiceId,
    );
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': buffer.length.toString(),
      'Cache-Control': 'private, no-store',
    });
    return res.send(buffer);
  }
}
