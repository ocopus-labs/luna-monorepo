import { BUSINESS_TYPES, type BusinessType } from './business-types';
import type { TaxRegime } from './misc';

/**
 * Launch configuration (PRD 00 `FND-FR-113` / `FND-FR-114`): India-only,
 * restaurant-only.
 *
 * Data, not enforcement. The API keeps accepting every type, any ISO 4217
 * currency and every known regime (`TAX_REGIMES`; BE-40 validates the ids,
 * not the launch list); the web app reads this to decide what to *offer* (pickers,
 * onboarding, pricing, nav). Removing a slug from `deferredFeatures` or adding
 * a type to `launchBusinessTypes` brings it back with no other code change.
 */
export interface LaunchConfig {
  /** ISO 3166-1 alpha-2 countries offered in country pickers. */
  readonly launchCountries: readonly string[];
  /** ISO 4217 currencies offered; the first is the default. */
  readonly launchCurrencies: readonly string[];
  readonly launchTaxRegimes: readonly TaxRegime[];
  readonly defaultCountry: string;
  readonly defaultCurrency: string;
  /** BCP 47 locale used for number, money and date formatting. */
  readonly defaultLocale: string;
  /** IANA zone new businesses default to. */
  readonly defaultTimezone: string;
  readonly addressFormat: 'IN';
  /** Business types a business owner or visitor can pick. */
  readonly launchBusinessTypes: readonly BusinessType[];
  /**
   * Feature slugs hidden everywhere at launch, evaluated before
   * `enabledFeatures` (capability reason `deferred`).
   */
  readonly deferredFeatures: readonly string[];
}

export const LAUNCH_CONFIG: LaunchConfig = {
  launchCountries: ['IN'],
  launchCurrencies: ['INR'],
  launchTaxRegimes: ['gst_india'],
  defaultCountry: 'IN',
  defaultCurrency: 'INR',
  defaultLocale: 'en-IN',
  defaultTimezone: 'Asia/Kolkata',
  addressFormat: 'IN',
  launchBusinessTypes: [
    BUSINESS_TYPES.RESTAURANT,
    BUSINESS_TYPES.CAFE,
    BUSINESS_TYPES.BAR,
    BUSINESS_TYPES.FOOD_TRUCK,
  ],
  deferredFeatures: ['appointments', 'services', 'memberships', 'classes'],
};

/** Indian postal PIN code: six digits, not starting with 0. */
export const INDIAN_PINCODE_PATTERN = /^[1-9][0-9]{5}$/;

export function isLaunchBusinessType(
  type: string,
  config: LaunchConfig = LAUNCH_CONFIG,
): boolean {
  return (config.launchBusinessTypes as readonly string[]).includes(type);
}

export function isDeferredFeature(
  slug: string,
  config: LaunchConfig = LAUNCH_CONFIG,
): boolean {
  return config.deferredFeatures.includes(slug);
}
