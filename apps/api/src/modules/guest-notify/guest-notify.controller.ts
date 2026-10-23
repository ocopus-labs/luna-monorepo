import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiOkResponse } from '@nestjs/swagger';
import { AllowAnonymous } from 'src/lib/common/decorators';
import { CustomerAuthGuard } from 'src/lib/common/guards/customer-auth.guard';
import { EndCustomer } from 'src/lib/common/decorators/end-customer.decorator';
import {
  guestDeviceTracker,
  GUEST_READ_THROTTLE,
} from 'src/lib/common/utils/qr-throttle.util';
import { OptionalCustomerAuthGuard } from 'src/modules/customer-auth';
import { GuestPushService } from './guest-push.service';
import { GuestNotifyPrefsService } from './guest-notify-prefs.service';
import {
  GuestNotifySettingsDto,
  GuestNotifyUnsubscribedDto,
  GuestPushConfigDto,
  GuestPushRemoveQueryDto,
  GuestPushRemovedDto,
  GuestPushSubscribeDto,
  GuestPushSubscriptionDto,
  UpdateGuestNotifyDto,
} from './dto/guest-notify.dto';

/** Per guest device (the `qr_did` cookie / `x-device-id`), keyed with the IP. */
const perDevice = guestDeviceTracker('id');

/**
 * Guest web push (CX10, plan §12.2): the tracker's "Get updates on this
 * order" and the account's "This browser". `@AllowAnonymous` only stands the
 * staff AuthGuard aside; the subscribe/remove routes prove their scope with
 * the tracking token or the customer session (`OptionalCustomerAuthGuard`).
 * 5 a minute per guest device, with a per-IP ceiling for a restaurant's
 * shared Wi-Fi (the QA-3 `GUEST_THROTTLE` pattern).
 */
@Controller('public')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class GuestPushController {
  constructor(
    private readonly push: GuestPushService,
    private readonly prefs: GuestNotifyPrefsService,
  ) {}

  /** Whether guest push works here, and the VAPID key to subscribe with. */
  @Get('push/config')
  @AllowAnonymous()
  // QA-7: a guest read, per device then per IP (no store in the path).
  @Throttle(GUEST_READ_THROTTLE)
  @ApiOkResponse({ type: GuestPushConfigDto })
  config(): GuestPushConfigDto {
    return this.push.config();
  }

  @Post('push/subscribe')
  @AllowAnonymous()
  @UseGuards(OptionalCustomerAuthGuard)
  @HttpCode(HttpStatus.OK)
  @Throttle({
    short: { ttl: 60000, limit: 5, getTracker: perDevice },
    medium: { ttl: 60000, limit: 120 },
  })
  @ApiOkResponse({ type: GuestPushSubscriptionDto })
  subscribe(
    @Body() dto: GuestPushSubscribeDto,
    @Req() req: { endCustomer?: { id?: string } },
  ): Promise<GuestPushSubscriptionDto> {
    return this.push.subscribe(dto, {
      endCustomerId: req.endCustomer?.id ?? null,
    });
  }

  @Delete('push/:id')
  @AllowAnonymous()
  @UseGuards(OptionalCustomerAuthGuard)
  @Throttle({
    short: { ttl: 60000, limit: 10, getTracker: perDevice },
    medium: { ttl: 60000, limit: 120 },
  })
  @ApiOkResponse({ type: GuestPushRemovedDto })
  remove(
    @Param('id') id: string,
    @Query() q: GuestPushRemoveQueryDto,
    @Req() req: { endCustomer?: { id?: string } },
  ): Promise<GuestPushRemovedDto> {
    return this.push.remove(id, {
      endCustomerId: req.endCustomer?.id ?? null,
      trackingToken: q.trackingToken ?? null,
    });
  }

  /**
   * RFC 8058 one-click unsubscribe from review reply emails (the
   * `List-Unsubscribe` header). A POST, so a link scanner's GET can't fire it.
   */
  @Post('notifications/unsubscribe/:token')
  @AllowAnonymous()
  @HttpCode(HttpStatus.OK)
  @Throttle({ short: { ttl: 60000, limit: 10 } })
  @ApiOkResponse({ type: GuestNotifyUnsubscribedDto })
  unsubscribe(
    @Param('token') token: string,
  ): Promise<GuestNotifyUnsubscribedDto> {
    return this.prefs.unsubscribe(token);
  }
}

/**
 * The account's notification switches and push browsers (CX10,
 * `/account/notifications`). The staff AuthGuard stands aside;
 * `CustomerAuthGuard` refuses anyone without a customer session, and every
 * query is keyed by that session's account id.
 */
@Controller('customer-auth/me/notifications')
@AllowAnonymous()
@UseGuards(CustomerAuthGuard)
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class GuestNotifyPrefsController {
  constructor(
    private readonly prefs: GuestNotifyPrefsService,
    private readonly push: GuestPushService,
  ) {}

  @Get()
  @ApiOkResponse({ type: GuestNotifySettingsDto })
  settings(@EndCustomer() ec: { id: string }): Promise<GuestNotifySettingsDto> {
    return this.prefs.settings(ec.id);
  }

  @Put()
  @Throttle({
    short: { ttl: 2000, limit: 5 },
    medium: { ttl: 60000, limit: 30 },
  })
  @ApiOkResponse({ type: GuestNotifySettingsDto })
  update(
    @EndCustomer() ec: { id: string },
    @Body() dto: UpdateGuestNotifyDto,
  ): Promise<GuestNotifySettingsDto> {
    return this.prefs.update(ec.id, dto.prefs);
  }

  @Delete('devices/:id')
  @Throttle({ short: { ttl: 2000, limit: 5 } })
  @ApiOkResponse({ type: GuestPushRemovedDto })
  removeDevice(
    @EndCustomer() ec: { id: string },
    @Param('id') id: string,
  ): Promise<GuestPushRemovedDto> {
    return this.push.removeDevice(ec.id, id);
  }
}
