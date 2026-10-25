import { isWarehouse, WAREHOUSE_EXCLUDED_SCOPES } from './business-kinds';

/**
 * The MCP / API-key scope and permission vocabularies the tool layer gates on
 * (moved from `apps/api/src/modules/mcp/scopes.ts`, which re-exports them).
 */

export const VALID_SCOPES = [
  // Existing
  'orders',
  'menu',
  'tables',
  'inventory',
  'payments',
  'analytics',
  'team',
  'expenses',
  'search',
  // Customer-facing operations
  'customers',
  'reservations',
  'waitlist',
  'delivery',
  'kitchen',
  // Money & loyalty
  'loyalty',
  'coupons',
  'campaigns',
  'cash-drawer',
  'receipts',
  'tax',
  // Back office
  'accounting',
  'purchase-orders',
  'subscription',
  'franchise',
  'staff-schedule',
  // Comms & config
  'notifications',
  'announcements',
  'reviews',
  'qr',
  'onboarding',
  /**
   * Meta-scope. Does NOT grant access on its own — it unlocks the destructive
   * tools (delete / cancel / void / refund / payment-routing changes) inside
   * whichever other scopes the key already holds. A key must be minted with
   * this explicitly; it is never implied by any other scope.
   */
  'destructive',
] as const;

export type McpScope = (typeof VALID_SCOPES)[number];

/** The meta-scope name, so callers don't repeat the string literal. */
export const DESTRUCTIVE_SCOPE = 'destructive';

/** Every scope except the destructive meta-scope. */
export const FEATURE_SCOPES: readonly McpScope[] = VALID_SCOPES.filter(
  (s) => s !== DESTRUCTIVE_SCOPE,
);

export const VALID_PERMISSIONS = [
  'operations:create',
  'operations:read',
  'operations:update',
  'operations:cancel',
  'operations:complete',
  'operations:view_all',
  'catalog:create',
  'catalog:read',
  'catalog:update',
  'catalog:delete',
  'catalog:publish',
  'scheduling:create',
  'scheduling:read',
  'scheduling:update',
  'scheduling:delete',
  'scheduling:reserve',
  'scheduling:manage',
  'inventory:create',
  'inventory:read',
  'inventory:update',
  'inventory:delete',
  'inventory:manage_stock',
  'inventory:view_cost',
  'billing:create_invoice',
  'billing:read_invoice',
  'billing:process_payment',
  'billing:refund',
  'billing:view_reports',
  'analytics:view',
  'analytics:export',
  'analytics:advanced_reporting',
  'business:read',
  'business:update',
  'business:manage_settings',
  'expense:create',
  'expense:read',
  'expense:update',
  'expense:delete',
  'expense:approve',
  'expense:reject',
  // Additional permissions drawn from ROLE_PERMISSIONS (src/lib/auth/roles.constants.ts).
  // Every entry here MUST exist there, otherwise ApiKeyService.generate's
  // permission-ceiling check rejects it and any tool gated on it is dead code.
  'business:create',
  'business:delete',
  'business:view_analytics',
  'business:manage_staff',
  'business:manage_inventory',
  'billing:manage_subscriptions',
  'analytics:share',
  'staff:manage',
  'staff:view_attendance',
  'staff:manage_shifts',
  'staff:assign_to_operation',
  'franchise:create',
  'franchise:read',
  'franchise:update',
  'franchise:delete',
  'franchise:manage_businesses',
  'franchise:manage_franchise_staff',
  'franchise:view_franchise_analytics',
  'franchise:manage_franchise_billing',
  'restaurant:manage_tables',
  'restaurant:manage_menu',
  // Customers, loyalty, coupons and campaigns (customers-brief §3, BE-CUS-16).
  'customers:read',
  'customers:write',
  'customers:export',
  'customers:consent',
  'loyalty:redeem',
  'loyalty:manage',
  'coupons:manage',
  'campaigns:manage',
] as const;

/**
 * The business feature (feature-registry slug) each tool scope depends on.
 *
 * Mirrors the HTTP side exactly: a scope is listed here only when the
 * controller behind it carries `@RequireBusinessFeature(<slug>)`, so turning a
 * feature off removes the same capability from the assistant and from MCP keys
 * that it removes from the app (AI-04). Scopes absent from this map sit on core
 * or ungated surfaces and are never filtered.
 */
export const SCOPE_FEATURES: Readonly<Partial<Record<McpScope, string>>> = {
  tables: 'tables',
  inventory: 'inventory',
  'purchase-orders': 'inventory',
  expenses: 'expenses',
  team: 'team',
  reservations: 'reservations',
  waitlist: 'reservations',
  delivery: 'delivery',
  kitchen: 'kds',
  loyalty: 'loyalty',
  coupons: 'coupons',
  // BE-CUS-26: segments and campaigns are their own scope, gated like the
  // controllers (and still MANAGER+ through `campaigns:manage`).
  campaigns: 'campaigns',
  'staff-schedule': 'scheduling',
};

/**
 * Drop every scope whose feature is disabled for the business. The
 * `destructive` meta-scope and ungated scopes pass through untouched.
 */
export function filterScopesByFeatures<T extends string>(
  scopes: readonly T[],
  enabledFeatures: readonly string[],
  businessKind?: string | null,
): T[] {
  const enabled = new Set(enabledFeatures);
  // RX-08: a warehouse sells nothing, so its selling scopes go whatever the toggles say.
  const warehouse = isWarehouse(businessKind);
  return scopes.filter((scope) => {
    if (warehouse && WAREHOUSE_EXCLUDED_SCOPES.includes(scope)) return false;
    const feature = SCOPE_FEATURES[scope as McpScope];
    return feature === undefined || enabled.has(feature);
  });
}

/**
 * The scopes that are read-only right now because the business is in its
 * feature grace period (`featureGraceExpiresAt` in the future). Mirrors
 * `FeatureAccessGuard`, which during grace lets GETs through on every
 * feature-gated route and 403s writes with `FEATURE_GRACE_READONLY` — so here
 * every feature-gated scope (the keys of `SCOPE_FEATURES`) keeps its read
 * tools only (L3).
 */
export function graceReadOnlyScopes<T extends string>(
  scopes: readonly T[],
  featureGraceExpiresAt: Date | string | null | undefined,
  now = new Date(),
): T[] {
  if (!featureGraceExpiresAt || new Date(featureGraceExpiresAt) <= now) {
    return [];
  }
  return scopes.filter(
    (scope) => SCOPE_FEATURES[scope as McpScope] !== undefined,
  );
}
