import { ApiOkResponse } from '@nestjs/swagger';
import { CLIENT_HEADER } from '@ocopus/domain';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { AllowAnonymous, Session, type UserSession } from 'src/lib/common';
import { requestDevice } from 'src/lib/auth/device-auth';
import {
  OfflineGrantService,
  type OfflineAuditContext,
} from './offline-grant.service';
import {
  DevicePinUserRemovedResponseDto,
  DevicePinUserResponseDto,
  OfflineGrantKeysResponseDto,
  OfflineGrantRequestDto,
  OfflineGrantResponseDto,
} from './dto';

export function offlineAuditContext(req: Request): OfflineAuditContext {
  const ua = req.headers['user-agent'];
  return {
    ipAddress: req.ip ?? null,
    userAgent: typeof ua === 'string' ? ua.slice(0, 500) : null,
  };
}

/**
 * What the app on a shared device calls for offline mode (OFF-02b,
 * BE-TAURI-04). Grant and PIN routes need both the device signature (the
 * device middleware verified it and refused a revoked device) and the
 * bearer session of the person signed in on that device. Every till in a
 * restaurant shares one address, so the limits leave room for a handful of
 * devices refreshing together.
 */
@Controller('devices')
export class OfflineGrantController {
  constructor(private readonly grants: OfflineGrantService) {}

  /**
   * The public keys grants are signed with (active first, then the next and
   * retiring ones during a rotation). Public: no secrets, cacheable.
   */
  @Get('grant-keys')
  @AllowAnonymous()
  @Header('Cache-Control', 'public, max-age=3600')
  @ApiOkResponse({ type: OfflineGrantKeysResponseDto })
  keys(): OfflineGrantKeysResponseDto {
    return this.grants.publishedKeys();
  }

  /**
   * A fresh signed grant for this device (sliding: the app asks on every
   * online start and hourly). A shared device sends no body. A personal
   * device (OFF-04b) of an owner or manager, in a native app build, names
   * the business (`{ businessId }`); its grant lists only that person.
   * 403 `OFFLINE_GRANT_DEVICE_INELIGIBLE` (someone else's device, a browser,
   * no business named), 401 `DEVICE_REVOKED` on a removed one, 403
   * `BUSINESS_ACCESS_DENIED`, `BUSINESS_SUSPENDED`, `OFFLINE_GRANT_DISABLED`,
   * `OFFLINE_ROLE_INELIGIBLE` (STAFF on their own device); 503
   * `OFFLINE_GRANT_UNAVAILABLE` without a signing key.
   */
  @Post(':deviceId/offline-grant')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'private, no-store')
  @Throttle({ medium: { ttl: 60_000, limit: 60 } })
  @ApiOkResponse({ type: OfflineGrantResponseDto })
  issue(
    @Param('deviceId') deviceId: string,
    @Session() session: UserSession,
    @Req() req: Request,
    @Body() body: OfflineGrantRequestDto,
  ): Promise<OfflineGrantResponseDto> {
    const client = req.headers[CLIENT_HEADER];
    return this.grants.issue(
      deviceId,
      requestDevice(req),
      session,
      new Date(),
      {
        businessId: body?.businessId ?? null,
        client: typeof client === 'string' ? client : null,
      },
    );
  }

  /** "I set a device PIN here" (the PIN never leaves the device). */
  @Put(':deviceId/pin-users/me')
  @Throttle({ medium: { ttl: 60_000, limit: 30 } })
  @ApiOkResponse({ type: DevicePinUserResponseDto })
  registerPin(
    @Param('deviceId') deviceId: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<DevicePinUserResponseDto> {
    return this.grants.registerPin(
      deviceId,
      requestDevice(req),
      session,
      offlineAuditContext(req),
    );
  }

  /** "I removed my device PIN here" (sign-out, or the user's choice). */
  @Delete(':deviceId/pin-users/me')
  @HttpCode(HttpStatus.OK)
  @Throttle({ medium: { ttl: 60_000, limit: 30 } })
  @ApiOkResponse({ type: DevicePinUserRemovedResponseDto })
  removePin(
    @Param('deviceId') deviceId: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<DevicePinUserRemovedResponseDto> {
    return this.grants.removePin(
      deviceId,
      requestDevice(req),
      session,
      offlineAuditContext(req),
    );
  }
}
