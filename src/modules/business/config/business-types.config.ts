/**
 * The canonical business-type list.
 *
 * This is the single source of truth. Three other places must agree with it,
 * and `business-types.spec.ts` asserts that they do:
 *
 *   1. `feature-registry.ts` → `BUSINESS_TYPE_CONFIGS` — which features a
 *      vertical may enable. A type missing there silently falls back to
 *      `DEFAULT_CONFIG`, so the vertical quietly gets the wrong feature set.
 *   2. `src/lib/auth/business-adapter.ts` → `RESOURCE_LABELS` — the
 *      business-specific names shown on the team permissions screen. A type
 *      missing there shows raw generic resource names ("operations", "catalog").
 *   3. `frontend/src/lib/types/business.ts` → `VALID_BUSINESS_TYPES` — a
 *      separate repo, so it cannot be imported. `frontend/scripts/
 *      check-business-types.mjs` diffs it against this file during lint.
 *
 * That third one is not theoretical. The frontend list held only
 * restaurant/cafe/bar/retail while onboarding happily created salon, gym and
 * clinic businesses, and `[business]/[slug]/+layout.server.ts` redirects any
 * type it does not recognise. Those businesses were created successfully and
 * were then unreachable — every page of the tenant bounced their owner to `/`.
 *
 * `create-business.dto.ts` validates against `BUSINESS_TYPES`, so a value that
 * is not here cannot be written to `Restaurant.type` through the API. The
 * inverse failure is the one to watch for: a config keyed by a type nobody can
 * create is dead weight that reads like a working feature.
 */
export const BUSINESS_TYPES = {
  RESTAURANT: 'restaurant',
  CAFE: 'cafe',
  BAR: 'bar',
  FOOD_TRUCK: 'food_truck',
  SALON: 'salon',
  SPA: 'spa',
  GYM: 'gym',
  RETAIL: 'retail',
  CLINIC: 'clinic',
  OTHER: 'other',
} as const;

export type BusinessType = (typeof BUSINESS_TYPES)[keyof typeof BUSINESS_TYPES];

/**
 * Food trucks used to live here as the `food-truck` subtype *and* as a
 * `food_truck` vertical in the feature registry — two spellings of one idea,
 * where only the subtype was reachable and only the vertical carried a tailored
 * feature set (menu + delivery, no tables). It is now a top-level type, so the
 * feature set is what a food truck actually gets. Subtypes are presentation
 * only; nothing keys features off them.
 */
export const RESTAURANT_SUBTYPES = {
  FINE_DINING: 'fine-dining',
  CASUAL_DINING: 'casual-dining',
  QUICK_SERVICE: 'quick-service',
  FAST_FOOD: 'fast-food',
  BUFFET: 'buffet',
  CLOUD_KITCHEN: 'cloud-kitchen',
} as const;

export type RestaurantSubtype =
  (typeof RESTAURANT_SUBTYPES)[keyof typeof RESTAURANT_SUBTYPES];

export const BUSINESS_TYPE_CONFIG = {
  [BUSINESS_TYPES.RESTAURANT]: {
    label: 'Restaurant',
    description: 'Full-service restaurant with dine-in, takeaway, or delivery',
    subtypes: Object.values(RESTAURANT_SUBTYPES),
    features: ['menu', 'tables', 'orders', 'kitchen-display'],
  },
  [BUSINESS_TYPES.CAFE]: {
    label: 'Cafe',
    description: 'Coffee shop or casual eatery',
    subtypes: [],
    features: ['menu', 'orders', 'quick-checkout'],
  },
  [BUSINESS_TYPES.BAR]: {
    label: 'Bar / Pub',
    description: 'Bar, pub, or nightclub',
    subtypes: [],
    features: ['menu', 'tables', 'orders', 'age-verification'],
  },
  [BUSINESS_TYPES.FOOD_TRUCK]: {
    label: 'Food Truck',
    description: 'Mobile food service or street-food stall',
    subtypes: [],
    features: ['menu', 'orders', 'quick-checkout'],
  },
  [BUSINESS_TYPES.SALON]: {
    label: 'Salon',
    description: 'Hair, nail, or beauty salon',
    subtypes: ['hair-salon', 'nail-salon', 'beauty-salon', 'barbershop'],
    features: ['services', 'appointments', 'staff-scheduling'],
  },
  [BUSINESS_TYPES.SPA]: {
    label: 'Spa / Wellness',
    description: 'Day spa, massage, or wellness centre',
    subtypes: ['day-spa', 'massage', 'wellness-centre'],
    features: ['services', 'appointments', 'staff-scheduling'],
  },
  [BUSINESS_TYPES.GYM]: {
    label: 'Gym / Fitness',
    description: 'Gym, fitness center, or yoga studio',
    subtypes: ['gym', 'yoga-studio', 'crossfit', 'pilates'],
    features: ['memberships', 'classes', 'attendance'],
  },
  [BUSINESS_TYPES.RETAIL]: {
    label: 'Retail Store',
    description: 'Retail shop or boutique',
    subtypes: ['clothing', 'electronics', 'grocery', 'general'],
    features: ['inventory', 'pos', 'customers'],
  },
  [BUSINESS_TYPES.CLINIC]: {
    label: 'Clinic',
    description: 'Medical or dental clinic',
    subtypes: ['medical', 'dental', 'veterinary'],
    features: ['appointments', 'patients', 'prescriptions'],
  },
  [BUSINESS_TYPES.OTHER]: {
    label: 'Other',
    description: 'Other type of business',
    subtypes: [],
    features: ['basic-pos'],
  },
} as const;

export function isValidBusinessType(type: string): type is BusinessType {
  return Object.values(BUSINESS_TYPES).includes(type as BusinessType);
}

export function getBusinessTypeConfig(type: BusinessType) {
  return BUSINESS_TYPE_CONFIG[type];
}
