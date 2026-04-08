import { Module } from '@nestjs/common';
import { TaxController } from './tax.controller';
import { TaxService } from './tax.service';
import { TaxExportService } from './tax-export.service';
import { EinvoiceController } from './einvoice/einvoice.controller';
import { EinvoiceService } from './einvoice/einvoice.service';
import { PrismaModule } from 'src/modules/prisma/prisma.module';

@Module({
  imports: [PrismaModule],
  controllers: [TaxController, EinvoiceController],
  providers: [TaxService, TaxExportService, EinvoiceService],
  exports: [TaxService, TaxExportService, EinvoiceService],
})
export class TaxModule {}
