import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma';
import { LedgerController } from './ledger.controller';
import { LedgerProjectorService } from './ledger-projector.service';
import { LedgerService } from './ledger.service';

@Module({
  imports: [PrismaModule],
  controllers: [LedgerController],
  providers: [LedgerService, LedgerProjectorService],
  exports: [LedgerService, LedgerProjectorService],
})
export class LedgerModule {}
