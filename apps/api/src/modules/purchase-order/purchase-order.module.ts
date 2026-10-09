import { Module } from '@nestjs/common';
import { PurchaseOrderController } from './purchase-order.controller';
import { PurchaseOrderService } from './purchase-order.service';
import { SupplierController } from './supplier.controller';
import { SupplierService } from './supplier.service';
import { PrismaModule } from '../prisma/prisma.module';
import { BusinessModule } from '../business/business.module';
import { InventoryModule } from '../inventory/inventory.module';

@Module({
  imports: [PrismaModule, BusinessModule, InventoryModule],
  controllers: [PurchaseOrderController, SupplierController],
  providers: [PurchaseOrderService, SupplierService],
  exports: [PurchaseOrderService, SupplierService],
})
export class PurchaseOrderModule {}
