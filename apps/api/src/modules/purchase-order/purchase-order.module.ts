import { Module } from '@nestjs/common';
import { PurchaseOrderController } from './purchase-order.controller';
import { PurchaseOrderService } from './purchase-order.service';
import { PurchaseOrderShareService } from './purchase-order-share.service';
import { GoodsReceiptController } from './goods-receipt.controller';
import { GoodsReceiptService } from './goods-receipt.service';
import { PurchaseBillController } from './purchase-bill.controller';
import { PurchaseBillService } from './purchase-bill.service';
import { PurchaseReturnController } from './purchase-return.controller';
import { PurchaseReturnService } from './purchase-return.service';
import { SupplierController } from './supplier.controller';
import { SupplierService } from './supplier.service';
import { PrismaModule } from 'src/modules/prisma';
import { BusinessModule } from 'src/modules/business';
import { InventoryModule } from 'src/modules/inventory';
import { MailModule } from 'src/modules/mail';
import { PdfService } from 'src/lib/common/services/pdf.service';

@Module({
  imports: [PrismaModule, BusinessModule, InventoryModule, MailModule],
  controllers: [
    PurchaseOrderController,
    SupplierController,
    GoodsReceiptController,
    PurchaseBillController,
    PurchaseReturnController,
  ],
  providers: [
    PurchaseOrderService,
    PurchaseOrderShareService,
    GoodsReceiptService,
    PurchaseBillService,
    PurchaseReturnService,
    SupplierService,
    PdfService,
  ],
  exports: [
    PurchaseOrderService,
    SupplierService,
    GoodsReceiptService,
    PurchaseBillService,
    PurchaseReturnService,
  ],
})
export class PurchaseOrderModule {}
