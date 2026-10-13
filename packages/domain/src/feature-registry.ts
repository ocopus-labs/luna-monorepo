/**
 * Plan tiers, lowest first: FREE < STARTER < GROWTH < PRO < ENTERPRISE
 * (plans v2, `pricing-research/RECOMMENDATION.md`).
 */
export type FeatureTier = 'FREE' | 'STARTER' | 'GROWTH' | 'PRO' | 'ENTERPRISE';

export interface FeatureDefinition {
  slug: string;
  labels: Partial<Record<string, string>> & { default: string };
  description: string;
  icon: string;
  routes: string[];
  sidebarGroup: string;
  minimumTier: FeatureTier;
  dependsOn?: string[];
  /**
   * One of the Free plan's module picks (plans v2): the feature's own tier is
   * STARTER, but a business on FREE may switch on up to `FREE_PICK_LIMIT` of
   * these. The first picks in `enabledFeatures` order are the granted ones.
   */
  freePick?: boolean;
  /**
   * Granted by the plan alone, with no toggle (plans v2: full analytics on
   * GROWTH). Never in a type's `availableFeatures`, never in
   * `enabledFeatures`; the guard checks the tier only.
   */
  planOnly?: boolean;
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

  // Extras. Tiers follow the plans v2 ladder: STARTER (QR ordering, the
  // three Free picks, scheduling), GROWTH (inventory, loyalty, KDS, delivery),
  // PRO (campaigns, the assistant). Free-tier extras (tables, menu, team) are
  // unlimited on every plan; only the `freePick` ones count against Free's 2.
  {
    slug: 'reservations',
    labels: { default: 'Reservations', cafe: 'Bookings' },
    description: 'Table reservation system',
    icon: 'CalendarCheck',
    routes: ['/tables/reservations'],
    sidebarGroup: 'operations',
    minimumTier: 'STARTER',
    freePick: true,
    dependsOn: ['tables'],
  },
  {
    slug: 'qr-ordering',
    labels: { default: 'QR Ordering' },
    description: 'Scan-to-order for dine-in customers',
    icon: 'QrCode',
    routes: ['/qr-ordering'],
    sidebarGroup: 'operations',
    minimumTier: 'STARTER',
    dependsOn: ['tables'],
  },
  {
    slug: 'inventory',
    labels: { default: 'Inventory', retail: 'Stock' },
    description: 'Stock tracking and management',
    icon: 'Package',
    routes: ['/inventory', '/inventory/stock', '/inventory/suppliers', '/settings/inventory'],
    sidebarGroup: 'management',
    minimumTier: 'GROWTH',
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
    minimumTier: 'STARTER',
    freePick: true,
  },
  {
    slug: 'loyalty',
    labels: { default: 'Loyalty' },
    description: 'Customer loyalty program',
    icon: 'Heart',
    routes: ['/loyalty', '/settings/loyalty'],
    sidebarGroup: 'management',
    minimumTier: 'GROWTH',
  },
  {
    slug: 'coupons',
    labels: { default: 'Coupons' },
    description: 'Discount codes for the till and online checkout',
    icon: 'TicketPercent',
    routes: ['/coupons'],
    sidebarGroup: 'management',
    minimumTier: 'STARTER',
    freePick: true,
  },
  {
    slug: 'campaigns',
    labels: { default: 'Campaigns' },
    description: 'Customer segments and email campaigns',
    icon: 'Megaphone',
    routes: ['/campaigns'],
    sidebarGroup: 'management',
    minimumTier: 'PRO',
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
    description: 'Home dashboard and today’s sales',
    icon: 'BarChart3',
    routes: ['/dashboard/analytics', '/dashboard/reports'],
    sidebarGroup: 'management',
    minimumTier: 'FREE',
  },
  {
    // Full analytics (plans v2): trends, breakdowns, heatmap, staff and item
    // reports, exports and the report builder. Plan-only: there is no toggle,
    // the GROWTH tier grants it. The home dashboard (`analytics`) stays Free.
    slug: 'full-analytics',
    labels: { default: 'Full analytics' },
    description: 'Trends, breakdowns, heatmap, report builder and exports',
    icon: 'BarChart3',
    routes: [],
    sidebarGroup: 'management',
    minimumTier: 'GROWTH',
    planOnly: true,
  },
  {
    // The owner's daily summary on WhatsApp (restroiq-gaps-brief §1, WA-07,
    // D-WA-2). Plan-only: STARTER and up send it on WhatsApp.
    slug: 'daily-summary',
    labels: { default: 'Daily summary on WhatsApp' },
    description: "Yesterday's sales, orders and stock on WhatsApp every morning",
    icon: 'MessageCircle',
    routes: [],
    sidebarGroup: 'management',
    minimumTier: 'STARTER',
    planOnly: true,
  },
  {
    // The same summary by email, on every plan (D-WA-2): Free gets this one.
    // Gates the Settings › Notifications routes; WhatsApp needs `daily-summary`.
    slug: 'daily-summary-email',
    labels: { default: 'Daily summary by email' },
    description: "Yesterday's sales, orders and stock by email every morning",
    icon: 'Mail',
    routes: [],
    sidebarGroup: 'management',
    minimumTier: 'FREE',
    planOnly: true,
  },
  {
    slug: 'delivery',
    labels: { default: 'Delivery' },
    description: 'Delivery order management and dispatch',
    icon: 'Truck',
    routes: ['/delivery'],
    sidebarGroup: 'operations',
    minimumTier: 'GROWTH',
  },
  {
    slug: 'scheduling',
    labels: { default: 'Scheduling' },
    description: 'Staff shift scheduling and rota',
    icon: 'CalendarClock',
    routes: ['/team/schedule', '/team/leave'],
    sidebarGroup: 'management',
    minimumTier: 'STARTER',
    dependsOn: ['team'],
  },

