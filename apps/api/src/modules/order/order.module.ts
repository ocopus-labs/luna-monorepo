import { Module, forwardRef } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { DiscoveryModule } from '@nestjs/core';
import { OrderController } from './order.controller';
import { DisplayController } from './display.controller';
import { OrderService } from './order.service';
import { OrderLifecycleHooks } from './order-lifecycle-hooks';
import { DisplayService } from './display.service';
import { OrderGateway } from './order.gateway';
import { PrismaModule } from 'src/modules/prisma';
import { BusinessModule } from 'src/modules/business';
import { SubscriptionModule } from 'src/modules/subscription';
import { LoyaltyModule } from 'src/modules/loyalty';
import { CouponModule } from 'src/modules/coupon';
import { TaxModule } from 'src/modules/tax';
import { InventoryModule } from 'src/modules/inventory';
import { MenuModule } from 'src/modules/menu';
import { PaymentModule } from 'src/modules/payment';
import { ReturnsModule } from 'src/modules/returns';
import { OrderRejectionService } from './order-rejection.service';
import { SettledOrderSweepService } from './settled-order-sweep.service';
import { OrderEventListener } from 'src/lib/events/order.listener';
import { PrintService } from 'src/lib/common';

@Module({
  imports: [
    PrismaModule,
    BusinessModule,
    forwardRef(() => SubscriptionModule),
    // ORD-2: finds the packs' ORDER_LIFECYCLE_HOOKS providers (tables,
    // delivery) without importing their modules.
    DiscoveryModule,
    LoyaltyModule,
    CouponModule,
    TaxModule,
    InventoryModule,
    MenuModule,
    PaymentModule,
    // ORD-4: line returns (and the by-invoice lookup the controller serves).
    ReturnsModule,
    BullModule.registerQueue({ name: 'order-events' }),
  ],
  controllers: [OrderController, DisplayController],
  providers: [
    OrderService,
    OrderLifecycleHooks,
    OrderRejectionService,
    SettledOrderSweepService,
    DisplayService,
    OrderGateway,
    OrderEventListener,
    PrintService,
  ],
  exports: [OrderService, DisplayService, OrderGateway],
})
export class OrderModule {}
