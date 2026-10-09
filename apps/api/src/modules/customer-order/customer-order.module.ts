import { Module } from '@nestjs/common';
import { CustomerOrderController } from './customer-order.controller';
import { CustomerOrderService } from './customer-order.service';
import { OnlineOrderController } from './online-order.controller';
import { OnlineOrderService } from './online-order.service';
import { OnlineOrderExpiryService } from './online-order-expiry.service';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { OrderModule } from 'src/modules/order/order.module';
import { QrModule } from 'src/modules/qr/qr.module';
import { SubscriptionModule } from 'src/modules/subscription/subscription.module';
import { TaxModule } from 'src/modules/tax/tax.module';
import { DeliveryModule } from 'src/modules/delivery/delivery.module';
import { PaymentCredentialsModule } from 'src/modules/payment-credentials';
import { PaymentModule } from 'src/modules/payment/payment.module';
import { CustomerAuthModule } from 'src/modules/customer-auth';
import { CouponModule } from 'src/modules/coupon';
import { InventoryModule } from 'src/modules/inventory/inventory.module';

@Module({
  imports: [
    PrismaModule,
    OrderModule,
    QrModule,
    SubscriptionModule,
    TaxModule,
    DeliveryModule,
    PaymentCredentialsModule,
    PaymentModule,
    CustomerAuthModule,
    CouponModule,
    InventoryModule,
  ],
  controllers: [CustomerOrderController, OnlineOrderController],
  providers: [
    CustomerOrderService,
    OnlineOrderService,
    OnlineOrderExpiryService,
  ],
  exports: [CustomerOrderService, OnlineOrderService],
})
export class CustomerOrderModule {}
