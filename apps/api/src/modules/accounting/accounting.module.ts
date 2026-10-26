import { Module } from '@nestjs/common';
import { AccountingController } from './accounting.controller';
import { AccountingService } from './accounting.service';
import { LedgerTallyController } from './ledger-tally.controller';
import { PrismaModule } from '../prisma/prisma.module';
import { BusinessModule } from '../business/business.module';

@Module({
  imports: [PrismaModule, BusinessModule],
  controllers: [AccountingController, LedgerTallyController],
  providers: [AccountingService],
  exports: [AccountingService],
})
export class AccountingModule {}
