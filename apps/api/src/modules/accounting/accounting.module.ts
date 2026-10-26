import { Module } from '@nestjs/common';
import { AccountingController } from './accounting.controller';
import { AccountingService } from './accounting.service';
import { LedgerTallyController } from './ledger-tally.controller';
import { PrismaModule } from 'src/modules/prisma';
import { BusinessModule } from 'src/modules/business';

@Module({
  imports: [PrismaModule, BusinessModule],
  controllers: [AccountingController, LedgerTallyController],
  providers: [AccountingService],
  exports: [AccountingService],
})
export class AccountingModule {}
