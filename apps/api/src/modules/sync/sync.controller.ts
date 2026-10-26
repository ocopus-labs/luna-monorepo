import { ApiBody, ApiOkResponse } from '@nestjs/swagger';
import {
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UseInterceptors,
} from '@nestjs/common';
import { GuestContactInterceptor } from 'src/lib/common';
import { SkipIpThrottle } from 'src/lib/common/decorators/skip-ip-throttle.decorator';
import type { Request } from 'express';
import { APP_VERSION_HEADER } from '@ocopus/domain';
import {
  ActorThrottle,
  BusinessRoles,
  RequireBusinessFeature,
  Session,
  type UserSession,
} from 'src/lib/common';
import { requestDevice } from 'src/lib/auth/device-auth';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { SyncService } from './sync.service';
import { SyncCommandsDto, SyncCommandsResponseDto } from './dto';

/**
 * Offline sync (OFF-03a, offline-write-brief §3.6, BE-OFF-03): a shared till
 * replays its signed command log here, in batches of up to 50.
 *
 * Throttled per **device**, not per IP: every till in a restaurant shares one
 * NAT address, and a till draining a 4-hour backlog (~1 200 commands, 24
 * batches) must not trip the per-IP tiers that other tills also count
 * against. The global per-IP throttler is skipped on this route; the device
 * budget (5 a second, 120 a minute) bounds it, keyed on the verified device.
 *
 * HTTP 200 with a result per command; batch-level refusals only: 401 (no
 * session, or a revoked device's signature), 403 for a device that may not
 * upload, 400 for a malformed batch, 429 over the device budget.
 */
@UseInterceptors(GuestContactInterceptor)
@Controller('business/:businessId/sync')
@SkipIpThrottle()
export class SyncController {
  constructor(private readonly sync: SyncService) {}

  @Post('commands')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'private, no-store')
  @BusinessRoles(
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  @RequireBusinessFeature('pos')
  @ActorThrottle({
    scope: 'offline-sync',
    by: 'device',
    limits: {
      burst: { ttl: 1_000, limit: 5 },
      sustained: { ttl: 60_000, limit: 120 },
    },
  })
  @ApiBody({ type: SyncCommandsDto })
  @ApiOkResponse({ type: SyncCommandsResponseDto })
  commands(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<SyncCommandsResponseDto> {
    const ua = req.headers['user-agent'];
    // The raw body, not a transformed DTO: each command's capture signature
    // covers its exact canonical bytes.
    return this.sync.syncCommands(
      businessId,
      req.body as unknown,
      session,
      requestDevice(req),
      (req as { businessUser?: { role?: string | null } }).businessUser,
      {
        ipAddress: req.ip,
        userAgent: typeof ua === 'string' ? ua.slice(0, 500) : undefined,
        appVersion: req.headers[APP_VERSION_HEADER],
      },
    );
  }
}
