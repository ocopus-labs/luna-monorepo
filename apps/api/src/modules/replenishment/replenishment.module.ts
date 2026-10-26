import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma';
import { InventoryModule } from 'src/modules/inventory';
import { PurchaseOrderModule } from 'src/modules/purchase-order';
import {
  HqReplenishmentController,
  ReplenishmentController,
} from './replenishment.controller';
import { ReplenishmentService } from './replenishment.service';

/** RX-47 replenishment (commerce: restaurants can use it too). */
@Module({
  imports: [PrismaModule, InventoryModule, PurchaseOrderModule],
  controllers: [ReplenishmentController, HqReplenishmentController],
  providers: [ReplenishmentService],
  exports: [ReplenishmentService],
})
export class ReplenishmentModule {}
