import {
  Controller,
  Post,
  Get,
  Patch,
  Body,
  Param,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  BusinessRoles,
  AllowAnonymous,
  GUEST_THROTTLE,
  RequireBusinessFeature,
  UserSession,
  ipAndParamTracker,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { WaitlistService } from './waitlist.service';
import {
  AddToWaitlistDto,
  SeatWaitlistEntryDto,
  WaitlistTrackDto,
} from './dto';

@Controller('business/:businessId/waitlist')
@UsePipes(new ValidationPipe({ transform: true }))
@RequireBusinessFeature('reservations')
export class WaitlistController {
  constructor(private readonly waitlistService: WaitlistService) {}

  @Post()
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async addToWaitlist(
    @Param('businessId') businessId: string,
    @Body() dto: AddToWaitlistDto,
  ) {
    const entry = await this.waitlistService.addToWaitlist(businessId, dto);
    return { message: 'Added to waitlist', entry };
  }

  @Get('active')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async getActiveQueue(@Param('businessId') businessId: string) {
    const queue = await this.waitlistService.getActiveQueue(businessId);
    return { queue };
  }

  @Patch(':id/notify')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async notifyCustomer(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
  ) {
    const entry = await this.waitlistService.notifyCustomer(businessId, id);
    return { message: 'Customer notified', entry };
  }

  @Patch(':id/seat')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async seatCustomer(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() body: SeatWaitlistEntryDto,
    @Session() session: UserSession,
  ) {
    const entry = await this.waitlistService.seatCustomer(businessId, id, {
      tableId: body?.tableId,
      staffId: session.user.id,
      staffName: session.user.name || null,
    });
    return { message: 'Customer seated', entry };
  }

  @Patch(':id/cancel')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async cancelEntry(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
  ) {
    const entry = await this.waitlistService.cancelEntry(businessId, id);
    return { message: 'Waitlist entry cancelled', entry };
  }

  @Patch(':id/no-show')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async markNoShow(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
  ) {
    const entry = await this.waitlistService.markNoShow(businessId, id);
    return { message: 'Marked as no-show', entry };
  }
}

@Controller('waitlist')
@UsePipes(new ValidationPipe({ transform: true }))
export class WaitlistTrackingController {
  constructor(private readonly waitlistService: WaitlistService) {}

  @Get('track/:token')
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 2000, limit: 3 },
    medium: { ttl: 60000, limit: 60 },
  })
  async trackPosition(
    @Param('token') token: string,
  ): Promise<WaitlistTrackDto> {
    return this.waitlistService.trackPosition(token);
  }
}

/**
 * `GET public/waitlist/:token` (consumer-pages-plan v2 §12.2, CX1): the same
 * tracker as `waitlist/track/:token`, under `public/` so the guest host's
 * API proxy forwards it (the short link `/w/<token>`). Throttled like the
 * order tracker: per IP + token, with a per-IP ceiling for a shared network.
 */
@Controller('public/waitlist')
@UsePipes(new ValidationPipe({ transform: true }))
export class WaitlistPublicController {
  constructor(private readonly waitlistService: WaitlistService) {}

  @Get(':token')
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
  async trackPosition(
    @Param('token') token: string,
  ): Promise<WaitlistTrackDto> {
    return this.waitlistService.trackPosition(token.slice(0, 128));
  }
}
