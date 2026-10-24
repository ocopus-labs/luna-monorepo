import { Module, forwardRef } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { DiscoveryModule } from '@nestjs/core';
import { OrderController } from './order.controller';
import { DisplayController } from './display.controller';
import { OrderService } from './order.service';
import { OrderLifecycleHooks } from './order-lifecycle-hooks';
import { DisplayService } from './display.service';
import { OrderGateway } from './order.gateway';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { BusinessModule } from 'src/modules/business/business.module';
import { SubscriptionModule } from 'src/modules/subscription/subscription.module';
import { LoyaltyModule } from 'src/modules/loyalty/loyalty.module';
import { CouponModule } from 'src/modules/coupon/coupon.module';
import { TaxModule } from 'src/modules/tax/tax.module';
import { InventoryModule } from 'src/modules/inventory/inventory.module';
import { MenuModule } from 'src/modules/menu/menu.module';
import { PaymentModule } from 'src/modules/payment/payment.module';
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
