export type FeatureTier = 'FREE' | 'PRO' | 'ENTERPRISE';

export interface FeatureDefinition {
  slug: string;
  labels: Partial<Record<string, string>> & { default: string };
  description: string;
  icon: string;
  routes: string[];
  sidebarGroup: string;
  minimumTier: FeatureTier;
  dependsOn?: string[];
}

export const FEATURE_REGISTRY: FeatureDefinition[] = [
  // Universal core (FREE)
  {
    slug: 'pos',
    labels: { default: 'POS' },
    description: 'Point of sale terminal',
    icon: 'CreditCard',
    routes: ['/pos', '/pos/new-order', '/pos/transactions'],
    sidebarGroup: 'operations',
    minimumTier: 'FREE',
  },
  {
    slug: 'orders',
    labels: {
      default: 'Orders',
      salon: 'Appointments',
      spa: 'Appointments',
      clinic: 'Appointments',
      gym: 'Memberships',
    },
    description: 'Order management',
    icon: 'ClipboardList',
    routes: [
      '/orders',
      '/orders/pending',
      '/orders/completed',
      '/orders/history',
    ],
    sidebarGroup: 'operations',
    minimumTier: 'FREE',
  },
  {
    slug: 'customers',
    labels: { default: 'Customers', gym: 'Members', clinic: 'Patients' },
    description: 'Customer database',
    icon: 'Contact',
    routes: ['/customers'],
    sidebarGroup: 'operations',
    minimumTier: 'FREE',
  },

  // Type-specific core (FREE)
  {
    slug: 'tables',
    labels: { default: 'Tables', cafe: 'Seating' },
    description: 'Table and floor plan management',
    icon: 'Table2',
    routes: ['/tables', '/tables/layout', '/tables/reservations'],
    sidebarGroup: 'operations',
    minimumTier: 'FREE',
  },
  {
    slug: 'menu',
    labels: { default: 'Menu', retail: 'Catalog', gym: 'Products' },
    description: 'Menu and catalog management',
    icon: 'UtensilsCrossed',
    routes: ['/menu', '/menu/items', '/menu/categories', '/menu/modifiers'],
    sidebarGroup: 'operations',
    minimumTier: 'FREE',
  },
  {
    slug: 'appointments',
    labels: { default: 'Appointments' },
    description: 'Appointment scheduling and management',
    icon: 'Calendar',
    routes: ['/appointments'],
    sidebarGroup: 'operations',
    minimumTier: 'FREE',
  },
  {
    slug: 'services',
    labels: { default: 'Services' },
    description: 'Service catalog and pricing',
    icon: 'Scissors',
    routes: ['/services'],
    sidebarGroup: 'operations',
    minimumTier: 'FREE',
  },
  {
    slug: 'memberships',
    labels: { default: 'Memberships' },
    description: 'Membership plans and tracking',
    icon: 'BadgeCheck',
    routes: ['/memberships'],
    sidebarGroup: 'operations',
    minimumTier: 'FREE',
  },
  {
    slug: 'classes',
    labels: { default: 'Classes' },
    description: 'Class scheduling and attendance',
    icon: 'Dumbbell',
    routes: ['/classes'],
    sidebarGroup: 'operations',
    minimumTier: 'FREE',
  },

  // Available extras (FREE tier, slot-limited)
  {
    slug: 'reservations',
    labels: { default: 'Reservations', cafe: 'Bookings' },
    description: 'Table reservation system',
    icon: 'CalendarCheck',
    routes: ['/tables/reservations'],
    sidebarGroup: 'operations',
    minimumTier: 'FREE',
    dependsOn: ['tables'],
  },
  {
    slug: 'qr-ordering',
    labels: { default: 'QR Ordering' },
    description: 'Scan-to-order for dine-in customers',
    icon: 'QrCode',
    routes: ['/qr-ordering'],
    sidebarGroup: 'operations',
    minimumTier: 'FREE',
    dependsOn: ['tables'],
  },
  {
    slug: 'inventory',
    labels: { default: 'Inventory', retail: 'Stock' },
    description: 'Stock tracking and management',
    icon: 'Package',
    routes: ['/inventory', '/inventory/stock', '/inventory/suppliers', '/settings/inventory'],
    sidebarGroup: 'management',
    minimumTier: 'FREE',
  },
  {
    slug: 'expenses',
    labels: { default: 'Expenses' },
    description: 'Expense tracking and reports',
    icon: 'DollarSign',
    // Day · Month · Range · Approvals (finance-brief D1). The old daily /
    // monthly / reports paths 308 to their new homes.
    routes: [
      '/expenses',
      '/expenses/month',
      '/expenses/range',
      '/expenses/approvals',
      '/expenses/daily',
      '/expenses/monthly',
      '/expenses/reports',
    ],
    sidebarGroup: 'management',
    minimumTier: 'FREE',
  },
  {
    slug: 'loyalty',
    labels: { default: 'Loyalty' },
    description: 'Customer loyalty program',
    icon: 'Heart',
    routes: ['/loyalty', '/settings/loyalty'],
    sidebarGroup: 'management',
    minimumTier: 'FREE',
  },
  {
    slug: 'coupons',
    labels: { default: 'Coupons' },
    description: 'Discount codes for the till and online checkout',
    icon: 'TicketPercent',
    routes: ['/coupons'],
    sidebarGroup: 'management',
    minimumTier: 'FREE',
  },
  {
    slug: 'campaigns',
    labels: { default: 'Campaigns' },
    description: 'Customer segments and email campaigns',
    icon: 'Megaphone',
    routes: ['/campaigns'],
    sidebarGroup: 'management',
    minimumTier: 'FREE',
  },
  {
    slug: 'team',
    labels: { default: 'Team' },
    description: 'Staff management and permissions',
    icon: 'Users',
    routes: ['/team'],
    sidebarGroup: 'management',
    minimumTier: 'FREE',
  },
  {
    slug: 'analytics',
    labels: { default: 'Analytics' },
    // Core for every type (analytics-brief Q35, BE-ANA-17): it can't be
    // switched off; what it shows follows the other features.
    description: 'Basic analytics and reports',
    icon: 'BarChart3',
    routes: ['/dashboard/analytics', '/dashboard/reports'],
    sidebarGroup: 'management',
    minimumTier: 'FREE',
  },
  {
    slug: 'delivery',
    labels: { default: 'Delivery' },
    description: 'Delivery order management and dispatch',
    icon: 'Truck',
    routes: ['/delivery'],
    sidebarGroup: 'operations',
    minimumTier: 'FREE',
  },
  {
    slug: 'scheduling',
    labels: { default: 'Scheduling' },
    description: 'Staff shift scheduling and rota',
    icon: 'CalendarClock',
    routes: ['/team/schedule', '/team/leave'],
    sidebarGroup: 'management',
    minimumTier: 'FREE',
    dependsOn: ['team'],
  },

  // PRO tier
  {
    slug: 'kds',
    labels: { default: 'Kitchen Display' },
    description: 'Kitchen display system for order routing',
    icon: 'Monitor',
    routes: [
      '/kitchen-display',
      '/kitchen-display/orders',
      '/kitchen-display/status',
    ],
    sidebarGroup: 'operations',
    minimumTier: 'PRO',
  },

  {
    // The conversational assistant. PRO rather than FREE because every message
    // costs the platform provider tokens, and it reaches across every module
    // the operator's role can touch — this is the surface a business upgrades
    // *for*, not one it gets by default.
    slug: 'ai-assistant',
    labels: { default: 'Assistant' },
    description: 'Ask about orders, menu, stock and team, and act with confirmation',
    // The `@ocopus/ui` registry name (Solar chat-round-dots), not a Lucide
    // name: the assistant never uses sparkle/star iconography (brief §4.1).
    icon: 'assistant',
    routes: ['/assistant'],
    sidebarGroup: 'operations',
    minimumTier: 'PRO',
  },

  // ENTERPRISE tier
  {
    slug: 'api',
    labels: { default: 'API Access' },
    description: 'External API access and integrations',
    icon: 'Code',
    routes: ['/settings/api-keys'],
    sidebarGroup: 'management',
    minimumTier: 'ENTERPRISE',
  },
  {
    slug: 'white-label',
    labels: { default: 'White Label' },
    description: 'Custom branding and white-label features',
    icon: 'Palette',
    routes: [],
    sidebarGroup: 'management',
    minimumTier: 'ENTERPRISE',
  },
];

