import type { GuestDayHours, StoreHome } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import { cloudImageSrc } from '$lib/media/image';

/**
 * Share previews and search data for the business pages (CX2, plan §4.5,
 * §7.3): what WhatsApp, Facebook and search engines show. Only what the
 * owner chose to publish, and never a rating (no self-serving review stars:
 * Google ignores them on a business's own pages, and the plan rules them out).
 */

/** One line of owner text for a description (whitespace folded, ≤ 200). */
export function shareText(text: string | null | undefined, max = 200): string {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/** The business's title, description and image for its home and ordering page. */
export function businessShare(home: StoreHome): {
  description: string;
  image: string | null;
  largeImage: boolean;
} {
  const sf = home.storefront;
  const about = sf.configured ? shareText(sf.about) : '';
  const cover = sf.cover ? cloudImageSrc(sf.cover.url, 'og') : null;
  return {
    description: about || m.store_share_description({ name: home.business.name }),
    image: cover ?? (home.business.logo ? cloudImageSrc(home.business.logo, 'logo') : null),
    largeImage: !!cover,
  };
}

const SCHEMA_TYPE: Readonly<Record<string, string>> = {
  restaurant: 'Restaurant',
  cafe: 'CafeOrCoffeeShop',
  bar: 'BarOrPub',
  food_truck: 'FoodEstablishment',
  bakery: 'Bakery',
};

const DAY_URL: Readonly<Record<GuestDayHours['day'], string>> = {
  Monday: 'https://schema.org/Monday',
  Tuesday: 'https://schema.org/Tuesday',
  Wednesday: 'https://schema.org/Wednesday',
  Thursday: 'https://schema.org/Thursday',
  Friday: 'https://schema.org/Friday',
  Saturday: 'https://schema.org/Saturday',
  Sunday: 'https://schema.org/Sunday',
};

/**
 * schema.org `LocalBusiness` (a `Restaurant` for a restaurant) for the home:
 * name, link, menu link, image, and only the address, pin, phone and hours
 * the owner shows. No `aggregateRating`, ever.
 */
export function businessJsonLd(
  home: StoreHome,
  links: { readonly url: string; readonly menu: string },
): Record<string, unknown> {
  const sf = home.storefront;
  const c = sf.configured ? sf.contact : {};
  const share = businessShare(home);
  const hours = sf.showHours || !sf.configured ? home.hours : null;
  return {
    '@context': 'https://schema.org',
    '@type': SCHEMA_TYPE[home.business.type] ?? 'LocalBusiness',
    name: home.business.name,
    url: links.url,
    hasMenu: links.menu,
    ...(share.image && { image: share.image }),
    ...(sf.configured && sf.about && { description: shareText(sf.about, 300) }),
    ...(c.address && { address: c.address }),
    ...(c.map && { geo: { '@type': 'GeoCoordinates', latitude: c.map.lat, longitude: c.map.lng } }),
    ...(c.phone && { telephone: c.phone }),
    ...(hours && {
      openingHoursSpecification: hours
        .filter((d) => d.open && d.close)
        .map((d) => ({
          '@type': 'OpeningHoursSpecification',
          dayOfWeek: DAY_URL[d.day],
          opens: d.open,
          closes: d.close,
        })),
    }),
    ...(sf.social.length > 0 && { sameAs: sf.social.map((s) => s.url) }),
  };
}
