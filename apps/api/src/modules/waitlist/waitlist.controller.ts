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
// From their files: specs that load this module stub 'src/lib/common'.
import { CurrentBusinessUser } from 'src/lib/common/decorators/business-user.decorator';
import type { RequestBusinessUser } from 'src/lib/common/types/business-user.type';
import {
  presentWaitlistContact,
  presentWaitlistsContact,
} from 'src/lib/tables/reservation-contact';
import { WaitlistService } from './waitlist.service';
import {
  AddToWaitlistDto,
  SeatWaitlistEntryDto,
  WaitlistTrackDto,
} from './dto';

/**
 * Guest contact (CX follow-up to CX13): every entry in a response passes
 * `presentWaitlistContact`, so STAFF and ACCOUNTANT read the guest's phone
 * as its last four digits (`customerPhoneMasked`); MANAGER+ keep the full
 * number. There is no edit route, so no form can send a masked phone back.
 */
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
    @CurrentBusinessUser() bu: RequestBusinessUser,
    @Body() dto: AddToWaitlistDto,
  ) {
    const entry = await this.waitlistService.addToWaitlist(businessId, dto);
    return {
      message: 'Added to waitlist',
      entry: presentWaitlistContact(entry, bu?.role),
    };
  }

  @Get('active')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async getActiveQueue(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() bu: RequestBusinessUser,
  ) {
    const queue = await this.waitlistService.getActiveQueue(businessId);
    return { queue: presentWaitlistsContact(queue, bu?.role) };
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
    @CurrentBusinessUser() bu: RequestBusinessUser,
    @Param('id') id: string,
  ) {
    const entry = await this.waitlistService.notifyCustomer(businessId, id);
    return {
      message: 'Customer notified',
      entry: presentWaitlistContact(entry, bu?.role),
    };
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
    @CurrentBusinessUser() bu: RequestBusinessUser,
    @Param('id') id: string,
    @Body() body: SeatWaitlistEntryDto,
    @Session() session: UserSession,
  ) {
    const entry = await this.waitlistService.seatCustomer(businessId, id, {
      tableId: body?.tableId,
      staffId: session.user.id,
      staffName: session.user.name || null,
    });
    return {
      message: 'Customer seated',
      entry: presentWaitlistContact(entry, bu?.role),
    };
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
    @CurrentBusinessUser() bu: RequestBusinessUser,
    @Param('id') id: string,
  ) {
    const entry = await this.waitlistService.cancelEntry(businessId, id);
    return {
      message: 'Waitlist entry cancelled',
      entry: presentWaitlistContact(entry, bu?.role),
    };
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
    @CurrentBusinessUser() bu: RequestBusinessUser,
    @Param('id') id: string,
  ) {
    const entry = await this.waitlistService.markNoShow(businessId, id);
    return {
      message: 'Marked as no-show',
      entry: presentWaitlistContact(entry, bu?.role),
    };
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
