import { ApiProperty } from '@nestjs/swagger';
import {
  BUSINESS_PALETTES,
  STOREFRONT_HOME_ACTIONS,
  type BusinessPalette,
  type StorefrontHomeAction,
} from '@ocopus/domain';

/*
 * `GET public/business/:slug/home` (consumer-pages-plan v2, CX1). The
 * business, store and home parts are typed here; `storefront` is the same
 * public slice the online config carries (client-core parses it with
 * `parsePublicStorefront`), and `businessHours` the stored weekly hours.
 */

export class GuestHomeBusinessDto {
  id: string;
  name: string;
  slug: string;
  type: string;
  @ApiProperty({ type: String, nullable: true })
  logo: string | null;
  @ApiProperty({ type: String, nullable: true })
  description: string | null;
  currency: string;
  /** IANA zone of the outlet. */
  timezone: string;
  @ApiProperty({ enum: BUSINESS_PALETTES })
  palette: BusinessPalette;
}

/** Open / closed / opens-at, computed on the outlet's clock. */
export class GuestHomeStoreDto {
  isOpen: boolean;
  @ApiProperty({ type: String, nullable: true })
  nextOpenAt: string | null;
  @ApiProperty({ type: String, nullable: true })
  closesAt: string | null;
  hoursConfigured: boolean;
}

/** What the business takes online, enough for the home to offer it. */
export class GuestHomeOrderingDto {
  enabled: boolean;
  acceptsDelivery: boolean;
  acceptsTakeaway: boolean;
}

export class GuestHomeViewDto {
  /** What `/<slug>` opens now: the ordering page, or this home. */
  @ApiProperty({ enum: ['home', 'order'] })
  landing: 'home' | 'order';
  /** The home's actions in page order: available and not hidden by the owner. */
  @ApiProperty({ enum: STOREFRONT_HOME_ACTIONS, isArray: true })
  actions: StorefrontHomeAction[];
}

export class GuestHomeReviewSummaryDto {
  /** Average stars of public, not hidden visit reviews; null with none. */
  average: number | null;
  count: number;
}

export class GuestHomeReviewsDto {
  /** Verified visit reviews are public (`/<slug>/reviews`). */
  public: boolean;
  /** Dish ratings show on the menu (only when `public`). */
  dishRatings: boolean;
  /** The rating line (CX8); null unless `public`. */
  summary: GuestHomeReviewSummaryDto | null;
}

/** The brand an outlet belongs to (MAP-4), only while the brand is live. */
export class GuestBrandDto {
  name: string;
}

export class GuestOutletPinDto {
  lat: number;
  lng: number;
}

/** One outlet of the brand, as its own guest page shows it (MAP-4). */
export class GuestOutletDto {
  slug: string;
  name: string;
  /** Its city, when its owner shows the address on guest pages. */
  @ApiProperty({ type: String, nullable: true })
  city: string | null;
  /** Its pin, when its owner shows the map on guest pages. */
  @ApiProperty({ type: GuestOutletPinDto, nullable: true })
  pin: GuestOutletPinDto | null;
  /** The outlet whose page asked. */
  current: boolean;
}

/** `GET public/business/:slug/outlets`: empty unless the business is a brand outlet. */
export class GuestOutletsResponseDto {
  @ApiProperty({ type: GuestBrandDto, nullable: true })
  brand: GuestBrandDto | null;
  @ApiProperty({ type: GuestOutletDto, isArray: true })
  outlets: GuestOutletDto[];
}

export class GuestHomeResponseDto {
  business: GuestHomeBusinessDto;
  store: GuestHomeStoreDto;
  ordering: GuestHomeOrderingDto;
  home: GuestHomeViewDto;
  reviews: GuestHomeReviewsDto;
  /** Weekly hours for the info block; null when hidden or never set. */
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  businessHours: Record<string, unknown> | null;
  /** The public guest page slice (theme, cover, announcement, contact, links, …). */
  @ApiProperty({ type: 'object', additionalProperties: true })
  storefront: Record<string, unknown>;
  /** MAP-4: the brand, when this is one of its outlets (then `outlets` lists them). */
  @ApiProperty({ type: GuestBrandDto, nullable: true })
  brand: GuestBrandDto | null;
}
