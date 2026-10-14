import { ApiOkResponse } from '@nestjs/swagger';
import {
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
   * online start and hourly). 403 `OFFLINE_GRANT_DEVICE_INELIGIBLE` on a
   * personal device, 401 `DEVICE_REVOKED` on a removed one, 403
   * `BUSINESS_SUSPENDED`, `OFFLINE_GRANT_DISABLED`, `OFFLINE_ROLE_INELIGIBLE`;
   * 503 `OFFLINE_GRANT_UNAVAILABLE` without a signing key.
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
  ): Promise<OfflineGrantResponseDto> {
    return this.grants.issue(deviceId, requestDevice(req), session);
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
