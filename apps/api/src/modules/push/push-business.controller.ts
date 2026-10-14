import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Put,
  Req,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { BusinessRoles, Session, type UserSession } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import type { RequestBusinessUser } from 'src/lib/common/types/business-user.type';
import { PushService, type PushBusinessScope } from './push.service';
import {
  PushAlertListDto,
  PushBusinessPrefsDto,
  UpdatePushBusinessPrefsDto,
} from './dto';

/** Members who may get business alerts (D-B2). Platform roles get none. */
const MEMBERS = [
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.STAFF,
  USER_ROLES.ACCOUNTANT,
] as const;

function scopeOf(
  businessId: string,
  session: UserSession,
  req: { businessUser?: RequestBusinessUser },
): PushBusinessScope {
  const restaurant = (req.businessUser?.restaurant ?? {}) as {
    enabledFeatures?: string[];
  };
  return {
    businessId,
    userId: session.user.id,
    role: req.businessUser?.role ?? '',
    enabledFeatures: restaurant.enabledFeatures ?? [],
  };
}

/**
 * Per-business alert preferences on one of the caller's devices
 * (pwa-brief §6.5): on/off, per-event toggles, quiet hours. Membership is
 * proven by `BusinessAccessGuard`; every query filters by `restaurantId`
 * (the route's business) **and** the session's user.
 */
@Controller('business/:businessId/push')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class PushBusinessController {
  constructor(private readonly push: PushService) {}

  /** `events` lists only events this role can receive and whose feature is on. */
  @Get('subscriptions/:id')
  @BusinessRoles(...MEMBERS)
  @ApiOkResponse({ type: PushBusinessPrefsDto })
  get(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: { businessUser?: RequestBusinessUser },
  ): Promise<PushBusinessPrefsDto> {
    return this.push.getPrefs(scopeOf(businessId, session, req), id);
  }

  /** Create or update. Events this role can't receive: 400 `PUSH_EVENT_NOT_ALLOWED`. */
  @Put('subscriptions/:id')
  @BusinessRoles(...MEMBERS)
  @ApiOkResponse({ type: PushBusinessPrefsDto })
  put(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: UpdatePushBusinessPrefsDto,
    @Session() session: UserSession,
    @Req() req: { businessUser?: RequestBusinessUser },
  ): Promise<PushBusinessPrefsDto> {
    return this.push.putPrefs(scopeOf(businessId, session, req), id, dto);
  }

  /** Turn this business off on this device. */
  @Delete('subscriptions/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @BusinessRoles(...MEMBERS)
  async remove(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: { businessUser?: RequestBusinessUser },
  ): Promise<void> {
    await this.push.deletePrefs(scopeOf(businessId, session, req), id);
  }

  /**
   * The caller's own pushes from this business, last 7 days (Owner home,
   * NAT-08). Only rows that list the caller as a recipient; the text is the
   * lock-screen copy, which never carries money or customer data.
   */
  @Get('alerts')
  @BusinessRoles(...MEMBERS)
  @ApiOkResponse({ type: PushAlertListDto })
  alerts(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ): Promise<PushAlertListDto> {
    return this.push.listAlerts(businessId, session.user.id);
  }
}
