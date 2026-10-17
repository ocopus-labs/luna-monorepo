import { SetMetadata } from '@nestjs/common';

export const ALLOW_INACTIVE_BUSINESS_KEY = 'allow_inactive_business';

/**
 * Lets a business-scoped route run while the business is `suspended` or
 * `deleted`.
 *
 * `BusinessAccessGuard` refuses every `business/:businessId/...` route for a
 * suspended (`BUSINESS_SUSPENDED`) or deleted (`BUSINESS_DELETED`) business.
 * Mark only the routes a member needs to *see* why, *resolve* it (billing), or
 * *reduce* exposure while it lasts (revoke a key, remove a member) — never a
 * route that does business on the tenant's behalf.
 */
export const AllowInactiveBusiness = () =>
  SetMetadata(ALLOW_INACTIVE_BUSINESS_KEY, true);

export const ALLOW_CLOSING_BUSINESS_KEY = 'allow_closing_business';

/**
 * Lets a business-scoped route run while the business is **closing**
 * (compliance PR-3): deleted by its owner or an admin, inside the closing
 * period (`RETENTION.businessClosingDays`), guest data not yet erased. Only
 * for what the business needs before the data goes: the exports (each keeps
 * its own role floor, the same as on a live business) and the owner's
 * cancel. A suspended business, or one past its closing period, is still
 * refused (`@AllowInactiveBusiness` is the broader opt-out).
 */
export const AllowClosingBusiness = () =>
  SetMetadata(ALLOW_CLOSING_BUSINESS_KEY, true);
