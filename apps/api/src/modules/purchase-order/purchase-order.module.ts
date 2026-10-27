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
import {
  PayablesController,
  VendorPaymentController,
} from './vendor-payment.controller';
import { VendorPaymentService } from './vendor-payment.service';
import { PayablesService } from './payables.service';
import { SupplierService } from './supplier.service';
import { PrismaModule } from 'src/modules/prisma';
import { BusinessModule } from 'src/modules/business';
import { InventoryModule } from 'src/modules/inventory';
import { MailModule } from 'src/modules/mail';
import { CashDrawerModule } from 'src/modules/cash-drawer';
import { PdfService } from 'src/lib/common/services/pdf.service';
import { BrandSupplierController } from './brand-supplier.controller';
import { BrandSupplierService } from './brand-supplier.service';
import { CentralPoController } from './central-po.controller';
import { CentralPoService } from './central-po.service';

@Module({
  imports: [
    PrismaModule,
    BusinessModule,
    InventoryModule,
    MailModule,
    CashDrawerModule,
  ],
  controllers: [
    // RX-51: central PO allocation routes (`:id/allocations`, `:id/allocation-transfers`).
    CentralPoController,
    PurchaseOrderController,
    SupplierController,
    GoodsReceiptController,
    PurchaseBillController,
    PurchaseReturnController,
    VendorPaymentController,
    PayablesController,
    BrandSupplierController,
  ],
  providers: [
    PurchaseOrderService,
    PurchaseOrderShareService,
    GoodsReceiptService,
    PurchaseBillService,
    PurchaseReturnService,
    VendorPaymentService,
    PayablesService,
    SupplierService,
    PdfService,
    BrandSupplierService,
    CentralPoService,
  ],
  exports: [
    PurchaseOrderService,
    SupplierService,
    GoodsReceiptService,
    PurchaseBillService,
    PurchaseReturnService,
    VendorPaymentService,
    PayablesService,
    BrandSupplierService,
    CentralPoService,
  ],
})
export class PurchaseOrderModule {}
