import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse, ApiProduces } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { STOREFRONT_EDITOR_ROLES } from '@ocopus/domain';
import {
  AllowAnonymous,
  BusinessRoles,
  GUEST_THROTTLE,
  RequireBusinessFeature,
  Session,
  UserSession,
  guestDeviceTracker,
  ipAndParamTracker,
  qrPlaceHourlyLimit,
} from 'src/lib/common';
import { CustomerAuthGuard } from 'src/lib/common/guards/customer-auth.guard';
import { EndCustomer } from 'src/lib/common/decorators/end-customer.decorator';
import { guestDeviceId } from 'src/lib/common/utils/qr-throttle.util';
import { OnlineBookingService } from './online-booking.service';
import {
  BookingSlotsQueryDto,
  BookingSlotsResponseDto,
  BookingTrackerDto,
  CreateBookingDto,
  CreateBookingResponseDto,
  MyBookingsResponseDto,
  OnlineBookingSettingsResponseDto,
  PublicBookingConfigDto,
  UpdateOnlineBookingSettingsDto,
} from './dto/online-booking.dto';

/** One throttle bucket per guest device at a store (the QA P0-2 pattern). */
const perGuest = guestDeviceTracker('slug');
/** Tracker writes: per booking link + guest device (the CX10 review pattern). */
const perBooking = guestDeviceTracker('token');

const READ_THROTTLE = {
  short: {
    ttl: GUEST_THROTTLE.readBurst.ttl,
    limit: GUEST_THROTTLE.readBurst.limit,
    getTracker: perGuest,
  },
  medium: {
    ttl: GUEST_THROTTLE.readPerMinute.ttl,
    limit: GUEST_THROTTLE.readPerMinute.limit,
  },
};

const TRACK_THROTTLE = {
  short: {
    ttl: GUEST_THROTTLE.trackBurst.ttl,
    limit: GUEST_THROTTLE.trackBurst.limit,
    getTracker: ipAndParamTracker('token'),
  },
  medium: {
    ttl: GUEST_THROTTLE.trackPerMinute.ttl,
    limit: GUEST_THROTTLE.trackPerMinute.limit,
  },
};

/**
 * Online table bookings, guest side (CX11, consumer-pages-plan v2 §8, §12.2).
 * Every route is under `public/` so the guest host's proxy forwards it.
 *
 * `@AllowAnonymous` only stands the global *staff* AuthGuard aside; the
 * create still requires a customer session (`CustomerAuthGuard`) and the
 * service requires a verified phone. Throttles follow `GUEST_THROTTLE`:
 * per guest device with per-IP ceilings, so diners on one Wi-Fi don't
 * throttle each other; create also has the hourly per-IP ceiling of the
 * order routes. The caps that know the guest (per phone per date, per
 * slot, the blocklist) are in the service, under the date's lock.
 */
