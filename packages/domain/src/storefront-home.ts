/**
 * The business home on the guest host (consumer-pages-plan v2 §4.1–§4.3,
 * CX1): what `/<slug>` opens and which actions the home offers. Pure; the
 * API's `GET public/business/:slug/home` and the web home both use it.
 */

import type { StorefrontHome, StorefrontHomeAction, StorefrontHomeLanding } from './storefront';
import { STOREFRONT_HOME_ACTIONS } from './storefront';

/**
 * Product defaults for the customer app (user brief 2026-10-21, the plan's
 * open questions §20). One constant each, so the user can change any of them
 * later. CX1 reads the first block through `DEFAULT_STOREFRONT_SETTINGS`
 * (landing `auto`, public reviews off); the rest are read by the PR that
 * builds the feature, named beside each.
 */
export const CONSUMER_APP_POLICY = {
  /** Q1: the guest hub lists only your own places and orders; no Luna-wide discovery (not a marketplace). CX3. */
  hubDiscovery: false,
  /** Q4: owners and managers hide a review with a listed reason, no pre-approval; a platform admin can restore. CX8. */
  reviewHideNeedsApproval: false,
  /** Q5: a table booking needs a verified phone (OTP). CX11. */
  bookingNeedsVerifiedPhone: true,
  /** Q6: guest appointment booking waits for the salon launch and the staff calendar (Phase B). */
  guestAppointments: false,
  /** Q7: saved guest addresses are encrypted before delivery ships (its own PR before CX7). */
  encryptGuestAddresses: true,
  /** Q8: a rider may share live location (opt-in per delivery, latest point only). CX5/CX7. */
  riderLiveLocation: 'optional' as 'off' | 'optional',
  /** Q9: cash on delivery above this needs prepayment (rupees). CX5. */
  codCap: 2000,
  /** Q9: cash on delivery needs a verified phone. CX5. */
  codNeedsVerifiedPhone: true,
} as const;

/** What `/<slug>` actually opens for a landing setting. */
export function resolveHomeLanding(
  landing: StorefrontHomeLanding,
  orderingEnabled: boolean,
): 'home' | 'order' {
  // `order` (and `auto`) need ordering to be on; otherwise the home, never a dead end.
  if (landing === 'home' || !orderingEnabled) return 'home';
  return 'order';
}

/** What the business can offer right now; the API derives each from its own row. */
export interface HomeActionAvailability {
  /** Online ordering is on (`ordering.onlineOrdering.enabled`). */
  readonly ordering: boolean;
  /** Online table bookings are on: the `reservations` feature and `settings.onlineBooking.enabled` (CX11/CX12). */
  readonly onlineBookings: boolean;
  /** `storefront.reviews.public`. */
  readonly publicReviews: boolean;
  /** The owner shows a phone number. */
  readonly phone: boolean;
  /** The owner shows an address or a map pin. */
  readonly location: boolean;
}

/**
 * The home's actions, in page order: each one that can work now and that
 * the owner hasn't hidden. Browsing the menu needs nothing switched on.
 */
export function resolveHomeActions(
  home: StorefrontHome,
  available: HomeActionAvailability,
): StorefrontHomeAction[] {
  const can: Record<StorefrontHomeAction, boolean> = {
    order: available.ordering,
    menu: true,
    book: available.onlineBookings,
    reviews: available.publicReviews,
    call: available.phone,
    directions: available.location,
  };
  const hidden = new Set(home.hidden);
  return STOREFRONT_HOME_ACTIONS.filter((a) => can[a] && !hidden.has(a));
}
