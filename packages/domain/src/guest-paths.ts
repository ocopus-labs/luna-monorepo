/**
 * The guest host's path words (consumer-pages-plan v2 §5.3): which first
 * segments are never a business slug, which second segments are pages of a
 * business rather than a table, and so which business slugs and table
 * numbers can't be handed out.
 *
 * One list, read by the web's guest URL scheme (`apps/web/src/lib/hosts.ts`)
 * and by the API when it names a business or a table, so the two never
 * drift. Pure and browser-safe.
 */

/**
 * First path segments the guest host keeps for itself: the guest routes'
 * own prefixes (today's and the customer app's), the public pages it also
 * serves, and SvelteKit's assets. `/<one of these>` is never a business.
 */
export const GUEST_RESERVED_SEGMENTS = [
  // Short links and trackers.
  't',
  'track',
  'b',
  'r',
  'w',
  // RX-69: a customer's statement link (`/s/<token>`).
  's',
  // RX-70: an estimate's link (`/e/<token>`).
  'e',
  // The app's own guest route prefixes.
  'order',
  'order-online',
  'booking',
  'rider',
  'waitlist',
  'statement',
  'estimate',
  // The customer app (hub at `/`, one account for every business).
  'hub',
  'account',
  // Public pages the guest host serves.
  'privacy',
  'maintenance',
  'credits',
  // Plumbing.
  'api',
  '_app',
] as const;
export type GuestReservedSegment = (typeof GUEST_RESERVED_SEGMENTS)[number];

/**
 * Second segments that are a page of a business (`/<slug>/<page>`), not a
 * table. `i` takes one more segment (`/<slug>/i/<itemId>`, the dish page).
 * A table numbered with one of these keeps the long `/order/<slug>/<table>`
 * form, and new tables can't take them (`TABLE_NUMBER_RESERVED`).
 */
export const GUEST_BUSINESS_PAGES = [
  'checkout',
  'account',
  'home',
  'order',
  'menu',
  'reviews',
  'book',
  'cart',
  'i',
] as const;
export type GuestBusinessPage = (typeof GUEST_BUSINESS_PAGES)[number];

/**
 * Business slugs never handed out (`SLUG_RESERVED`): every reserved segment,
 * plus words a guest would read as Luna's own page. Slugs are generated from
 * the business name, so a name like "Account" becomes `account-1`.
 */
export const RESERVED_BUSINESS_SLUGS: readonly string[] = [
  ...GUEST_RESERVED_SEGMENTS,
  'help',
  'login',
  'signin',
  'app',
  'admin',
  'luna',
  'support',
  'static',
];

const RESERVED_SLUG_SET = new Set(RESERVED_BUSINESS_SLUGS);
const PAGE_SET = new Set<string>(GUEST_BUSINESS_PAGES);

/** True when `slug` can't be a business slug (case-insensitive, trimmed). */
export function isReservedBusinessSlug(slug: string): boolean {
  return RESERVED_SLUG_SET.has(slug.trim().toLowerCase());
}

/**
 * True when a table number would read as a business page in a guest URL
 * (`/<slug>/menu`). Case-insensitive, so "Menu" is refused too: guests type
 * and share links in any case.
 */
export function isReservedTableNumber(tableNumber: string): boolean {
  return PAGE_SET.has(tableNumber.trim().toLowerCase());
}
