import { ApiOkResponse } from '@nestjs/swagger';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { BusinessRoles, Session, type UserSession } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { DeviceService, type DeviceAuditContext } from './device.service';
import {
  CreatePairingCodeDto,
  DeviceDto,
  DeviceListResponseDto,
  PairingCodeResponseDto,
  PairingCodeStatusResponseDto,
  RevokeDeviceQueryDto,
  UpdateDeviceDto,
} from './dto';

/** Device management: MANAGER+ (TAURI-03). Staff and accountants never. */
const MANAGERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;

export function auditContext(req: Request): DeviceAuditContext {
  const ua = req.headers['user-agent'];
  return {
    ipAddress: req.ip ?? null,
    userAgent: typeof ua === 'string' ? ua.slice(0, 500) : null,
  };
}

/**
 * Settings › Devices (tauri-offline-brief §5.1 BE-TAURI-03): pair a till,
 * kitchen screen or waiter phone with a 10-minute code, list, rename, change
 * what it opens as, and revoke (optionally asking it to wipe). Not gated on a
 * feature: every business can run the apps.
 */
@Controller('business/:businessId/devices')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class DeviceController {
  constructor(private readonly devices: DeviceService) {}

  /** Paired devices: active first, then revoked in the last 30 days. */
  @Get()
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: DeviceListResponseDto })
  list(@Param('businessId') businessId: string) {
    return this.devices.list(businessId);
  }

  /**
   * A pairing code (10 minutes, single use; 429 `PAIRING_CODE_LIMIT` with 5
   * waiting). The code is in this response only.
   */
  @Post('pair')
  @BusinessRoles(...MANAGERS)
  @Throttle({ medium: { ttl: 60_000, limit: 10 } })
  @ApiOkResponse({ type: PairingCodeResponseDto })
  createPairingCode(
    @Param('businessId') businessId: string,
    @Body() dto: CreatePairingCodeDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.devices.createPairingCode(
      businessId,
      session.user.id,
      dto,
      auditContext(req),
    );
  }

  /** Whether the code was used yet (the pair dialog polls it). */
  @Get('pair/:codeId')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: PairingCodeStatusResponseDto })
  pairingStatus(
    @Param('businessId') businessId: string,
    @Param('codeId') codeId: string,
  ) {
    return this.devices.pairingStatus(businessId, codeId);
  }

  /** Rename, or change what it opens as. */
  @Patch(':deviceId')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: DeviceDto })
  update(
    @Param('businessId') businessId: string,
    @Param('deviceId') deviceId: string,
    @Body() dto: UpdateDeviceDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.devices.update(
      businessId,
      deviceId,
      session.user.id,
      dto,
      auditContext(req),
    );
  }

  /**
   * Revoke: everyone on it is signed out and its live connection drops at
   * once; `?wipe=true` also asks it to delete its local data (after syncing).
   */
  @Delete(':deviceId')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: DeviceDto })
  revoke(
    @Param('businessId') businessId: string,
    @Param('deviceId') deviceId: string,
    @Query() query: RevokeDeviceQueryDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.devices.revoke(
      businessId,
      deviceId,
      session.user.id,
      query.wipe === true,
      auditContext(req),
    );
  }
}
