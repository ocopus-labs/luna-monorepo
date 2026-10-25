import { Module } from '@nestjs/common';
import { TaxController } from './tax.controller';
import { TaxService } from './tax.service';
import { TaxExportService } from './tax-export.service';
import { EinvoiceController } from './einvoice/einvoice.controller';
import { EinvoiceService } from './einvoice/einvoice.service';
import { EinvoiceDeadlineService } from './einvoice/einvoice-deadline.service';
import { EinvoiceDocumentsService } from './einvoice/einvoice-documents.service';
import { EinvoiceDeadlineScheduler } from './einvoice/einvoice-deadline.scheduler';
import { PrismaModule } from 'src/modules/prisma';
import { MailModule } from 'src/modules/mail';

@Module({
  imports: [PrismaModule, MailModule],
  controllers: [TaxController, EinvoiceController],
  providers: [
    TaxService,
    TaxExportService,
    EinvoiceService,
    EinvoiceDeadlineService,
    EinvoiceDocumentsService,
    EinvoiceDeadlineScheduler,
  ],
  exports: [
    TaxService,
    TaxExportService,
    EinvoiceService,
    EinvoiceDeadlineService,
    EinvoiceDocumentsService,
  ],
})
export class TaxModule {}