// ── Business Type Configs ──────────────────────────────────────────────

export interface BusinessTypeConfig {
  coreFeatures: string[];
  availableFeatures: string[];
  defaultExtras: string[];
  freeExtraSlots: number;
}

/**
 * Which features each vertical may turn on.
 *
 * A slug in `FEATURE_REGISTRY` is **not** enough on its own: `getAvailableFeatures`
 * intersects the registry with the entry here, so a feature missing from this map
 * can never be listed in Settings → Features and `enableFeature` rejects it with
 * "not available for <type> businesses". That is how `ai-assistant` shipped in B2
 * unreachable — registered, tier-gated, and absent from every vertical, which made
 * `@RequireBusinessFeature('ai-assistant')` a permanent 403 for every business.
 *
 * `ai-assistant` is listed for every type on purpose. It is not a vertical feature:
 * it reaches whatever modules the operator's role already grants, through the
 * generic resource names in `business-adapter.ts`, so there is no business type it
 * does not apply to. It stays out of `defaultExtras` because it is PRO-tier and
 * every message costs provider tokens — opt-in, not on by default.
 */
export const BUSINESS_TYPE_CONFIGS: Record<string, BusinessTypeConfig> = {
  restaurant: {
    coreFeatures: ['pos', 'orders', 'customers', 'analytics'],
    availableFeatures: [
      'tables',
      'menu',
      'kds',
      'reservations',
      'inventory',
      'expenses',
      'loyalty',
      'qr-ordering',
      'team',
      'delivery',
      'scheduling',
      'ai-assistant',
      'coupons',
      'campaigns',
    ],
    defaultExtras: ['tables', 'menu'],
    freeExtraSlots: 3,
  },
  cafe: {
    coreFeatures: ['pos', 'orders', 'customers', 'analytics'],
    availableFeatures: [
      'tables',
      // The registry labels this 'Bookings' for cafes (see the `reservations`
      // entry) but the slug was never offered here, so the override described a
      // screen no cafe could open. Cafes already get `tables`, which is the
      // dependency reservations declares.
      'reservations',
      'qr-ordering',
      'menu',
      // Every food vertical sends tickets to a kitchen or a bar, so the
      // kitchen display is offered to all of them, not only restaurants.
      'kds',
      'inventory',
      'expenses',
      'loyalty',
      'team',
      'delivery',
      'scheduling',
      'ai-assistant',
      'coupons',
      'campaigns',
    ],
    defaultExtras: ['menu'],
    freeExtraSlots: 2,
  },
  bar: {
    coreFeatures: ['pos', 'orders', 'customers', 'analytics'],
    availableFeatures: [
      'tables',
      // Dine-in follows the enabled features, not the type (PRD 05 TBL-FR-01):
      // every food vertical may turn on bookings and QR ordering.
      'reservations',
      'qr-ordering',
      'menu',
      'kds',
      'inventory',
      'expenses',
      'loyalty',
      'team',
      'scheduling',
      'ai-assistant',
      'coupons',
      'campaigns',
    ],
    defaultExtras: ['tables', 'menu'],
    freeExtraSlots: 3,
  },
  salon: {
    coreFeatures: ['pos', 'orders', 'customers', 'analytics'],
    availableFeatures: [
      'appointments',
      'services',
      'inventory',
      'loyalty',
      'expenses',
      'team',
      'scheduling',
      'ai-assistant',
      'coupons',
      'campaigns',
    ],
    defaultExtras: ['appointments', 'services'],
    freeExtraSlots: 3,
  },
  spa: {
    coreFeatures: ['pos', 'orders', 'customers', 'analytics'],
    availableFeatures: [
      'appointments',
      'services',
      'inventory',
      'loyalty',
      'expenses',
      'team',
      'scheduling',
      'ai-assistant',
      'coupons',
      'campaigns',
    ],
    defaultExtras: ['appointments', 'services'],
    freeExtraSlots: 3,
  },
  gym: {
    coreFeatures: ['pos', 'orders', 'customers', 'analytics'],
    availableFeatures: [
      'memberships',
      'classes',
      // Labelled 'Products' for this vertical. Memberships and classes are what
      // a gym sells by subscription; the counter still rings up drinks, supple-
      // ments and merch, and `pos`/`orders` are core here with nothing behind
      // them otherwise. Offered, not default — the recurring side is the
      // primary sale, so it keeps the default slots.
      'menu',
      'inventory',
      'loyalty',
      'expenses',
      'team',
      'scheduling',
      'ai-assistant',
      'coupons',
      'campaigns',
    ],
    defaultExtras: ['memberships', 'classes'],
    freeExtraSlots: 3,
  },
  clinic: {
    coreFeatures: ['pos', 'orders', 'customers', 'analytics'],
    availableFeatures: [
      'appointments',
      'services',
      'inventory',
      'expenses',
      'team',
      'scheduling',
      'ai-assistant',
      'coupons',
      'campaigns',
    ],
    defaultExtras: ['appointments', 'services'],
    freeExtraSlots: 3,
  },
  food_truck: {
    coreFeatures: ['pos', 'orders', 'customers', 'analytics'],
    availableFeatures: [
      // Offered, not default: most trucks have no seating, but one with a
      // few tables gets the whole dine-in surface (PRD 05 TBL-FR-01, Q55).
      'tables',
      'reservations',
      'qr-ordering',
      'menu',
      'kds',
      'inventory',
      'expenses',
      'delivery',
      'ai-assistant',
      'coupons',
      'campaigns',
    ],
    defaultExtras: ['menu'],
    freeExtraSlots: 2,
  },
  // `menu` is this vertical's product catalog — the registry already carries a
  // `retail: 'Catalog'` label override for it (see the `menu` entry above), but
  // the slug was in neither list here, so the override was dead config and a
  // retail store could not reach a catalog at all: Settings -> Features never
  // offered it, and `/menu` 403'd on a slug the vertical could not enable.
  // It is a default extra because a POS with no catalog has nothing to sell;
  // the two free slots fit `inventory` + `menu` exactly.
  retail: {
    coreFeatures: ['pos', 'orders', 'customers', 'analytics'],
    availableFeatures: [
      'menu',
      'inventory',
      'loyalty',
      'expenses',
      'team',
      'scheduling',
      'ai-assistant',
      'coupons',
      'campaigns',
    ],
    defaultExtras: ['inventory', 'menu'],
    freeExtraSlots: 2,
  },
  // `other` is a type onboarding actually offers, so it needs a real entry.
  // Without one it fell through to `DEFAULT_CONFIG` below and worked by
  // accident — which meant the feature set for a type users can pick was
  // defined by a fallback nobody would think to look at.
  other: {
    coreFeatures: ['pos', 'orders', 'customers', 'analytics'],
    availableFeatures: [
      // Offered, not default: `other` is the catch-all, so what it sells is
      // unknown — but every vertical must be *able* to reach a catalog, or its
      // POS has nothing to ring up. Defaults stay empty on purpose.
      'menu',
      'inventory',
      'expenses',
      'loyalty',
      'team',
      'scheduling',
      'ai-assistant',
      'coupons',
      'campaigns',
    ],
    defaultExtras: [],
    freeExtraSlots: 2,
  },
};

