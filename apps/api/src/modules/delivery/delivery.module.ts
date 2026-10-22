import { Module } from '@nestjs/common';
import { GuestNotifyModule } from 'src/modules/guest-notify';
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

@Module({
  // CX10: the rider link SMS (GuestChannelsService, flag-gated).
  imports: [PrismaModule, GuestNotifyModule],
  controllers: [
    DeliveryController,
    DeliveryTrackingController,
    DeliveryPublicController,
    DeliveryRiderController,
  ],
  providers: [DeliveryService, DeliveryZoneService, DeliveryOrderListener],
  exports: [DeliveryService, DeliveryZoneService],
})
export class DeliveryModule {}
