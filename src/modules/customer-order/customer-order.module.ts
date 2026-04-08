import { Module } from '@nestjs/common';
import { CustomerOrderController } from './customer-order.controller';
import { CustomerOrderService } from './customer-order.service';
import { OnlineOrderController } from './online-order.controller';
import { OnlineOrderService } from './online-order.service';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { OrderModule } from 'src/modules/order/order.module';
import { QrModule } from 'src/modules/qr/qr.module';
import { SubscriptionModule } from 'src/modules/subscription/subscription.module';
import { TaxModule } from 'src/modules/tax/tax.module';
import { DeliveryModule } from 'src/modules/delivery/delivery.module';

@Module({
  imports: [
    PrismaModule,
    OrderModule,
    QrModule,
    SubscriptionModule,
    TaxModule,
    DeliveryModule,
  ],
  controllers: [CustomerOrderController, OnlineOrderController],
  providers: [CustomerOrderService, OnlineOrderService],
  exports: [CustomerOrderService, OnlineOrderService],
})
export class CustomerOrderModule {}
