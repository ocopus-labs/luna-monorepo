/**
 * API keys and MCP access (ai-assistant-api-keys brief §5.12–5.16, §9 BE-KEY-*).
 *
 * The rules both sides read: the cap, the expiry window, the inactive
 * reasons, which permissions are writes, and the labels the create form
 * shows. The API serves the labels from `GET …/api-keys/catalogue`
 * (BE-KEY-10); the web falls back to `buildApiKeyCatalogue` here when that
 * call fails, so the two can never drift.
 */

import { getResourceLabel } from './resource-labels';
import {
  DESTRUCTIVE_SCOPE,
  FEATURE_SCOPES,
  VALID_PERMISSIONS,
  SCOPE_FEATURES,
  type McpScope,
} from './mcp-scopes';

/** Usable keys a business may hold at once (D16). Expired keys don't count (BE-KEY-04). */
export const API_KEY_LIMIT = 5;

/** Expiry offered by default in the create form (D13). */
export const API_KEY_DEFAULT_EXPIRY_DAYS = 90;

/** Longest lifetime a key may be given (D13, BE-KEY-14). */
export const API_KEY_MAX_EXPIRY_DAYS = 365;

/** Inactive keys stay listed this long, then drop off the list (D15). Audit rows remain. */
export const API_KEY_INACTIVE_RETENTION_DAYS = 90;

/** The public part of a key, `pos_k_` + 8 characters. Carries no secret entropy (BE-KEY-06). */
export const API_KEY_TOKEN_PREFIX = 'pos_k_';
export const API_KEY_DISPLAY_ID_LENGTH = 8;

/**
 * Why a key no longer works (BE-KEY-02). `revoked` and `rotated` are stored
 * on the row; the others are worked out when the list is read, because they
 * follow the minter, the plan and the business and can change back.
 */
export const API_KEY_INACTIVE_REASONS = [
  'revoked',
  'rotated',
  'expired',
  'minter_removed',
  'plan',
  'business_status',
] as const;
export type ApiKeyInactiveReason = (typeof API_KEY_INACTIVE_REASONS)[number];

/**
 * The read and write permissions behind each scope (BE-KEY-09). A tool in a
 * scope checks one of these; over MCP a state-changing tool also needs the
 * key to hold at least one of its scope's `write` permissions, so a key made
 * "Read only" can never change anything, whatever tool names appear later.
 */
export const SCOPE_PERMISSIONS: Readonly<
  Record<Exclude<McpScope, 'destructive'>, { read: readonly string[]; write: readonly string[] }>
> = {
  orders: {
    read: ['operations:read', 'operations:view_all'],
    write: ['operations:create', 'operations:update', 'operations:cancel', 'operations:complete'],
  },
  menu: {
    read: ['catalog:read'],
    write: [
      'catalog:create',
      'catalog:update',
      'catalog:delete',
      'catalog:publish',
      'restaurant:manage_menu',
    ],
  },
  tables: { read: ['scheduling:read'], write: ['restaurant:manage_tables'] },
  inventory: {
    read: ['inventory:read', 'inventory:view_cost'],
    write: ['inventory:create', 'inventory:update', 'inventory:delete', 'inventory:manage_stock'],
  },
  payments: {
    read: ['billing:read_invoice', 'analytics:view'],
    write: ['billing:process_payment', 'billing:refund'],
  },
  analytics: {
    read: ['analytics:view', 'analytics:advanced_reporting', 'billing:view_reports'],
    write: [],
  },
  team: {
    read: ['business:read', 'staff:view_attendance'],
    write: ['staff:manage'],
  },
  expenses: {
    read: ['expense:read', 'analytics:view'],
    write: [
      'expense:create',
      'expense:update',
      'expense:delete',
      'expense:approve',
      'expense:reject',
    ],
  },
  search: { read: ['operations:read'], write: [] },
  customers: {
    read: ['customers:read', 'operations:read', 'analytics:view'],
    write: ['customers:write', 'customers:export', 'customers:consent'],
  },
  reservations: {
    read: ['scheduling:read'],
    write: [
      'scheduling:create',
      'scheduling:update',
      'scheduling:delete',
      'scheduling:reserve',
      'scheduling:manage',
    ],
  },
  waitlist: {
    read: ['scheduling:read'],
    write: ['scheduling:create', 'scheduling:update', 'scheduling:delete', 'scheduling:manage'],
  },
  delivery: {
    read: ['operations:read'],
    write: ['operations:create', 'operations:update'],
  },
  kitchen: {
    read: ['catalog:read'],
    write: ['catalog:create', 'catalog:update', 'catalog:delete'],
  },
  loyalty: {
    read: ['customers:read', 'operations:read'],
    write: ['loyalty:manage', 'loyalty:redeem'],
  },
  coupons: {
    read: ['operations:read'],
    write: ['coupons:manage', 'operations:create'],
  },
  campaigns: { read: [], write: ['campaigns:manage'] },
  'cash-drawer': {
    read: ['billing:read_invoice', 'analytics:view'],
    write: ['billing:process_payment'],
  },
  receipts: {
    read: ['billing:read_invoice'],
    write: ['billing:create_invoice'],
  },
  tax: {
    read: ['analytics:view'],
    write: ['billing:create_invoice', 'business:manage_settings'],
  },
  accounting: { read: ['analytics:view'], write: ['analytics:export'] },
  'purchase-orders': {
    read: ['inventory:read', 'inventory:view_cost'],
    write: ['inventory:create', 'inventory:update', 'inventory:manage_stock'],
  },
  subscription: {
    read: ['billing:read_invoice', 'business:read'],
    write: ['billing:manage_subscriptions'],
  },
  franchise: {
    read: ['franchise:read', 'franchise:view_franchise_analytics'],
    write: [
      'franchise:create',
      'franchise:update',
      'franchise:delete',
      'franchise:manage_businesses',
      'franchise:manage_franchise_staff',
      'franchise:manage_franchise_billing',
    ],
  },
  'staff-schedule': {
    read: ['staff:view_attendance'],
    write: ['staff:manage', 'staff:manage_shifts'],
  },
  notifications: { read: ['business:read'], write: ['business:update'] },
  announcements: { read: ['business:read'], write: ['business:update'] },
  reviews: { read: ['catalog:read'], write: ['catalog:update'] },
  qr: {
    read: ['business:read'],
    write: ['business:manage_settings', 'restaurant:manage_tables'],
  },
  onboarding: { read: ['business:read'], write: ['business:manage_settings'] },
};