/**
 * Fallback for a `Restaurant.type` that is not in `BUSINESS_TYPES` — only
 * reachable for rows written before a type was renamed or retired, since the
 * create DTO rejects unknown types. Every *current* type has its own entry
 * above, and `business-types.spec.ts` fails if one goes missing, so nothing
 * live should ever land here.
 */
const DEFAULT_CONFIG: BusinessTypeConfig = {
  coreFeatures: ['pos', 'orders', 'customers', 'analytics'],
  availableFeatures: [
    'inventory',
    'expenses',
    'team',
    'ai-assistant',
  ],
  defaultExtras: [],
  freeExtraSlots: 2,
};


// ── Tiers and plans ────────────────────────────────────────────────────

/** Plan tiers, lowest first. */
export const FEATURE_TIERS = ['FREE', 'PRO', 'ENTERPRISE'] as const;

/** Rank of each tier; an unknown tier ranks as FREE. */
export const TIER_ORDER: Readonly<Record<FeatureTier, number>> = {
  FREE: 0,
  PRO: 1,
  ENTERPRISE: 2,
};

/**
 * `SubscriptionPlan.slug` → tier. An unknown slug is FREE (fail closed), the
 * same rule `BusinessService.getBusinessTier` applies.
 */
export const PLAN_SLUG_TIERS: Readonly<Record<string, FeatureTier>> = {
  free: 'FREE',
  pro: 'PRO',
  enterprise: 'ENTERPRISE',
};

