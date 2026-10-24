import { Module } from '@nestjs/common';
import { GuestNotifyModule } from 'src/modules/guest-notify';
import { OrderModule } from 'src/modules/order/order.module';
import { PaymentModule } from 'src/modules/payment/payment.module';
import { DeliveryController } from './delivery.controller';
import {
  DeliveryPublicController,
  DeliveryRiderController,
  DeliveryTrackingController,
} from './delivery-tracking.controller';
import { DeliveryService } from './delivery.service';
import { DeliveryZoneService } from './delivery-zone.service';
import { DeliveryOrderListener } from './delivery-order.listener';
import { PrismaModule } from '../prisma/prisma.module';
import { ORDER_LIFECYCLE_HOOKS } from 'src/lib/orders/order-lifecycle';
import { DeliveryOrderLifecycle } from './delivery-order.lifecycle';

@Module({
  // CX10: the rider link SMS (GuestChannelsService, flag-gated). QA-5: the
  // order follows its delivery (OrderService) and a rider's collection is a
  // payment (PaymentService).
  imports: [PrismaModule, GuestNotifyModule, OrderModule, PaymentModule],
  controllers: [
    DeliveryController,
    DeliveryTrackingController,
    DeliveryPublicController,
    DeliveryRiderController,
  ],
  providers: [
    DeliveryService,
    DeliveryZoneService,
    DeliveryOrderListener,
    // ORD-2: a till order's delivery fee and delivery row (order hooks).
    DeliveryOrderLifecycle,
    { provide: ORDER_LIFECYCLE_HOOKS, useExisting: DeliveryOrderLifecycle },
  ],
  exports: [DeliveryService, DeliveryZoneService],
})
export class DeliveryModule {}
