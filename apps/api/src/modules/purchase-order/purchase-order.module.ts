import { Module } from '@nestjs/common';
import { PurchaseOrderController } from './purchase-order.controller';
import { PurchaseOrderService } from './purchase-order.service';
import { PurchaseOrderShareService } from './purchase-order-share.service';
import { SupplierController } from './supplier.controller';
import { SupplierService } from './supplier.service';
import { PrismaModule } from 'src/modules/prisma';
import { BusinessModule } from 'src/modules/business';
import { InventoryModule } from 'src/modules/inventory';
import { MailModule } from 'src/modules/mail';
import { PdfService } from 'src/lib/common/services/pdf.service';

@Module({
  imports: [PrismaModule, BusinessModule, InventoryModule, MailModule],
  controllers: [PurchaseOrderController, SupplierController],
  providers: [
    PurchaseOrderService,
    PurchaseOrderShareService,
    SupplierService,
    PdfService,
  ],
  exports: [PurchaseOrderService, SupplierService],
})
export class PurchaseOrderModule {}