  // GROWTH tier. KOT (kitchen tickets) is part of the POS and stays on Free;
  // only the screen-based kitchen display is GROWTH.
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
    minimumTier: 'GROWTH',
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
  /**
   * Free-plan module picks (plans v2): how many `freePick` features a FREE
   * business may switch on. 2 for every type (`FREE_PICK_LIMIT`; a test
   * keeps them equal). Free-tier extras (tables, menu, team) don't count.
   */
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
    freeExtraSlots: 2,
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
    freeExtraSlots: 2,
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
    freeExtraSlots: 2,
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
    freeExtraSlots: 2,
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
    freeExtraSlots: 2,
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
    freeExtraSlots: 2,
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
export const FEATURE_TIERS = [
  'FREE',
  'STARTER',
  'GROWTH',
  'PRO',
  'ENTERPRISE',
] as const;

/** Rank of each tier. Use `tierRank` for an untrusted string. */
export const TIER_ORDER: Readonly<Record<FeatureTier, number>> = {
  FREE: 0,
  STARTER: 1,
  GROWTH: 2,
  PRO: 3,
  ENTERPRISE: 4,
};

/** Display names of the tiers ("Growth"). */
export const TIER_LABELS: Readonly<Record<FeatureTier, string>> = {
  FREE: 'Free',
  STARTER: 'Starter',
  GROWTH: 'Growth',
  PRO: 'Pro',
  ENTERPRISE: 'Enterprise',
};

/** Rank of a tier string; unknown (or missing) ranks as FREE (fail closed). */
export function tierRank(tier: string | null | undefined): number {
  if (!tier) return 0;
  return TIER_ORDER[tier.toUpperCase() as FeatureTier] ?? 0;
}

/** True when `tier` is `minimum` or above. */
export function tierAtLeast(
  tier: string | null | undefined,
  minimum: FeatureTier,
): boolean {
  return tierRank(tier) >= TIER_ORDER[minimum];
}

/**
 * How many `freePick` modules a business on FREE may switch on (plans v2:
 * 2 of coupons, reservations, expenses).
 */
export const FREE_PICK_LIMIT = 2;

/** The registry's Free-plan picks, in registry order. */
export const FREE_PICK_SLUGS: readonly string[] = FEATURE_REGISTRY.filter(
  (f) => f.freePick,
).map((f) => f.slug);

/**
 * The picks a FREE business is granted: the first `FREE_PICK_LIMIT` pick
 * slugs in `enabledFeatures` order (append order, so the oldest choices win
 * after a downgrade leaves more than two on).
 */
export function grantedFreePicks(
  enabledFeatures: readonly string[],
  limit: number = FREE_PICK_LIMIT,
): string[] {
  const out: string[] = [];
  for (const slug of enabledFeatures) {
    if (out.length >= limit) break;
    if (FREE_PICK_SLUGS.includes(slug) && !out.includes(slug)) out.push(slug);
  }
  return out;
}

/**
 * Whether the plan grants a registry feature: **a plan grants, a toggle
 * enables** (D7). The tier must reach the feature's `minimumTier`, except
 * that on FREE an enabled `freePick` feature within the first
 * `FREE_PICK_LIMIT` picks is granted. Pass `enabledFeatures` to evaluate
 * picks; without it a pick on FREE is not granted. Unknown slug: false.
 *
 * The API's FeatureAccessGuard, the feature toggles, the expiry trim and the
 * web's `can()` all answer through this, so they can't disagree.
 */
export function featureGranted(
  tier: string | null | undefined,
  slug: string,
  enabledFeatures?: readonly string[],
): boolean {
  const def = FEATURE_REGISTRY.find((f) => f.slug === slug);
  if (!def) return false;
  if (tierAtLeast(tier, def.minimumTier)) return true;
  return (
    !!def.freePick &&
    tierRank(tier) === 0 &&
    !!enabledFeatures &&
    grantedFreePicks(enabledFeatures).includes(slug)
  );
}

/**
 * Every registry feature the plan grants, by slug: the tier, plus the Free
 * picks among the enabled features (`featureGranted`, the rule the API's
 * FeatureAccessGuard applies). This is `CapabilityContext.planFeatures`, so
 * the web's business context and the API's capability endpoint build the
 * same context from the same tier.
 */
export function planFeaturesForTier(
  tier: FeatureTier,
  enabledFeatures: readonly string[] = [],
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const f of FEATURE_REGISTRY) out[f.slug] = featureGranted(tier, f.slug, enabledFeatures);
  return out;
}

