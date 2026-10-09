import { Module } from '@nestjs/common';
import { PurchaseOrderController } from './purchase-order.controller';
import { PurchaseOrderService } from './purchase-order.service';
import { PrismaModule } from '../prisma/prisma.module';
import { BusinessModule } from '../business/business.module';
import { InventoryModule } from '../inventory/inventory.module';
import { AuditLogService } from 'src/lib/common';

@Module({
  imports: [PrismaModule, BusinessModule, InventoryModule],
  controllers: [PurchaseOrderController],
  providers: [PurchaseOrderService, AuditLogService],
  exports: [PurchaseOrderService],
})
export class PurchaseOrderModule {}
