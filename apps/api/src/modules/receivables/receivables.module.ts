import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma';
import { CashDrawerModule } from 'src/modules/cash-drawer';
import { MailModule } from 'src/modules/mail';
import { PdfService } from 'src/lib/common/services/pdf.service';
import { ReceivablesController } from './receivables.controller';
import { ReceivablesService } from './receivables.service';

/** RX-31: receivables on account (commerce). */
@Module({
  imports: [PrismaModule, CashDrawerModule, MailModule],
  controllers: [ReceivablesController],
  providers: [ReceivablesService, PdfService],
  exports: [ReceivablesService],
})
export class ReceivablesModule {}
