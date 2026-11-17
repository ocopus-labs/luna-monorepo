/**
 * The canonical business-type list.
 *
 * This is the single source of truth (moved here from
 * `apps/api/src/modules/business/config/business-types.config.ts`, which now
 * re-exports it). Two other tables in this package must agree with it, and
 * `test/parity.test.ts` asserts that they do:
 *
 *   1. `feature-registry.ts` → `BUSINESS_TYPE_CONFIGS` — which features a
 *      vertical may enable. A type missing there silently falls back to
 *      `DEFAULT_CONFIG`, so the vertical quietly gets the wrong feature set.
 *   2. `resource-labels.ts` → `RESOURCE_LABELS` — the business-specific names
 *      shown on the team permissions screen. A type missing there shows raw
 *      generic resource names ("operations", "catalog").
 *
 * The web app imports these lists instead of keeping its own copy, so the old
 * cross-repo check (`frontend/scripts/check-business-types.mjs`) is gone: a
 * type that exists here exists everywhere.
 *
 * `create-business.dto.ts` validates against `BUSINESS_TYPES`, so a value that
 * is not here cannot be written to `Restaurant.type` through the API.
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

/**
 * Food businesses: their items go to a kitchen (KOT / KDS) by default.
 * Restaurant, cafe, bar and food truck (foundations plan §9 Q15).
 */
export const KITCHEN_BUSINESS_TYPES: ReadonlySet<BusinessType> = new Set([
  BUSINESS_TYPES.RESTAURANT,
  BUSINESS_TYPES.CAFE,
  BUSINESS_TYPES.BAR,
  BUSINESS_TYPES.FOOD_TRUCK,
]);

/**
 * CQ-23 (CE-4): a café's counter-display food, sold as it is: baked goods
 * and desserts. Matched on whole words of the category's name (English,
 * plus the Hindi/Marathi word for bakery).
 */
const READY_TO_SERVE_CATEGORY =
  /\b(bakery|bakes?|baked|pastry|pastries|patisserie|cakes?|cupcakes?|cookies?|biscuits?|desserts?|muffins?|brownies?|donuts?|doughnuts?|croissants?|confectionery|sweets)\b|बेकरी/i;

/** CQ-23 (CE-4): a café category whose items need no making (bakery, desserts). */
export function isReadyToServeCategoryName(name: string | null | undefined): boolean {
  return READY_TO_SERVE_CATEGORY.test(name ?? '');
}

/**
 * CAT-3: the default `requiresKitchen` of a new category. True for food
 * businesses, false for every other type (a salon's services never go to a
 * kitchen). An unknown or missing type keeps the old default, true.
 * CQ-23 (CE-4): a café's bakery or dessert category (by its name) starts off
 * the kitchen too: those are handed over from the counter. The owner can
 * still switch it on.
 */
export function requiresKitchenByDefault(
  type: string | null | undefined,
  categoryName?: string | null,
): boolean {
  const t = (type ?? '').toLowerCase();
  if (!isValidBusinessType(t)) return true;
  if (t === BUSINESS_TYPES.CAFE && isReadyToServeCategoryName(categoryName)) return false;
  return KITCHEN_BUSINESS_TYPES.has(t);
}
