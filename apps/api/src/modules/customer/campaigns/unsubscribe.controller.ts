import { Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiOkResponse } from '@nestjs/swagger';
import { AllowAnonymous, resolveClientIp } from 'src/lib/common';
import { UnsubscribeService } from './unsubscribe.service';
import { UnsubscribeResultDto, UnsubscribeViewDto } from './dto';

/**
 * `/api/v1/public/unsubscribe/:token` (customers-brief §5.8): anonymous,
 * throttled 10/min per IP. GET only reads; POST unsubscribes and is also the
 * RFC 8058 `List-Unsubscribe-Post` one-click target (the mail client posts
 * `List-Unsubscribe=One-Click`; the body is not needed).
 */
@Controller('public/unsubscribe')
export class UnsubscribeController {
  constructor(private readonly service: UnsubscribeService) {}

  @Get(':token')
  @AllowAnonymous()
  @Throttle({ medium: { ttl: 60_000, limit: 10 } })
  @ApiOkResponse({ type: UnsubscribeViewDto })
  view(@Param('token') token: string) {
    return this.service.view(token);
  }

  @Post(':token')
  @AllowAnonymous()
  @HttpCode(200)
  @Throttle({ medium: { ttl: 60_000, limit: 10 } })
  @ApiOkResponse({ type: UnsubscribeResultDto })
  unsubscribe(@Param('token') token: string, @Req() req: any) {
    return this.service.unsubscribe(token, {
      ip: resolveClientIp(req),
      userAgent: req.headers?.['user-agent'] ?? null,
    });
  }
}
