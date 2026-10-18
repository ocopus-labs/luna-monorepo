import {
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiOkResponse } from '@nestjs/swagger';
import { AllowAnonymous } from 'src/lib/common';
import { QrService } from './qr.service';
import { ShortLinkTargetDto } from './dto';

/**
 * `/api/v1/public/qr/:code` (PR D1, domains-plan §3.2): the short link
 * resolver behind `<GUEST_ORIGIN>/t/<code>`. Anonymous; throttled per client
 * IP so codes can't be walked (the web server forwards the guest's address).
 * The code is read case-insensitively with Crockford's confusables (O = 0,
 * I = L = 1, dashes ignored). Every miss is the same 404.
 */
@Controller('public/qr')
export class PublicQrController {
  constructor(private readonly qrService: QrService) {}

  @Get(':code')
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 1_000, limit: 10 },
    long: { ttl: 60_000, limit: 60 },
  })
  @Header('cache-control', 'no-store')
  @ApiOkResponse({ type: ShortLinkTargetDto })
  async resolve(@Param('code') code: string): Promise<ShortLinkTargetDto> {
    const target = await this.qrService.resolveShortCode(code);
    if (!target) {
      throw new NotFoundException({
        code: 'QR_CODE_NOT_FOUND',
        message: 'This QR code isn’t in use. Ask the staff for help.',
      });
    }
    return target;
  }
}
