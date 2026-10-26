import { BUSINESS_TYPES, type BusinessType } from './business-types';
import type { TaxRegime } from './misc';

/**
 * Launch configuration (PRD 00 `FND-FR-113` / `FND-FR-114`): India-only;
 * food businesses plus retail (RX-41: retail is offered by default, with a
 * kill switch, `LaunchFlags.retail === false`).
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
   * RX-19: types behind a rollout switch (the web app's
   * `PUBLIC_LAUNCH_RETAIL`), on top of `launchBusinessTypes`. RX-41: offered
   * unless their switch is explicitly off. Read through
   * `offeredBusinessTypes`.
   */
  readonly flaggedBusinessTypes: readonly BusinessType[];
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
  flaggedBusinessTypes: [BUSINESS_TYPES.RETAIL],
  deferredFeatures: ['appointments', 'services', 'memberships', 'classes'],
};

/** Indian postal PIN code: six digits, not starting with 0. */
export const INDIAN_PINCODE_PATTERN = /^[1-9][0-9]{5}$/;

/** The rollout switches a caller passes to `offeredBusinessTypes` (RX-19). */
export interface LaunchFlags {
  /**
   * Offer `retail`. RX-41: on by default (unset or `true`); `false` is the
   * kill switch that hides it from onboarding and the type switch again.
   */
  readonly retail?: boolean;
}

/**
 * The types a business owner may pick: the launch list, plus each flagged
 * type whose switch isn't off (RX-19 put `retail` behind
 * `PUBLIC_LAUNCH_RETAIL`; RX-41 made it default on).
 */
export function offeredBusinessTypes(
  flags: LaunchFlags = {},
  config: LaunchConfig = LAUNCH_CONFIG,
): readonly BusinessType[] {
  const extra = config.flaggedBusinessTypes.filter(
    (t) => t === BUSINESS_TYPES.RETAIL && flags.retail !== false,
  );
  return [...config.launchBusinessTypes, ...extra.filter((t) => !config.launchBusinessTypes.includes(t))];
}

export function isLaunchBusinessType(
  type: string,
  config: LaunchConfig = LAUNCH_CONFIG,
  flags: LaunchFlags = {},
): boolean {
  return (offeredBusinessTypes(flags, config) as readonly string[]).includes(type);
}

export function isDeferredFeature(
  slug: string,
  config: LaunchConfig = LAUNCH_CONFIG,
): boolean {
  return config.deferredFeatures.includes(slug);
}
