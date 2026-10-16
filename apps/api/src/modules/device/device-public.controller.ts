import { ApiOkResponse } from '@nestjs/swagger';
import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Req,
  UnauthorizedException,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { AllowAnonymous, Session, type UserSession } from 'src/lib/common';
import { requestDevice } from 'src/lib/auth/device-auth';
import { DeviceService } from './device.service';
import { auditContext } from './device.controller';
import {
  DeviceDto,
  DeviceHeartbeatDto,
  DeviceHeartbeatResponseDto,
  PersonalDeviceListResponseDto,
  RegisterDeviceDto,
  RegisterDeviceResponseDto,
  SetOwnDeviceModeDto,
} from './dto';

/**
 * What the app itself calls (BE-TAURI-03): redeem a pairing code, and the
 * heartbeat. Neither needs a session: registration is authorised by the
 * code plus a signature by the key being registered; the heartbeat by the
 * device's own signature (checked by the device middleware before this).
 */
@Controller('devices')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class DevicePublicController {
  constructor(private readonly devices: DeviceService) {}

  /**
   * Pair this device with a code from Settings › Devices. 400
   * `PAIRING_CODE_INVALID` for a wrong, expired or used code (one answer).
   * Tight per-address limit: the code space is 31^8, codes live 10 minutes.
   */
  @Post('register')
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 1000, limit: 2 },
    medium: { ttl: 10_000, limit: 5 },
    long: { ttl: 60_000, limit: 10 },
  })
  @ApiOkResponse({ type: RegisterDeviceResponseDto })
  register(@Body() dto: RegisterDeviceDto, @Req() req: Request) {
    return this.devices.register(dto, auditContext(req));
  }

  /**
   * "I'm alive": last seen and app version. A removed device gets 401
   * `DEVICE_REVOKED` (with `details.wipe`) from the middleware instead.
   */
  @Post(':deviceId/heartbeat')
  @HttpCode(HttpStatus.OK)
  @AllowAnonymous()
  @ApiOkResponse({ type: DeviceHeartbeatResponseDto })
  heartbeat(
    @Param('deviceId') deviceId: string,
    @Body() dto: DeviceHeartbeatDto,
    @Req() req: Request,
  ) {
    const device = requestDevice(req);
    if (!device) {
      throw new UnauthorizedException({
        code: 'DEVICE_SIGNATURE_INVALID',
        message: 'Sign the heartbeat with the device key.',
      });
    }
    if (device.id !== deviceId) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'A device can only report for itself.',
      });
    }
    return this.devices.heartbeat(
      device,
      dto.appVersion,
      dto.outboxPending,
      undefined,
      dto.hub,
    );
  }

  /**
   * What this shared device opens as (NAT-04): the app's own device settings
   * and the mode step right after pairing, before anyone has signed in. The
   * device's signature is the credential, like the heartbeat. A mode only
   * picks the start screen and the nav order; what anyone may do on the
   * device still comes from their own role, so no session is needed.
   * Audited. A personal device has no server mode (404 `DEVICE_NOT_FOUND`).
   */
  @Put(':deviceId/mode')
  @AllowAnonymous()
  // Per address, and every device in a restaurant shares one: room for a
  // manager setting up a handful of devices in one sitting.
  @Throttle({ medium: { ttl: 60_000, limit: 30 } })
  @ApiOkResponse({ type: DeviceHeartbeatResponseDto })
  setOwnMode(
    @Param('deviceId') deviceId: string,
    @Body() dto: SetOwnDeviceModeDto,
    @Req() req: Request,
  ) {
    const device = requestDevice(req);
    if (!device) {
      throw new UnauthorizedException({
        code: 'DEVICE_SIGNATURE_INVALID',
        message: 'Sign the request with the device key.',
      });
    }
    if (device.id !== deviceId) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'A device can only change itself.',
      });
    }
    return this.devices.setOwnMode(device, dto.mode, auditContext(req));
  }
}

/**
 * The caller's own phones (`kind: personal`, native-apps-brief §4.3): they
 * enrol on sign-in and belong to the user, not to a business, so this is
 * account-scoped and every query filters by the session's user id.
 */
@Controller('account/devices')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class AccountDeviceController {
  constructor(private readonly devices: DeviceService) {}

  @Get()
  @ApiOkResponse({ type: PersonalDeviceListResponseDto })
  list(@Session() session: UserSession) {
    return this.devices.listPersonal(session.user.id);
  }

  /** Remove one: signs it out everywhere and drops its live connection. */
  @Delete(':deviceId')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: DeviceDto })
  revoke(
    @Param('deviceId') deviceId: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.devices.revokePersonal(
      session.user.id,
      deviceId,
      auditContext(req),
    );
  }
}
