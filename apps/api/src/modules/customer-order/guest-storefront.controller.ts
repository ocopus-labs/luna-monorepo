import { Controller, Get, Param } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AllowAnonymous, GUEST_READ_THROTTLE } from 'src/lib/common';
import {
  GuestHomeResponseDto,
  GuestOutletsResponseDto,
} from './dto/guest-storefront.dto';
import { GuestStorefrontService } from './guest-storefront.service';

/**
 * Per guest device, per IP + business, per IP (`GUEST_THROTTLE`, QA-7), like
 * the menu reads.
 */
const GUEST_READ = GUEST_READ_THROTTLE;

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

  /** MAP-4: the brand's outlets for "Outlets near you" (public parts only). */
  @Get(':slug/outlets')
  @AllowAnonymous()
  @Throttle(GUEST_READ)
  @ApiOkResponse({ type: GuestOutletsResponseDto })
  outlets(@Param('slug') slug: string): Promise<GuestOutletsResponseDto> {
    return this.guest.outlets(slug.slice(0, 120));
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