/**
 * Display labels for the keys of a plan's `features` map
 * (`SubscriptionPlan.features`, the keys `@RequireFeature` checks). A string
 * value is a level (`analytics: 'basic' | 'advanced'`).
 */
export const PLAN_FEATURE_LABELS: Readonly<Record<string, string>> = {
  kitchenDisplay: 'Kitchen display',
  analytics: 'Analytics',
  inventory: 'Inventory',
  expenses: 'Expenses',
  api: 'API access',
  whiteLabel: 'White label',
};

/** "Advanced analytics", "Kitchen display"; null for an off or unknown feature. */
export function planFeatureLabel(key: string, value: boolean | string): string | null {
  const label = PLAN_FEATURE_LABELS[key];
  if (!label || value === false || value === '') return null;
  if (typeof value === 'string') {
    return `${value.charAt(0).toUpperCase()}${value.slice(1)} ${label.toLowerCase()}`;
  }
  return label;
}

export function planSlugToTier(planSlug: string | null | undefined): FeatureTier {
  return (planSlug && PLAN_SLUG_TIERS[planSlug]) || 'FREE';
}

// ── Helper Functions ───────────────────────────────────────────────────

export function getFeatureTypeConfig(businessType: string): BusinessTypeConfig {
  return BUSINESS_TYPE_CONFIGS[businessType] || DEFAULT_CONFIG;
}

