import { Module } from '@nestjs/common';
import { DeliveryController } from './delivery.controller';
import { DeliveryTrackingController } from './delivery-tracking.controller';
import { DeliveryService } from './delivery.service';
import { DeliveryZoneService } from './delivery-zone.service';
import { PrismaModule } from '../prisma/prisma.module';

@Module({
  imports: [PrismaModule],
  controllers: [DeliveryController, DeliveryTrackingController],
  providers: [DeliveryService, DeliveryZoneService],
  exports: [DeliveryService, DeliveryZoneService],
})
export class DeliveryModule {}
