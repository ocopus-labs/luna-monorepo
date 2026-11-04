import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma';
import { PurchaseOrderModule } from 'src/modules/purchase-order';
import { ReceivablesModule } from 'src/modules/receivables';
import { BalanceSheetService } from './balance-sheet.service';
import { LedgerOpeningService } from './ledger-opening.service';
import { PeriodCloseService } from './period-close.service';
import { LedgerController } from './ledger.controller';
import { LedgerProjectorService } from './ledger-projector.service';
import { LedgerService } from './ledger.service';

@Module({
  imports: [PrismaModule, PurchaseOrderModule, ReceivablesModule],
  controllers: [LedgerController],
  providers: [
    LedgerService,
    LedgerProjectorService,
    BalanceSheetService,
    LedgerOpeningService,
    PeriodCloseService,
  ],
  exports: [LedgerService, LedgerProjectorService, LedgerOpeningService],
})
export class LedgerModule {}
