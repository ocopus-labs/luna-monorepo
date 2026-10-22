import { PublicStorefrontThemeOnlyDto } from 'src/modules/storefront/dto';

/**
 * `GET /public/business/:slug/privacy` (compliance PR-5): what the guest
 * notice page Luna hosts for a restaurant shows. Only what the restaurant
 * publishes: its name, town, the privacy contact the owner set and its own
 * notice link. No staff or guest data.
 */
export class GuestPrivacyContactDto {
  email: string | null;
  phone: string | null;
}

export class GuestPrivacyBusinessDto {
  name: string;
  slug: string;
  /** "City, State" when the address has them; null otherwise. */
  locality: string | null;
}

export class GuestPrivacyResponseDto {
  business: GuestPrivacyBusinessDto;
  contact: GuestPrivacyContactDto;
  /** The restaurant's own privacy notice (https), when it has one. */
  noticeUrl: string | null;
  /**
   * Where this restaurant collects guest details through the service:
   * `qr`, `online`, `reservation`, `waitlist`, `loyalty`, `campaigns`, and
   * (notice 1.2, CX8) `reviews`, `delivery`.
   */
  uses: string[];
  /** `GUEST_NOTICE_VERSION`. */
  noticeVersion: string;
  /** The restaurant's guest page theme (Settings › Guest pages, GC1). */
  storefront: PublicStorefrontThemeOnlyDto;
}
