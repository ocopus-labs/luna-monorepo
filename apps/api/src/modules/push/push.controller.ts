import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Req,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Session, type UserSession } from 'src/lib/common';
import { requestDevice } from 'src/lib/auth/device-auth';
import { PushService } from './push.service';
import {
  PushConfigResponseDto,
  PushDeviceDto,
  PushTestResponseDto,
  RemovePushAddressDto,
  RenamePushSubscriptionDto,
  UpsertPushSubscriptionDto,
} from './dto';

/** A support (impersonation) session never takes over the target's alerts (pwa-brief §6.9). */
function refuseImpersonation(session: UserSession): void {
  if (session.session?.impersonatedBy) {
    throw new ForbiddenException({
      code: 'FORBIDDEN',
      message: 'Alerts can’t be turned on during a support session.',
    });
  }
}

/**
 * This user's alert subscriptions (pwa-brief §6.5 PUSH-02, native-apps-brief
 * §6.2/§6.6): a browser (`webpush`) or the Android/iOS app (`fcm`/`apns`).
 * Session-scoped, no business: every query filters by the session's user.
 * Never returns an endpoint, token or key.
 */
@Controller('push')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class PushController {
  constructor(private readonly push: PushService) {}

  /** Whether push works on this server, per channel, and the VAPID key. */
  @Get('config')
  @ApiOkResponse({ type: PushConfigResponseDto })
  config(): PushConfigResponseDto {
    return this.push.config();
  }

  /**
   * Register or refresh this device. Upsert by address; an address another
   * user had moves to the caller (their business rows are dropped). Max 10
   * per user (the least recently reached is evicted). A native subscription
   * is linked to the TAURI-03 device that signed the request.
   */
  @Put('subscriptions')
  @Throttle({ medium: { ttl: 60_000, limit: 10 } })
  @ApiOkResponse({ type: PushDeviceDto })
  async upsert(
    @Body() dto: UpsertPushSubscriptionDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<PushDeviceDto> {
    refuseImpersonation(session);
    return this.push.upsert(
      session.user.id,
      dto,
      requestDevice(req)?.id ?? null,
    );
  }

  @Get('subscriptions')
  @ApiOkResponse({ type: [PushDeviceDto] })
  list(@Session() session: UserSession): Promise<PushDeviceDto[]> {
    return this.push.list(session.user.id);
  }

  @Patch('subscriptions/:id')
  @ApiOkResponse({ type: PushDeviceDto })
  rename(
    @Param('id') id: string,
    @Body() dto: RenamePushSubscriptionDto,
    @Session() session: UserSession,
  ): Promise<PushDeviceDto> {
    return this.push.rename(session.user.id, id, dto.deviceLabel);
  }

  /** "Remove device", and the first step of sign-out. */
  @Delete('subscriptions/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @Param('id') id: string,
    @Session() session: UserSession,
  ): Promise<void> {
    await this.push.remove(session.user.id, id);
  }

  /** Sign-out when the client has the endpoint or token but lost the id. */
  @Delete('subscriptions')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeByAddress(
    @Body() dto: RemovePushAddressDto,
    @Session() session: UserSession,
  ): Promise<void> {
    await this.push.removeByAddress(session.user.id, dto);
  }

  /** "Test alert. Alerts are working on this device." No business data. */
  @Post('subscriptions/:id/test')
  @HttpCode(HttpStatus.OK)
  @Throttle({ medium: { ttl: 60_000, limit: 3 } })
  @ApiOkResponse({ type: PushTestResponseDto })
  test(
    @Param('id') id: string,
    @Session() session: UserSession,
  ): Promise<PushTestResponseDto> {
    return this.push.test(session.user.id, id);
  }
}
