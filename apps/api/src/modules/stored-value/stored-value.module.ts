import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma';
import { CashDrawerModule } from 'src/modules/cash-drawer';
import { StoredValueController } from './stored-value.controller';
import { StoredValueService } from './stored-value.service';

/** RX-48: store credit wallets and gift vouchers (commerce). */
@Module({
  imports: [PrismaModule, CashDrawerModule],
  controllers: [StoredValueController],
  providers: [StoredValueService],
  exports: [StoredValueService],
})
export class StoredValueModule {}
