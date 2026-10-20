import { Controller, Get, Param } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  AllowAnonymous,
  GUEST_THROTTLE,
  guestDeviceTracker,
} from 'src/lib/common';
import { GuestHomeResponseDto } from './dto/guest-storefront.dto';
import { GuestStorefrontService } from './guest-storefront.service';

/** One throttle bucket per guest device at a business (QA P0-2). */
const perGuest = guestDeviceTracker('slug');

/** Per guest device, with a per-IP ceiling (`GUEST_THROTTLE`), like the menu reads. */
const GUEST_READ = {
  short: {
    ttl: GUEST_THROTTLE.readBurst.ttl,
    limit: GUEST_THROTTLE.readBurst.limit,
    getTracker: perGuest,
  },
  medium: {
    ttl: GUEST_THROTTLE.readPerMinute.ttl,
    limit: GUEST_THROTTLE.readPerMinute.limit,
  },
};

/**
 * The guest host's business pages that work without online ordering
 * (consumer-pages-plan v2 §4, CX1): home, browse menu and the dish page.
 * Public and read-only; under `public/`, so the guest host's API proxy
 * already forwards them. Slugs and ids are clipped before any lookup.
 */
@Controller('public/business')
export class GuestStorefrontController {
  constructor(private readonly guest: GuestStorefrontService) {}

  @Get(':slug/home')
  @AllowAnonymous()
  @Throttle(GUEST_READ)
  @ApiOkResponse({ type: GuestHomeResponseDto })
  home(@Param('slug') slug: string): Promise<GuestHomeResponseDto> {
    return this.guest.home(slug.slice(0, 120));
  }

  @Get(':slug/menu')
  @AllowAnonymous()
  @Throttle(GUEST_READ)
  menu(@Param('slug') slug: string) {
    return this.guest.menu(slug.slice(0, 120));
  }

  @Get(':slug/item/:itemId')
  @AllowAnonymous()
  @Throttle(GUEST_READ)
  item(@Param('slug') slug: string, @Param('itemId') itemId: string) {
    return this.guest.item(slug.slice(0, 120), itemId);
  }
}
