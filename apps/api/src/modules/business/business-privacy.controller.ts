import { Controller, Get, Param } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AllowAnonymous } from 'src/lib/common';
import { BusinessPrivacyService } from './business-privacy.service';
import { GuestPrivacyResponseDto } from './dto/guest-privacy.dto';

/** Public, read-only: the guest notice page's data (compliance PR-5). */
@Controller('public/business')
export class BusinessPrivacyController {
  constructor(private readonly privacy: BusinessPrivacyService) {}

  @Get(':slug/privacy')
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 2000, limit: 5 },
    medium: { ttl: 60000, limit: 30 },
  })
  @ApiOkResponse({ type: GuestPrivacyResponseDto })
  async guestNotice(
    @Param('slug') slug: string,
  ): Promise<GuestPrivacyResponseDto> {
    return this.privacy.guestNotice(slug.slice(0, 120));
  }
}
