import { Module } from '@nestjs/common';
import { DiscoveryModule, DiscoveryService } from '@nestjs/core';
import {
  GUEST_DELIVERY,
  guestDeliveryPort,
} from 'src/lib/packs/guest-delivery.port';
import { CustomerOrderController } from './customer-order.controller';
import { CustomerOrderService } from './customer-order.service';
import { OnlineOrderController } from './online-order.controller';
import { OnlineOrderService } from './online-order.service';
import { OnlineOrderExpiryService } from './online-order-expiry.service';
import { GuestStorefrontController } from './guest-storefront.controller';
import { GuestStorefrontService } from './guest-storefront.service';
import { PrismaModule } from 'src/modules/prisma';
import { OrderModule } from 'src/modules/order';
import { SubscriptionModule } from 'src/modules/subscription';
import { TaxModule } from 'src/modules/tax';
import { PaymentCredentialsModule } from 'src/modules/payment-credentials';
import { PaymentModule, UpiModule } from 'src/modules/payment';
import { CustomerAuthModule } from 'src/modules/customer-auth';
import { CouponModule } from 'src/modules/coupon';
import { InventoryModule } from 'src/modules/inventory';
import { QrModule } from 'src/modules/qr';

/**
 * Guest QR and online checkout (commerce). BND-3b: no restaurant-pack import.
 * UPI comes from commerce's `UpiModule`; delivery (zones, the fee for a pin,
 * the delivery row) through the `GUEST_DELIVERY` port the delivery pack
 * provides, refused when it isn't loaded.
 */

@Module({
  imports: [
    DiscoveryModule,
    PrismaModule,
    OrderModule,
    UpiModule,
    SubscriptionModule,
    TaxModule,
    PaymentCredentialsModule,
    PaymentModule,
    CustomerAuthModule,
    CouponModule,
    InventoryModule,
    QrModule,
  ],
  controllers: [
    CustomerOrderController,
    OnlineOrderController,
    GuestStorefrontController,
  ],
  providers: [
    CustomerOrderService,
    OnlineOrderService,
    OnlineOrderExpiryService,
    GuestStorefrontService,
    {
      provide: GUEST_DELIVERY,
      inject: [DiscoveryService],
      useFactory: guestDeliveryPort,
    },
  ],
  exports: [CustomerOrderService, OnlineOrderService],
})
export class CustomerOrderModule {}
