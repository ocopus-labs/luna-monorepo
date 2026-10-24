import { BUSINESS_TYPES, type BusinessType } from './business-types';

/**
 * Verticals: the families of business types that share their everyday nouns
 * (I18N-1, foundations-plan §6). A salon's "menu" is its services, a shop's is
 * its products; the UI picks words by vertical, not by each of the ten types,
 * so a new type needs one line here instead of a translation per string.
 *
 * `@ocopus/i18n` matches on these ids (`noun(kind, vertical)` and every
 * message with a `vertical` input): `restaurant`, `services` and `retail` have
 * their own words; anything else reads `default` (the message's `*` variant).
 *
 * This map is the single source: `test/verticals.test.ts` asserts every type
 * in `BUSINESS_TYPES` has a vertical.
 */
export const VERTICALS = [
  'restaurant',
  'services',
  'retail',
  'default',
] as const;

export type Vertical = (typeof VERTICALS)[number];

export const BUSINESS_TYPE_VERTICALS: Readonly<Record<BusinessType, Vertical>> =
  {
    [BUSINESS_TYPES.RESTAURANT]: 'restaurant',
    [BUSINESS_TYPES.CAFE]: 'restaurant',
    [BUSINESS_TYPES.BAR]: 'restaurant',
    [BUSINESS_TYPES.FOOD_TRUCK]: 'restaurant',
    [BUSINESS_TYPES.SALON]: 'services',
    [BUSINESS_TYPES.SPA]: 'services',
    [BUSINESS_TYPES.CLINIC]: 'services',
    [BUSINESS_TYPES.RETAIL]: 'retail',
    [BUSINESS_TYPES.GYM]: 'default',
    [BUSINESS_TYPES.OTHER]: 'default',
  };

/**
 * The vertical a business type reads its nouns from. An unknown or missing
 * type (a legacy row; the create DTO rejects types outside `BUSINESS_TYPES`)
 * is `default`, never a restaurant.
 */
export function verticalOf(type: string | null | undefined): Vertical {
  return type && Object.hasOwn(BUSINESS_TYPE_VERTICALS, type)
    ? (BUSINESS_TYPE_VERTICALS as Record<string, Vertical>)[type]
    : 'default';
}
