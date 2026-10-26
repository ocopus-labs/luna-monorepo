import { Module } from '@nestjs/common';
import { TaxController } from './tax.controller';
import { TaxService } from './tax.service';
import { TaxExportService } from './tax-export.service';
import { EinvoiceController } from './einvoice/einvoice.controller';
import { EinvoiceService } from './einvoice/einvoice.service';
import { EinvoiceDeadlineService } from './einvoice/einvoice-deadline.service';
import { EinvoiceDocumentsService } from './einvoice/einvoice-documents.service';
import { EinvoiceDeadlineScheduler } from './einvoice/einvoice-deadline.scheduler';
import { EwayBillController } from './eway-bill/eway-bill.controller';
import { EwayBillService } from './eway-bill/eway-bill.service';
import { Gstr1Controller, Gstr1Service } from './gstr1';
import { Gstr3bController, Gstr3bService } from './gstr3b';
import { Gstr2bController, Gstr2bService } from './gstr2b';
import { PrismaModule } from 'src/modules/prisma';
import { MailModule } from 'src/modules/mail';

@Module({
  imports: [PrismaModule, MailModule],
  controllers: [
    TaxController,
    EinvoiceController,
    EwayBillController,
    Gstr1Controller,
    Gstr3bController,
    Gstr2bController,
  ],
  providers: [
    TaxService,
    TaxExportService,
    EinvoiceService,
    EinvoiceDeadlineService,
    EinvoiceDocumentsService,
    EinvoiceDeadlineScheduler,
    EwayBillService,
    Gstr1Service,
    Gstr3bService,
    Gstr2bService,
  ],
  exports: [
    TaxService,
    TaxExportService,
    EinvoiceService,
    EinvoiceDeadlineService,
    EinvoiceDocumentsService,
    EwayBillService,
    Gstr1Service,
    Gstr3bService,
    Gstr2bService,
  ],
})
export class TaxModule {}