@Controller('public')
@AllowAnonymous()
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class OnlineBookingPublicController {
  constructor(private readonly bookings: OnlineBookingService) {}

  @Get('business/:slug/booking')
  @Throttle(READ_THROTTLE)
  @ApiOkResponse({ type: PublicBookingConfigDto })
  config(@Param('slug') slug: string): Promise<PublicBookingConfigDto> {
    return this.bookings.config(slug);
  }

  @Get('business/:slug/booking/slots')
  @Throttle(READ_THROTTLE)
  @ApiOkResponse({ type: BookingSlotsResponseDto })
  slots(
    @Param('slug') slug: string,
    @Query() q: BookingSlotsQueryDto,
  ): Promise<BookingSlotsResponseDto> {
    return this.bookings.slots(slug, q.date, q.party);
  }

  @Post('business/:slug/booking')
  @UseGuards(CustomerAuthGuard)
  @Throttle({
    short: {
      ttl: GUEST_THROTTLE.placeBurst.ttl,
      limit: GUEST_THROTTLE.placeBurst.limit,
      getTracker: perGuest,
    },
    medium: {
      ttl: GUEST_THROTTLE.placePerMinute.ttl,
      limit: GUEST_THROTTLE.placePerMinute.limit,
    },
    long: { ttl: 3_600_000, limit: qrPlaceHourlyLimit() },
  })
  @ApiOkResponse({ type: CreateBookingResponseDto })
  create(
    @Param('slug') slug: string,
    @Body() dto: CreateBookingDto,
    @EndCustomer() ec: { id: string },
    @Req() req: { cookies?: unknown; headers?: Record<string, string> },
  ): Promise<CreateBookingResponseDto> {
    return this.bookings.create(slug, { endCustomerId: ec.id }, dto, {
      deviceId: guestDeviceId(req),
    });
  }

  /** The guest's booking behind its link (`/b/<token>`); never another one. */
  @Get('booking/:token')
  @Throttle(TRACK_THROTTLE)
  @ApiOkResponse({ type: BookingTrackerDto })
  tracker(@Param('token') token: string): Promise<BookingTrackerDto> {
    return this.bookings.tracker(token.slice(0, 64));
  }

  @Post('booking/:token/cancel')
  @HttpCode(HttpStatus.OK)
  @Throttle({
    short: { ttl: 5000, limit: 1, getTracker: perBooking },
    medium: { ttl: 60000, limit: 3, getTracker: perBooking },
    long: { ttl: 60000, limit: 60 },
  })
  @ApiOkResponse({ type: BookingTrackerDto })
  cancel(@Param('token') token: string): Promise<BookingTrackerDto> {
    return this.bookings.cancel(token.slice(0, 64));
  }

  /** "Add to calendar": the slot in the outlet's zone (`text/calendar`). */
  @Get('booking/:token/ics')
  @Throttle(TRACK_THROTTLE)
  @ApiProduces('text/calendar')
  @ApiOkResponse({ schema: { type: 'string' } })
  async ics(
    @Param('token') token: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const file = await this.bookings.ics(token.slice(0, 64));
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${file.filename}"`,
    );
    res.setHeader('Cache-Control', 'no-store');
    return file.body;
  }
}

/**
 * `GET customer-auth/me/bookings` (plan §12.2): the signed-in guest's own
 * online bookings across businesses, keyed on their account id only.
 */
@Controller('customer-auth/me')
@AllowAnonymous()
@UseGuards(CustomerAuthGuard)
export class OnlineBookingMeController {
  constructor(private readonly bookings: OnlineBookingService) {}

  @Get('bookings')
  @ApiOkResponse({ type: MyBookingsResponseDto })
  mine(@EndCustomer() ec: { id: string }): Promise<MyBookingsResponseDto> {
    return this.bookings.myBookings(ec.id);
  }
}

/**
 * Settings › Online bookings (CX11): owners and managers, on businesses with
 * the `reservations` feature (bookings ride it; plan §4.21).
 */
@Controller('business/:businessId/online-booking')
@BusinessRoles(...STOREFRONT_EDITOR_ROLES)
@RequireBusinessFeature('reservations')
@UsePipes(
  new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  }),
)
export class OnlineBookingSettingsController {
  constructor(private readonly bookings: OnlineBookingService) {}

  @Get('settings')
  @ApiOkResponse({ type: OnlineBookingSettingsResponseDto })
  get(
    @Param('businessId') businessId: string,
  ): Promise<OnlineBookingSettingsResponseDto> {
    return this.bookings.getSettings(businessId);
  }

  @Put('settings')
  @Throttle({ long: { ttl: 60000, limit: 20 } })
  @ApiOkResponse({ type: OnlineBookingSettingsResponseDto })
  update(
    @Param('businessId') businessId: string,
    @Body() dto: UpdateOnlineBookingSettingsDto,
    @Session() session: UserSession,
    @Req() req: { ip?: string; headers?: Record<string, string | string[]> },
  ): Promise<OnlineBookingSettingsResponseDto> {
    const agent = req.headers?.['user-agent'];
    return this.bookings.updateSettings(businessId, dto, {
      userId: session.user.id,
      ipAddress: req.ip,
      userAgent: Array.isArray(agent) ? agent[0] : agent,
    });
  }
}