/**
 * `SubscriptionPlan.slug` → tier. A plan version (`pro-v2`, D22) or a
 * retired row (`pro-v1`) has its family's tier. An unknown slug is FREE
 * (fail closed), the same rule `BusinessService.getBusinessTier` applies.
 */
export const PLAN_SLUG_TIERS: Readonly<Record<string, FeatureTier>> = {
  free: 'FREE',
  starter: 'STARTER',
  growth: 'GROWTH',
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

/** A plan slug's family: `pro-v2` → `pro`. */
export function planSlugFamily(planSlug: string): string {
  return planSlug.replace(/-v\d+$/, '');
}

export function planSlugToTier(planSlug: string | null | undefined): FeatureTier {
  if (!planSlug) return 'FREE';
  return PLAN_SLUG_TIERS[planSlug] ?? PLAN_SLUG_TIERS[planSlugFamily(planSlug)] ?? 'FREE';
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
  const config = getFeatureTypeConfig(businessType);
  const allSlugs = new Set([
    ...config.coreFeatures,
    ...config.availableFeatures,
  ]);
  const free = tierRank(tier) === 0;

  // What the tier can switch on: its own features, plus the picks on FREE.
  return FEATURE_REGISTRY.filter(
    (f) =>
      allSlugs.has(f.slug) &&
      (tierAtLeast(tier, f.minimumTier) || (free && !!f.freePick)),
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