export function getCoreFeatures(businessType: string): string[] {
  return getFeatureTypeConfig(businessType).coreFeatures;
}

export function getDefaultFeatures(businessType: string): string[] {
  const config = getFeatureTypeConfig(businessType);
  return [...config.coreFeatures, ...config.defaultExtras];
}

export function getAvailableFeatures(
  tier: string,
  businessType: string,
): FeatureDefinition[] {
  const tierOrder: Record<string, number> = { FREE: 0, PRO: 1, ENTERPRISE: 2 };
  const tierLevel = tierOrder[tier.toUpperCase()] ?? 0;
  const config = getFeatureTypeConfig(businessType);
  const allSlugs = new Set([
    ...config.coreFeatures,
    ...config.availableFeatures,
  ]);

  return FEATURE_REGISTRY.filter(
    (f) => allSlugs.has(f.slug) && tierLevel >= (tierOrder[f.minimumTier] ?? 0),
  );
}

export function isValidFeature(slug: string): boolean {
  return FEATURE_REGISTRY.some((f) => f.slug === slug);
}

export function getFeatureBySlug(slug: string): FeatureDefinition | undefined {
  return FEATURE_REGISTRY.find((f) => f.slug === slug);
}

export function getFeatureLabel(slug: string, businessType: string): string {
  const feature = getFeatureBySlug(slug);
  if (!feature) return slug;
  return feature.labels[businessType] || feature.labels.default;
}

export function getDependents(slug: string): string[] {
  return FEATURE_REGISTRY.filter((f) => f.dependsOn?.includes(slug)).map(
    (f) => f.slug,
  );
}

export function getDependencies(slug: string): string[] {
  return getFeatureBySlug(slug)?.dependsOn ?? [];
}

// Backward compat — old code uses `key` and `getFeatureByKey`
export const getFeatureByKey = getFeatureBySlug;
