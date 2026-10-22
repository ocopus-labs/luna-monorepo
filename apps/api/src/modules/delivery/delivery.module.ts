import { Module } from '@nestjs/common';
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
  imports: [PrismaModule],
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
