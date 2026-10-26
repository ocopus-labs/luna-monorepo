import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma';
import { CashDrawerModule } from 'src/modules/cash-drawer';
import { ReceivablesController } from './receivables.controller';
import { ReceivablesService } from './receivables.service';

/** RX-31: receivables on account (commerce). */
@Module({
  imports: [PrismaModule, CashDrawerModule],
  controllers: [ReceivablesController],
  providers: [ReceivablesService],
  exports: [ReceivablesService],
})
export class ReceivablesModule {}
