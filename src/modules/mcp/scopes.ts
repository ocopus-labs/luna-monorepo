/**
 * The scope and permission vocabularies the tool layer gates on.
 *
 * Split out of `interfaces/mcp-context.interface.ts` deliberately: that file
 * imports all 37 feature services to type `McpContext`, which drags the whole
 * dependency graph — including ESM-only packages the CommonJS Jest transform
 * cannot load — into anything that only wanted the string lists. This module
 * imports nothing, so the agent's scope derivation and its specs can use it
 * directly.
 *
 * `interfaces/index.ts` re-exports both lists, so existing imports are
 * unchanged.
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
] as const;