/**
 * Every permission that changes something. The rest of `VALID_PERMISSIONS`
 * only reads. Exports of customer data and the accounting export count as
 * writes: they hand data out of the business, which "Read only" doesn't mean.
 */
export const WRITE_PERMISSIONS: ReadonlySet<string> = new Set([
  ...Object.values(SCOPE_PERMISSIONS).flatMap((s) => s.write),
  'business:create',
  'business:update',
  'business:delete',
  'business:manage_settings',
  'business:manage_staff',
  'business:manage_inventory',
  'billing:create_invoice',
  'billing:manage_subscriptions',
  'analytics:share',
  'staff:assign_to_operation',
]);

export function isWritePermission(permission: string): boolean {
  return WRITE_PERMISSIONS.has(permission);
}

/** True when the key may run state-changing tools in `scope` (BE-KEY-09). */
export function scopeHasWriteAccess(scope: string, permissions: readonly string[]): boolean {
  const entry = SCOPE_PERMISSIONS[scope as Exclude<McpScope, 'destructive'>];
  if (!entry) return false;
  return entry.write.some((p) => permissions.includes(p));
}

/** A key's access in one line of the list ("Read only", "Read and write"). */
export type ApiKeyAccessLevel = 'read' | 'write';
export function apiKeyAccessLevel(permissions: readonly string[]): ApiKeyAccessLevel {
  return permissions.some(isWritePermission) ? 'write' : 'read';
}

// ── Labels (BE-KEY-10) ─────────────────────────────────────────────────

export const API_KEY_SCOPE_LABELS: Readonly<Record<McpScope, string>> = {
  orders: 'Orders',
  menu: 'Menu',
  tables: 'Tables',
  inventory: 'Inventory',
  payments: 'Payments',
  analytics: 'Analytics',
  team: 'Team',
  expenses: 'Expenses',
  search: 'Search',
  customers: 'Customers',
  reservations: 'Reservations',
  waitlist: 'Waitlist',
  delivery: 'Delivery',
  kitchen: 'Kitchen',
  loyalty: 'Loyalty',
  coupons: 'Coupons',
  campaigns: 'Campaigns',
  'cash-drawer': 'Cash drawer',
  receipts: 'Receipts',
  tax: 'Tax',
  accounting: 'Accounting',
  'purchase-orders': 'Purchase orders',
  subscription: 'Subscription',
  franchise: 'Franchise',
  'staff-schedule': 'Staff schedule',
  notifications: 'Notifications',
  announcements: 'Announcements',
  reviews: 'Reviews',
  qr: 'QR codes',
  onboarding: 'Onboarding',
  destructive: 'Destructive actions',
};

/** Scopes whose label follows the business type's vocabulary. */
const SCOPE_RESOURCE: Partial<Record<McpScope, string>> = {
  orders: 'operations',
  menu: 'catalog',
};

const RESOURCE_FALLBACK_LABELS: Record<string, string> = {
  operations: 'Orders',
  catalog: 'Menu',
  scheduling: 'Bookings',
  inventory: 'Inventory',
  billing: 'Billing',
  analytics: 'Analytics',
  business: 'Business',
  expense: 'Expenses',
  staff: 'Staff',
  franchise: 'Franchise',
  restaurant: 'Floor and menu',
  customers: 'Customers',
  loyalty: 'Loyalty',
  coupons: 'Coupons',
  campaigns: 'Campaigns',
};

