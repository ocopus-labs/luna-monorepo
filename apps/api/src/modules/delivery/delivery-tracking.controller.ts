import {
  Controller,
  Get,
  Param,
  UsePipes,
  ValidationPipe,
  Query,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  AllowAnonymous,
  GUEST_THROTTLE,
  ipAndParamTracker,
} from 'src/lib/common';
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
    // CX1: the same guest-safe projection as `public/delivery/track/:token`
    // (no guest name, address or pin; rider number only while under way).
    // It used to return the decrypted address to any token holder.
    return this.deliveryService.trackDeliveryPublic(token.slice(0, 128));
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

/**
 * `GET public/delivery/track/:token` (consumer-pages-plan v2 §12.2, CX1):
 * the guest-safe delivery tracker (`DeliveryService.trackDeliveryPublic`),
 * under `public/` so the guest host's API proxy forwards it. Throttled like
 * the order tracker: per IP + token, with a per-IP ceiling.
 */
@Controller('public/delivery')
export class DeliveryPublicController {
  constructor(private readonly deliveryService: DeliveryService) {}

  @Get('track/:token')
  @AllowAnonymous()
  @Throttle({
    short: {
      ttl: GUEST_THROTTLE.trackBurst.ttl,
      limit: GUEST_THROTTLE.trackBurst.limit,
      getTracker: ipAndParamTracker('token'),
    },
    medium: {
      ttl: GUEST_THROTTLE.trackPerMinute.ttl,
      limit: GUEST_THROTTLE.trackPerMinute.limit,
    },
  })
  trackDelivery(@Param('token') token: string) {
    return this.deliveryService.trackDeliveryPublic(token.slice(0, 128));
  }
}
