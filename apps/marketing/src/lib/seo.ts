import { BRAND } from './config';
import { productLd, softwareApplicationLd as appLd, type Ld, type Org } from './ld';
import type { PlansSnapshot } from './plans';

/** The site's organisation, from the brand module. */
export const ORG: Org = { name: BRAND.name, siteUrl: BRAND.siteUrl, supportEmail: BRAND.supportEmail };

export const APP_DESCRIPTION =
  'Restaurant POS and billing software for India: GST bills, UPI at the counter, kitchen tickets and a kitchen display, tables and QR table ordering.';

/**
 * `SoftwareApplication` JSON-LD (brief §5). Offers only when the build fetched
 * prices; Enterprise ("Contact us", stored as 0) is never an offer.
 */
export function softwareApplicationLd(snap: PlansSnapshot): Ld {
  const ok = snap.status === 'ok';
  return appLd(ORG, ok ? snap.catalog.plans : null, ok ? snap.catalog.pricesTaxExclusive : true, APP_DESCRIPTION);
}

/** Pricing's `Product` with per-plan offers, or null without prices. */
export function pricingProductLd(snap: PlansSnapshot): Ld | null {
  if (snap.status !== 'ok') return null;
  return productLd(ORG, snap.catalog.plans, snap.catalog.pricesTaxExclusive);
}
