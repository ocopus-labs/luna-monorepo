import type { IconName } from '@ocopus/ui';
import { m } from '@ocopus/i18n/messages';

/**
 * The account's sub-pages (CX3, consumer-pages-plan v2 §5.1/§5.6), in order:
 * a list of rows on phones, a left rail from 768 px. Reviews joined with
 * CX9, table bookings with CX12. Labels are message functions (called at render).
 */
export interface AccountSection {
  readonly id: 'profile' | 'orders' | 'bookings' | 'reviews' | 'addresses' | 'rewards' | 'notifications' | 'privacy';
  /** The route path (already short: `/account/*` is the same on every host). */
  readonly path: string;
  readonly icon: IconName;
  readonly label: () => string;
  readonly hint: () => string;
}

export const ACCOUNT_SECTIONS: readonly AccountSection[] = [
  { id: 'profile', path: '/account', icon: 'profile', label: m.store_account_profile, hint: m.store_acct_profile_hint },
  { id: 'orders', path: '/account/orders', icon: 'receipts', label: m.store_account_orders, hint: m.store_acct_orders_hint },
  { id: 'bookings', path: '/account/bookings', icon: 'reservations', label: m.store_acct_bookings, hint: m.store_acct_bookings_hint },
  { id: 'reviews', path: '/account/reviews', icon: 'reviews', label: m.store_acct_reviews, hint: m.store_acct_reviews_hint },
  { id: 'addresses', path: '/account/addresses', icon: 'map-point', label: m.store_account_addresses, hint: m.store_acct_addresses_hint },
  { id: 'rewards', path: '/account/rewards', icon: 'loyalty', label: m.store_acct_rewards, hint: m.store_acct_rewards_hint },
  { id: 'notifications', path: '/account/notifications', icon: 'notifications', label: m.store_acct_notifications, hint: m.store_acct_notifications_hint },
  { id: 'privacy', path: '/account/privacy', icon: 'privacy', label: m.store_account_privacy, hint: m.store_acct_privacy_hint },
];

/** The section a route path belongs to (`/account/orders?x` → orders). */
export function sectionOf(pathname: string): AccountSection {
  return (
    ACCOUNT_SECTIONS.find((s) => s.path !== '/account' && pathname.startsWith(s.path)) ??
    ACCOUNT_SECTIONS[0]!
  );
}