/** The action half of a permission, as a person reads it. */
const ACTION_LABELS: Record<string, string> = {
  create: 'Create',
  read: 'View',
  update: 'Edit',
  delete: 'Delete',
  cancel: 'Cancel',
  complete: 'Complete',
  view_all: 'View everyone’s',
  publish: 'Publish',
  reserve: 'Reserve',
  manage: 'Manage',
  manage_stock: 'Adjust stock',
  view_cost: 'View costs',
  create_invoice: 'Create invoices',
  read_invoice: 'View invoices and payments',
  process_payment: 'Take payments',
  refund: 'Refund',
  view_reports: 'View reports',
  view: 'View',
  export: 'Export',
  advanced_reporting: 'Advanced reports',
  share: 'Share',
  manage_settings: 'Change settings',
  approve: 'Approve',
  reject: 'Reject',
  view_analytics: 'View analytics',
  manage_staff: 'Manage staff',
  manage_inventory: 'Manage inventory',
  manage_subscriptions: 'Manage subscription',
  view_attendance: 'View attendance',
  manage_shifts: 'Manage shifts',
  assign_to_operation: 'Assign to work',
  manage_businesses: 'Manage locations',
  manage_franchise_staff: 'Manage franchise staff',
  view_franchise_analytics: 'View franchise analytics',
  manage_franchise_billing: 'Manage franchise billing',
  manage_tables: 'Manage tables',
  manage_menu: 'Manage menu',
  write: 'Edit',
  consent: 'Record consent',
  redeem: 'Redeem points',
};

function humanise(slug: string): string {
  const words = slug.replace(/[-_]/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function apiKeyResourceLabel(businessType: string, resource: string): string {
  const typed = getResourceLabel(businessType, resource);
  if (typed !== resource) return typed;
  return RESOURCE_FALLBACK_LABELS[resource] ?? humanise(resource);
}

export function apiKeyScopeLabel(businessType: string, scope: string): string {
  const resource = SCOPE_RESOURCE[scope as McpScope];
  if (resource) {
    const typed = getResourceLabel(businessType, resource);
    if (typed !== resource) return typed;
  }
  return API_KEY_SCOPE_LABELS[scope as McpScope] ?? humanise(scope);
}

export function apiKeyPermissionLabel(permission: string): string {
  const action = permission.split(':')[1] ?? permission;
  return ACTION_LABELS[action] ?? humanise(action);
}

export interface ApiKeyCatalogueScope {
  readonly id: string;
  readonly label: string;
  /** Feature-registry slug the scope depends on, if any. */
  readonly feature: string | null;
  readonly destructive: boolean;
  readonly read: readonly string[];
  readonly write: readonly string[];
}

export interface ApiKeyCataloguePermission {
  readonly id: string;
  readonly label: string;
  readonly resource: string;
  readonly resourceLabel: string;
  readonly access: ApiKeyAccessLevel;
}

export interface ApiKeyCatalogue {
  readonly scopes: readonly ApiKeyCatalogueScope[];
  readonly permissions: readonly ApiKeyCataloguePermission[];
  readonly limit: number;
  readonly defaultExpiryDays: number;
  readonly maxExpiryDays: number;
}

/** Everything the create form labels, in the business type's vocabulary. */
export function buildApiKeyCatalogue(businessType: string): ApiKeyCatalogue {
  const scopes: ApiKeyCatalogueScope[] = FEATURE_SCOPES.map((id) => {
    const entry = SCOPE_PERMISSIONS[id as Exclude<McpScope, 'destructive'>];
    return {
      id,
      label: apiKeyScopeLabel(businessType, id),
      feature: SCOPE_FEATURES[id] ?? null,
      destructive: false,
      read: entry?.read ?? [],
      write: entry?.write ?? [],
    };
  });
  scopes.push({
    id: DESTRUCTIVE_SCOPE,
    label: API_KEY_SCOPE_LABELS.destructive,
    feature: null,
    destructive: true,
    read: [],
    write: [],
  });
  const permissions: ApiKeyCataloguePermission[] = VALID_PERMISSIONS.map((id) => {
    const resource = id.split(':')[0] ?? id;
    return {
      id,
      label: apiKeyPermissionLabel(id),
      resource,
      resourceLabel: apiKeyResourceLabel(businessType, resource),
      access: isWritePermission(id) ? 'write' : 'read',
    };
  });
  return {
    scopes,
    permissions,
    limit: API_KEY_LIMIT,
    defaultExpiryDays: API_KEY_DEFAULT_EXPIRY_DAYS,
    maxExpiryDays: API_KEY_MAX_EXPIRY_DAYS,
  };
}
