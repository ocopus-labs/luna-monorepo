import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  UsePipes,
  ValidationPipe,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiOkResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  AllowAnonymous,
  GUEST_THROTTLE,
  ipAndParamTracker,
} from 'src/lib/common';
import { DeliveryService } from './delivery.service';
import { DeliveryZoneService } from './delivery-zone.service';
import {
  DeliveryFeeQueryDto,
  RiderJobDto,
  RiderLocationDto,
  RiderLocationResultDto,
  RiderStatusDto,
} from './dto';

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
  async calculateFee(@Query() query: DeliveryFeeQueryDto) {
    // BE-DLV-13: validated pin (never NaN); a business without delivery
    // switched on answers `available: false`. Zones first, then bands.
    const result = await this.deliveryZoneService.calculateDeliveryFee(
      query.businessId,
      query.lat,
      query.lng,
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

/** The rider page's reads and moves: per IP + link, with a per-IP ceiling. */
const RIDER_THROTTLE = {
  short: { ttl: 2_000, limit: 10, getTracker: ipAndParamTracker('token') },
  medium: { ttl: 60_000, limit: 120 },
};

/**
 * The rider link (consumer-pages-plan v2 §4.9–§4.10, §12.2, CX7): the page
 * at `/r/<token>` on the guest host reads its job, moves the delivery along
 * and, while the rider has it switched on, posts their location. The token
 * is the only credential (128 random bits, only its SHA-256 stored); see
 * `DeliveryService.riderJob` for what it shows and when.
 */
@Controller('public/rider')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class DeliveryRiderController {
  constructor(private readonly deliveryService: DeliveryService) {}

  @Get(':token')
  @AllowAnonymous()
  @Header('Cache-Control', 'no-store')
  @Throttle(RIDER_THROTTLE)
  @ApiOkResponse({ type: RiderJobDto })
  job(@Param('token') token: string): Promise<RiderJobDto> {
    return this.deliveryService.riderJob(token.slice(0, 128));
  }

  @Post(':token/status')
  @AllowAnonymous()
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  @Throttle(RIDER_THROTTLE)
  @ApiOkResponse({ type: RiderJobDto })
  move(
    @Param('token') token: string,
    @Body() dto: RiderStatusDto,
    @Req() req: Request,
  ): Promise<RiderJobDto> {
    return this.deliveryService.riderMove(
      token.slice(0, 128),
      dto.status,
      { code: dto.reason, text: dto.note },
      new Date(),
      dto.collected,
      // QA-5: an unauthenticated money write records where it came from.
      dto.collected
        ? {
            ipAddress: req.ip,
            userAgent: req.headers['user-agent']?.slice(0, 255),
          }
        : undefined,
    );
  }

  /** At most one point per 10 s per link (the page sends every 15 s). */
  @Post(':token/location')
  @AllowAnonymous()
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  @Throttle({
    short: { ttl: 10_000, limit: 1, getTracker: ipAndParamTracker('token') },
    medium: { ttl: 60_000, limit: 120 },
  })
  @ApiOkResponse({ type: RiderLocationResultDto })
  location(
    @Param('token') token: string,
    @Body() dto: RiderLocationDto,
  ): Promise<RiderLocationResultDto> {
    return this.deliveryService.riderLocation(token.slice(0, 128), dto);
  }

  @Delete(':token/location')
  @AllowAnonymous()
  @Header('Cache-Control', 'no-store')
  @Throttle(RIDER_THROTTLE)
  @ApiOkResponse({ type: RiderLocationResultDto })
  stopSharing(@Param('token') token: string): Promise<RiderLocationResultDto> {
    return this.deliveryService.riderStopSharing(token.slice(0, 128));
  }
}
