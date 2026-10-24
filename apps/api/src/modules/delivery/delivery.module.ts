import { Module } from '@nestjs/common';
import { GuestNotifyModule } from 'src/modules/guest-notify';
import { OrderModule } from 'src/modules/order';
import { PaymentModule } from 'src/modules/payment';
import { DeliveryController } from './delivery.controller';
import {
  DeliveryPublicController,
  DeliveryRiderController,
  DeliveryTrackingController,
} from './delivery-tracking.controller';
import { DeliveryService } from './delivery.service';
import { DeliveryZoneService } from './delivery-zone.service';
import { DeliveryOrderListener } from './delivery-order.listener';
import { PrismaModule } from 'src/modules/prisma';
import { ORDER_LIFECYCLE_HOOKS } from 'src/lib/orders/order-lifecycle';
import { DeliveryOrderLifecycle } from './delivery-order.lifecycle';
import { MCP_TOOL_PROVIDERS } from 'src/lib/packs/mcp-tools.port';
import { GUEST_DELIVERY_PROVIDER } from 'src/lib/packs/guest-delivery.port';
import { DeliveryGuestCheckout } from './delivery-guest-checkout';
import { DeliveryMcpTools } from './mcp/delivery.mcp-tools';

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
    // BND-3b: guest online checkout's delivery (zones, fee, delivery row)
    // and the assistant's delivery tools, found without importing this pack.
    DeliveryGuestCheckout,
    { provide: GUEST_DELIVERY_PROVIDER, useExisting: DeliveryGuestCheckout },
    DeliveryMcpTools,
    { provide: MCP_TOOL_PROVIDERS, useExisting: DeliveryMcpTools },
  ],
  exports: [DeliveryService, DeliveryZoneService],
})
export class DeliveryModule {}
