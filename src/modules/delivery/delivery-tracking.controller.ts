import {
  Controller,
  Get,
  Param,
  UsePipes,
  ValidationPipe,
  Query,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AllowAnonymous } from 'src/lib/common';
import { DeliveryService } from './delivery.service';
import { DeliveryZoneService } from './delivery-zone.service';

@Controller('delivery')
@UsePipes(new ValidationPipe({ transform: true }))
export class DeliveryTrackingController {
  constructor(
    private readonly deliveryService: DeliveryService,
    private readonly deliveryZoneService: DeliveryZoneService,
  ) {}

  @Get('track/:token')
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 2000, limit: 5 },
    medium: { ttl: 60000, limit: 60 },
  })
  async trackDelivery(@Param('token') token: string) {
    const delivery = await this.deliveryService.trackDelivery(token);
    return { delivery };
  }

  @Get('fee')
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 2000, limit: 5 },
    medium: { ttl: 60000, limit: 30 },
  })
  async calculateFee(
    @Query('businessId') businessId: string,
    @Query('lat') lat: string,
    @Query('lng') lng: string,
  ) {
    const result = await this.deliveryZoneService.calculateDeliveryFee(
      businessId,
      parseFloat(lat),
      parseFloat(lng),
    );

    if (!result) {
      return {
        available: false,
        message: 'Delivery is not available for this location',
      };
    }

    return { available: true, ...result };
  }
}
