import { BRAND } from './config';
import type { PlansSnapshot } from './plans';

/**
 * `SoftwareApplication` JSON-LD (brief §5), only when the build fetched
 * prices: the schema must never state prices the page doesn't. No ratings or
 * reviews (we have none).
 */
export function softwareApplicationLd(snap: PlansSnapshot): Record<string, unknown> | null {
  if (snap.status !== 'ok') return null;
  return {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: BRAND.name,
    url: BRAND.siteUrl,
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'Web',
    inLanguage: 'en-IN',
    // Only plans with a stated price: Enterprise ("Contact us", stored as 0)
    // must not read as a free offer.
    offers: snap.catalog.plans
      .filter((p) => !p.contactSales)
      .map((p) => ({
        '@type': 'Offer',
        name: p.name,
        price: p.priceMonthly,
        priceCurrency: p.currency,
        url: new URL('/pricing', BRAND.siteUrl).toString(),
        priceSpecification: {
          '@type': 'UnitPriceSpecification',
          price: p.priceMonthly,
          priceCurrency: p.currency,
          unitText: 'outlet per month',
          billingDuration: 'P1M',
          valueAddedTaxIncluded: !snap.catalog.pricesTaxExclusive,
        },
      })),
  };
}
