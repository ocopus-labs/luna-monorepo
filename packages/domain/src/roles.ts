/**
 * User Roles - Proper Hierarchy
 *
 * SUPER_ADMIN (Platform Owner)
 * ├── Manage all franchises
 * ├── Manage subscriptions & billing
 * ├── Manage users across platform
 * └── View platform analytics
 *
 * FRANCHISE_OWNER (Franchise Owner)
 * ├── Manage multiple restaurants in their franchise
 * ├── Manage franchise staff
 * ├── Manage franchise billing
 * └── View franchise analytics
 *
 * RESTAURANT_OWNER (Single Restaurant Owner)
 * ├── Manage their restaurant
 * ├── Manage restaurant staff
 * └── View restaurant analytics
 *
 * MANAGER (Restaurant Manager)
 * ├── Day-to-day operations
 * ├── Staff management (limited)
 * └── Order & payment processing
 *
 * STAFF (Restaurant Staff)
 * └── Order & basic operations
 *
 * ACCOUNTANT (finance, read-only on operations)
 *
 * There is no business VIEWER role: it was removed (decision 2026-10-07).
 */

export const USER_ROLES = {
  SUPER_ADMIN: 'super_admin',
  FRANCHISE_OWNER: 'franchise_owner',
  RESTAURANT_OWNER: 'restaurant_owner',
  MANAGER: 'manager',
  STAFF: 'staff',
  ACCOUNTANT: 'accountant',
} as const;

export type UserRole = (typeof USER_ROLES)[keyof typeof USER_ROLES];

/**
 * Generic Business Resource Actions
 * Works across all business types (restaurants, salons, gyms, etc.)
 * Defines all available actions for each resource
 */
export const PERMISSIONS = {
  // ==================== PLATFORM MANAGEMENT ====================
  // Super Admin only - manages entire platform
  PLATFORM: {
    MANAGE_FRANCHISES: 'platform:manage_franchises',
    MANAGE_SUBSCRIPTIONS: 'platform:manage_subscriptions',
    MANAGE_BILLING: 'platform:manage_billing',
    VIEW_PLATFORM_ANALYTICS: 'platform:view_platform_analytics',
    MANAGE_PLATFORM_USERS: 'platform:manage_platform_users',
    MANAGE_SYSTEM_SETTINGS: 'platform:manage_system_settings',
  },

  // ==================== FRANCHISE MANAGEMENT ====================
  // Franchise Owner - manages franchise & multiple businesses
  FRANCHISE: {
    CREATE: 'franchise:create',
    READ: 'franchise:read',
    UPDATE: 'franchise:update',
    DELETE: 'franchise:delete',
    MANAGE_BUSINESSES: 'franchise:manage_businesses', // Generic: replaces "manage_restaurants"
    MANAGE_FRANCHISE_STAFF: 'franchise:manage_franchise_staff',
    VIEW_FRANCHISE_ANALYTICS: 'franchise:view_franchise_analytics',
    MANAGE_FRANCHISE_BILLING: 'franchise:manage_franchise_billing',
  },

  // ==================== BUSINESS MANAGEMENT ====================
  // Business Owner - manages their business (restaurant, salon, gym, etc.)
  BUSINESS: {
    CREATE: 'business:create',
    READ: 'business:read',
    UPDATE: 'business:update',
    DELETE: 'business:delete',
    MANAGE_SETTINGS: 'business:manage_settings',
    VIEW_ANALYTICS: 'business:view_analytics',
    MANAGE_STAFF: 'business:manage_staff',
    MANAGE_INVENTORY: 'business:manage_inventory',
  },

  // ==================== USER MANAGEMENT ====================
  USER: {
    CREATE: 'user:create',
    READ: 'user:read',
    UPDATE: 'user:update',
    DELETE: 'user:delete',
    BAN: 'user:ban',
    UNBAN: 'user:unban',
    GRANT_PERMISSION: 'user:grant_permission',
    REVOKE_PERMISSION: 'user:revoke_permission',
  },

  // ==================== OPERATIONS ====================
  // Generic operations (Orders/Services/Appointments depending on business type)
  OPERATIONS: {
    CREATE: 'operations:create',
    READ: 'operations:read',
    UPDATE: 'operations:update',
    CANCEL: 'operations:cancel',
    COMPLETE: 'operations:complete',
    VIEW_ALL: 'operations:view_all',
  },

  // ==================== BILLING & PAYMENTS ====================
  BILLING: {
    CREATE_INVOICE: 'billing:create_invoice',
    READ_INVOICE: 'billing:read_invoice',
    PROCESS_PAYMENT: 'billing:process_payment',
    REFUND: 'billing:refund',
    VIEW_REPORTS: 'billing:view_reports',
    MANAGE_SUBSCRIPTIONS: 'billing:manage_subscriptions',
  },

  // ==================== CATALOG/MENU MANAGEMENT ====================
  // Generic: Menu (Restaurant), Services (Salon), Classes (Gym), etc.
  CATALOG: {
    CREATE: 'catalog:create',
    READ: 'catalog:read',
    UPDATE: 'catalog:update',
    DELETE: 'catalog:delete',
    PUBLISH: 'catalog:publish',
  },

  // ==================== INVENTORY MANAGEMENT ====================
  INVENTORY: {
    CREATE: 'inventory:create',
    READ: 'inventory:read',
    UPDATE: 'inventory:update',
    DELETE: 'inventory:delete',
    /** Add stock (STAFF without a cost). */
    MANAGE_STOCK: 'inventory:manage_stock',
    /** Log waste with a reason. */
    WASTE: 'inventory:waste',
    /** Remove stock or set it absolutely (MANAGER+). */
    ADJUST: 'inventory:adjust',
    /** Enter stock-count lines (phase B). */
    COUNT: 'inventory:count',
    /** Post a stock count and approve its variances (phase B). */
    POST_COUNT: 'inventory:post_count',
    /** See costs, values and food cost (D19). */
    VIEW_COST: 'inventory:view_cost',
    /** Export the stock list. */
    EXPORT: 'inventory:export',
  },

  // ==================== CUSTOMERS (customers-brief §3, BE-CUS-16) ====================
  // The per-business customer list (Members for a gym, Patients for a clinic).
  // REST gates these routes on `CUSTOMER_PII_ROLES` / `CUSTOMER_MANAGER_ROLES`;
  // MCP and the assistant check these permissions, so the two agree.
  CUSTOMERS: {
    /** List, search and open a profile (decrypted PII). Not ACCOUNTANT. */
    READ: 'customers:read',
    /** Create and edit a customer. */
    WRITE: 'customers:write',
    /** CSV export, data-subject export, erase, merge, delete (MANAGER+). */
    EXPORT: 'customers:export',
    /** Record or withdraw marketing consent (MANAGER+). */
    CONSENT: 'customers:consent',
  },

  LOYALTY: {
    /** Redeem points on a bill. */
    REDEEM: 'loyalty:redeem',
    /** Programme settings, tiers, promotions, referrals, adjustments, leaderboard (MANAGER+). */
    MANAGE: 'loyalty:manage',
  },

  COUPONS: {
    /** Create, edit and delete coupons (MANAGER+). */
    MANAGE: 'coupons:manage',
  },

  CAMPAIGNS: {
    /** Segments and campaigns: create, send, delete (MANAGER+). */
    MANAGE: 'campaigns:manage',
  },

  // ==================== SCHEDULING ====================
  // Generic: Tables (Restaurant), Appointments (Salon), Class Slots (Gym), etc.
  SCHEDULING: {
    CREATE: 'scheduling:create',
    READ: 'scheduling:read',
    UPDATE: 'scheduling:update',
    DELETE: 'scheduling:delete',
    RESERVE: 'scheduling:reserve',
    MANAGE: 'scheduling:manage',
  },

  // ==================== EXPENSE MANAGEMENT ====================
  EXPENSE: {
    CREATE: 'expense:create',
    READ: 'expense:read',
    UPDATE: 'expense:update',
    DELETE: 'expense:delete',
    APPROVE: 'expense:approve',
    REJECT: 'expense:reject',
  },

  // ==================== ANALYTICS & REPORTING ====================
  ANALYTICS: {
    VIEW: 'analytics:view',
    EXPORT: 'analytics:export',
    SHARE: 'analytics:share',
    ADVANCED_REPORTING: 'analytics:advanced_reporting',
  },

  // ==================== STAFF MANAGEMENT ====================
  STAFF: {
    MANAGE: 'staff:manage',
    VIEW_ATTENDANCE: 'staff:view_attendance',
    MANAGE_SHIFTS: 'staff:manage_shifts',
    ASSIGN_TO_OPERATION: 'staff:assign_to_operation', // Generic: assign to order/appointment/class
  },

  // ==================== BUSINESS-TYPE SPECIFIC ====================
  // For operations specific to certain business types
  RESTAURANT: {
    MANAGE_TABLES: 'restaurant:manage_tables',
    MANAGE_MENU: 'restaurant:manage_menu',
  },

  SALON: {
    MANAGE_SERVICES: 'salon:manage_services',
    MANAGE_APPOINTMENTS: 'salon:manage_appointments',
    MANAGE_STYLISTS: 'salon:manage_stylists',
  },

  GYM: {
    MANAGE_MEMBERSHIPS: 'gym:manage_memberships',
    MANAGE_CLASSES: 'gym:manage_classes',
    MANAGE_ATTENDANCE: 'gym:manage_attendance',
  },
} as const;

/**
 * Role-Based Permission Mapping
 * Defines which permissions each role has
 * Works across all business types (restaurants, salons, gyms, etc.)
 */
export const ROLE_PERMISSIONS: Record<UserRole, string[]> = {
  [USER_ROLES.SUPER_ADMIN]: [
    // Super admin has all platform and franchise management permissions
    ...Object.values(PERMISSIONS.PLATFORM),
    ...Object.values(PERMISSIONS.FRANCHISE),
    ...Object.values(PERMISSIONS.USER),
    ...Object.values(PERMISSIONS.BUSINESS),
    ...Object.values(PERMISSIONS.OPERATIONS),
    ...Object.values(PERMISSIONS.BILLING),
    ...Object.values(PERMISSIONS.CATALOG),
    ...Object.values(PERMISSIONS.INVENTORY),
    ...Object.values(PERMISSIONS.CUSTOMERS),
    ...Object.values(PERMISSIONS.LOYALTY),
    ...Object.values(PERMISSIONS.COUPONS),
    ...Object.values(PERMISSIONS.CAMPAIGNS),
    ...Object.values(PERMISSIONS.SCHEDULING),
    ...Object.values(PERMISSIONS.EXPENSE),
    ...Object.values(PERMISSIONS.ANALYTICS),
    ...Object.values(PERMISSIONS.STAFF),
    // Business-type specific
    ...Object.values(PERMISSIONS.RESTAURANT),
    ...Object.values(PERMISSIONS.SALON),
    ...Object.values(PERMISSIONS.GYM),
  ],

  [USER_ROLES.FRANCHISE_OWNER]: [
    // Franchise owner manages all businesses within their franchise
    PERMISSIONS.FRANCHISE.READ,
    PERMISSIONS.FRANCHISE.UPDATE,
    PERMISSIONS.FRANCHISE.MANAGE_BUSINESSES,
    PERMISSIONS.FRANCHISE.MANAGE_FRANCHISE_STAFF,
    PERMISSIONS.FRANCHISE.VIEW_FRANCHISE_ANALYTICS,
    PERMISSIONS.FRANCHISE.MANAGE_FRANCHISE_BILLING,
    PERMISSIONS.USER.CREATE,
    PERMISSIONS.USER.READ,
    PERMISSIONS.USER.UPDATE,
    PERMISSIONS.USER.BAN,
    PERMISSIONS.USER.UNBAN,
    ...Object.values(PERMISSIONS.BUSINESS),
    ...Object.values(PERMISSIONS.OPERATIONS),
    ...Object.values(PERMISSIONS.BILLING),
    ...Object.values(PERMISSIONS.CATALOG),
    ...Object.values(PERMISSIONS.INVENTORY),
    ...Object.values(PERMISSIONS.CUSTOMERS),
    ...Object.values(PERMISSIONS.LOYALTY),
    ...Object.values(PERMISSIONS.COUPONS),
    ...Object.values(PERMISSIONS.CAMPAIGNS),
    ...Object.values(PERMISSIONS.SCHEDULING),
    ...Object.values(PERMISSIONS.EXPENSE),
    ...Object.values(PERMISSIONS.ANALYTICS),
    ...Object.values(PERMISSIONS.STAFF),
    // Business-type specific
    ...Object.values(PERMISSIONS.RESTAURANT),
    ...Object.values(PERMISSIONS.SALON),
    ...Object.values(PERMISSIONS.GYM),
  ],

  [USER_ROLES.RESTAURANT_OWNER]: [
    // Restaurant owner manages their business
    PERMISSIONS.BUSINESS.READ,
    PERMISSIONS.BUSINESS.UPDATE,
    PERMISSIONS.BUSINESS.MANAGE_SETTINGS,
    PERMISSIONS.BUSINESS.VIEW_ANALYTICS,
    PERMISSIONS.BUSINESS.MANAGE_STAFF,
    PERMISSIONS.BUSINESS.MANAGE_INVENTORY,
    ...Object.values(PERMISSIONS.OPERATIONS),
    ...Object.values(PERMISSIONS.BILLING),
    ...Object.values(PERMISSIONS.CATALOG),
    ...Object.values(PERMISSIONS.INVENTORY),
    ...Object.values(PERMISSIONS.CUSTOMERS),
    ...Object.values(PERMISSIONS.LOYALTY),
    ...Object.values(PERMISSIONS.COUPONS),
    ...Object.values(PERMISSIONS.CAMPAIGNS),
    ...Object.values(PERMISSIONS.SCHEDULING),
    ...Object.values(PERMISSIONS.EXPENSE),
    ...Object.values(PERMISSIONS.ANALYTICS),
    PERMISSIONS.STAFF.MANAGE,
    PERMISSIONS.STAFF.VIEW_ATTENDANCE,
    PERMISSIONS.STAFF.MANAGE_SHIFTS,
    PERMISSIONS.STAFF.ASSIGN_TO_OPERATION,
    // Business-type specific
    ...Object.values(PERMISSIONS.RESTAURANT),
    ...Object.values(PERMISSIONS.SALON),
    ...Object.values(PERMISSIONS.GYM),
  ],

  [USER_ROLES.MANAGER]: [
    // Manager handles day-to-day operations
    PERMISSIONS.BUSINESS.READ,
    PERMISSIONS.OPERATIONS.CREATE,
    PERMISSIONS.OPERATIONS.READ,
    PERMISSIONS.OPERATIONS.UPDATE,
    PERMISSIONS.OPERATIONS.COMPLETE,
    PERMISSIONS.OPERATIONS.CANCEL,
    PERMISSIONS.BILLING.CREATE_INVOICE,
    PERMISSIONS.BILLING.READ_INVOICE,
    PERMISSIONS.BILLING.PROCESS_PAYMENT,
    PERMISSIONS.CATALOG.READ,
    PERMISSIONS.CATALOG.UPDATE,
    PERMISSIONS.INVENTORY.CREATE,
    PERMISSIONS.INVENTORY.READ,
    PERMISSIONS.INVENTORY.UPDATE,
    PERMISSIONS.INVENTORY.MANAGE_STOCK,
    PERMISSIONS.INVENTORY.WASTE,
    PERMISSIONS.INVENTORY.ADJUST,
    PERMISSIONS.INVENTORY.COUNT,
    PERMISSIONS.INVENTORY.POST_COUNT,
    PERMISSIONS.INVENTORY.VIEW_COST,
    PERMISSIONS.INVENTORY.EXPORT,
    // Customers, loyalty, coupons and campaigns: all of it (customers-brief §3).
    ...Object.values(PERMISSIONS.CUSTOMERS),
    ...Object.values(PERMISSIONS.LOYALTY),
    ...Object.values(PERMISSIONS.COUPONS),
    ...Object.values(PERMISSIONS.CAMPAIGNS),
    PERMISSIONS.SCHEDULING.READ,
    PERMISSIONS.SCHEDULING.UPDATE,
    PERMISSIONS.SCHEDULING.RESERVE,
    PERMISSIONS.EXPENSE.READ,
    PERMISSIONS.EXPENSE.CREATE,
    PERMISSIONS.ANALYTICS.VIEW,
    PERMISSIONS.STAFF.VIEW_ATTENDANCE,
    PERMISSIONS.STAFF.ASSIGN_TO_OPERATION,
    // Business-type specific
    PERMISSIONS.RESTAURANT.MANAGE_TABLES,
    PERMISSIONS.SALON.MANAGE_APPOINTMENTS,
    PERMISSIONS.GYM.MANAGE_ATTENDANCE,
  ],

  [USER_ROLES.STAFF]: [
    // Staff has basic operational access
    PERMISSIONS.OPERATIONS.CREATE,
    PERMISSIONS.OPERATIONS.READ,
    PERMISSIONS.OPERATIONS.UPDATE,
    PERMISSIONS.OPERATIONS.COMPLETE,
    PERMISSIONS.BILLING.READ_INVOICE,
    PERMISSIONS.CATALOG.READ,
    // Inventory-brief §3: STAFF add stock (no cost), log waste and count;
    // remove/adjust and costs are MANAGER+.
    PERMISSIONS.INVENTORY.READ,
    PERMISSIONS.INVENTORY.MANAGE_STOCK,
    PERMISSIONS.INVENTORY.WASTE,
    PERMISSIONS.INVENTORY.COUNT,
    // Customers-brief §3: STAFF look up, create and edit customers and redeem
    // points on a bill; export, erase, merge, consent, loyalty settings,
    // coupons and campaigns are MANAGER+.
    PERMISSIONS.CUSTOMERS.READ,
    PERMISSIONS.CUSTOMERS.WRITE,
    PERMISSIONS.LOYALTY.REDEEM,
    PERMISSIONS.SCHEDULING.READ,
    PERMISSIONS.SCHEDULING.RESERVE,
    // Staff read and add expenses (finance-brief §3), so the assistant/MCP
    // tools match the REST routes; approving stays MANAGER+.
    PERMISSIONS.EXPENSE.READ,
    PERMISSIONS.EXPENSE.CREATE,
    // Business-type specific
    PERMISSIONS.RESTAURANT.MANAGE_TABLES,
    PERMISSIONS.SALON.MANAGE_APPOINTMENTS,
    PERMISSIONS.GYM.MANAGE_ATTENDANCE,
  ],

  [USER_ROLES.ACCOUNTANT]: [
    // Accountant is read-only plus exports (finance-brief D3, BE-FIN-17): the
    // API refuses every accountant write on payments, the drawer and
    // expenses, so no default grants one the permission editor would offer.
    PERMISSIONS.OPERATIONS.READ,
    PERMISSIONS.BILLING.READ_INVOICE,
    PERMISSIONS.BILLING.VIEW_REPORTS,
    PERMISSIONS.EXPENSE.READ,
    PERMISSIONS.ANALYTICS.VIEW,
    PERMISSIONS.ANALYTICS.EXPORT,
    // Inventory read + export with costs (inventory-brief §3), no writes.
    PERMISSIONS.INVENTORY.READ,
    PERMISSIONS.INVENTORY.VIEW_COST,
    PERMISSIONS.INVENTORY.EXPORT,
    // No customers:* / loyalty:* / coupons:* / campaigns:* (customers-brief
    // §3, BE-CUS-16): REST refuses ACCOUNTANT the customer list and profiles,
    // so MCP and the assistant must too.
  ],
};

/**
 * Check if a role has a specific permission
 */
export function hasPermission(role: UserRole, permission: string): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

/**
 * Get all permissions for a role
 */
export function getRolePermissions(role: UserRole): string[] {
  return ROLE_PERMISSIONS[role] || [];
}

/**
 * Get role display name
 */
export function getRoleDisplayName(role: UserRole): string {
  const displayNames: Record<UserRole, string> = {
    [USER_ROLES.SUPER_ADMIN]: 'Super Admin',
    [USER_ROLES.FRANCHISE_OWNER]: 'Franchise Owner',
    [USER_ROLES.RESTAURANT_OWNER]: 'Restaurant Owner',
    [USER_ROLES.MANAGER]: 'Manager',
    [USER_ROLES.STAFF]: 'Staff',
    [USER_ROLES.ACCOUNTANT]: 'Accountant',
  };
  return displayNames[role] || role;
}

/**
 * Check if a role is an admin role
 */
export function isAdminRole(role: string): boolean {
  return role === USER_ROLES.SUPER_ADMIN || role === USER_ROLES.FRANCHISE_OWNER;
}

/**
 * Roles that own a business: may change the role or status of a MANAGER or
 * above, and count towards the "last active owner" protection.
 */
export const OWNER_ROLES: readonly UserRole[] = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
];

/**
 * Roles that may use the assistant (`/agent/*`, PRD 15 §2, brief D2).
 *
 * ACCOUNTANT is excluded: the assistant's whole surface is tool calls against
 * live business data, and one approval click can turn a session into a write.
 * The API guards every agent route with this list and the tool layer gives any
 * other role an empty tool set; the web hides the nav entry from the same list.
 */
// A literal tuple (`as const`), not `UserRole[]`: the capability generator
// evaluates `@BusinessRoles(...AGENT_ROLES)` from the declared type.
export const AGENT_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.STAFF,
] as const satisfies readonly UserRole[];

/**
 * Roles that may read the whole business's assistant usage
 * (`GET /agent/usage?scope=business`): the bill-payers. Same set as
 * `OWNER_ROLES`, named for what it decides. Also drives `canManage` on
 * `/agent/status` (upgrade and Features links).
 */
export const AGENT_MANAGE_ROLES: readonly UserRole[] = OWNER_ROLES;

/** Roles that manage API keys (`/api-keys`, PRD 15 §2). */
export const API_KEY_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const satisfies readonly UserRole[];

export function isAgentRole(role: string): boolean {
  return (AGENT_ROLES as readonly string[]).includes(role);
}

/**
 * Roles that may see decrypted customer PII: the customer list, a profile,
 * create and edit (customers-brief §3). Not ACCOUNTANT. The REST customer
 * controller uses this as its class floor; MCP checks `customers:read`, which
 * exactly these roles hold.
 */
export const CUSTOMER_PII_ROLES: readonly UserRole[] = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.STAFF,
];

/**
 * "M+" for customers (customers-brief §3): export, erase, data export, merge,
 * delete, consent, loyalty management, coupons and campaigns.
 */
export const CUSTOMER_MANAGER_ROLES: readonly UserRole[] = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
];

/** True for `super_admin`, `franchise_owner` and `restaurant_owner`. */
export function isOwnerRole(role: string): boolean {
  return (OWNER_ROLES as readonly string[]).includes(role);
}

/**
 * Seniority of each role, used to stop anyone acting on, or handing out, a
 * role above their own. STAFF and ACCOUNTANT share a rung: neither can manage
 * the other, and both sit below MANAGER. Unknown roles rank 0 (fail closed).
 */
export const ROLE_RANK: Readonly<Record<UserRole, number>> = {
  [USER_ROLES.SUPER_ADMIN]: 6,
  [USER_ROLES.FRANCHISE_OWNER]: 5,
  [USER_ROLES.RESTAURANT_OWNER]: 4,
  [USER_ROLES.MANAGER]: 3,
  [USER_ROLES.ACCOUNTANT]: 2,
  [USER_ROLES.STAFF]: 2,
};

export function getRoleRank(role: string): number {
  return ROLE_RANK[role as UserRole] ?? 0;
}

/**
 * Revenue figures (Q33, BE-ORD-09): MANAGER and above, and ACCOUNTANT. Every
 * other role (STAFF, or an unknown/missing role) gets operational counts
 * only; the API leaves the revenue fields out of its responses for them.
 */
export function canSeeRevenue(role: string | null | undefined): boolean {
  if (!role) return false;
  return (
    role === USER_ROLES.ACCOUNTANT ||
    getRoleRank(role) >= getRoleRank(USER_ROLES.MANAGER)
  );
}

/**
 * What a member can actually do: their role's defaults, minus anything an owner
 * revoked from them.
 *
 * `BusinessUser.permissions` is seeded from the role defaults when the
 * membership is created and then edited, so a non-empty list is the member's
 * own list. It is intersected with the role defaults rather than trusted
 * verbatim, so a string written into it (by an old privilege-escalation path,
 * or by hand) can never lift a member above their role. An empty list is the
 * schema default and falls back to the role. Owner roles always get their full
 * role defaults. Unknown roles get nothing.
 */
export function getEffectivePermissions(
  role: string,
  memberPermissions?: readonly string[] | null,
): string[] {
  const rolePermissions = ROLE_PERMISSIONS[role as UserRole];
  if (!rolePermissions) return [];
  // Owners always hold their full role. A list stored on an owner row is a
  // leftover from a previous role (e.g. staff promoted by ownership transfer)
  // and must not leave an owner unable to manage their own team (M2).
  if (isOwnerRole(role)) return [...rolePermissions];
  if (!memberPermissions?.length) return [...rolePermissions];
  const allowed = new Set(rolePermissions);
  return [...new Set(memberPermissions)].filter((p) => allowed.has(p));
}

/**
 * The business role a franchise membership confers at each of the
 * franchise's locations, or null for none, for a **company** outlet (the
 * brand owns it). Only `franchise_owner` carries location access this way;
 * an area manager's access depends on its outlet scope and a franchisee
 * outlet's `hq_access`, so callers that know the outlet use
 * {@link franchiseRoleAtOutlet} instead. Franchise `viewer` (and the legacy
 * `manager`) get no implicit location access: business VIEWER was removed
 * (decision 2026-10-07).
 */
export function mapFranchiseRoleToBusinessRole(
  franchiseRole: string,
): typeof USER_ROLES.FRANCHISE_OWNER | null {
  return franchiseRole === USER_ROLES.FRANCHISE_OWNER
    ? USER_ROLES.FRANCHISE_OWNER
    : null;
}

/** How an outlet sits in its franchise (RX-34, franchise-plan §2.1, §4). */
export interface FranchiseOutletLink {
  /** `company` (the brand owns it) | `franchisee` (a third party owns it). NULL is read as company (pre-LOC-1 rows; LOC-1 backfilled them). */
  relation: string | null;
  /** What HQ gets at a franchisee outlet: `console` (nothing at the outlet; the default) | `manager`. NULL is read as console. */
  hqAccess: string | null;
  /** Whether the outlet is in the member's area (`franchise_user_outlets`); only an `area_manager` needs it. */
  inAreaScope?: boolean;
}

/**
 * RX-34 membership mapping (franchise-plan §4 "Membership mapping"): the
 * business role a franchise membership confers at one outlet, or null.
 *
 * | franchise role  | company outlet   | franchisee + manager | franchisee + console |
 * |-----------------|------------------|----------------------|----------------------|
 * | franchise_owner | FRANCHISE_OWNER  | MANAGER              | none                 |
 * | area_manager    | MANAGER (scoped) | MANAGER (scoped)     | none                 |
 * | viewer/manager  | none             | none                 | none                 |
 *
 * So HQ can never delete a franchisee's business or touch its payment
 * credentials, billing or owners (all FRANCHISE_OWNER/owner-only), and an
 * area manager reaches only the outlets in its scope.
 */
export function franchiseRoleAtOutlet(
  franchiseRole: string,
  outlet: FranchiseOutletLink,
): typeof USER_ROLES.FRANCHISE_OWNER | typeof USER_ROLES.MANAGER | null {
  const franchisee = outlet.relation === 'franchisee';
  if (franchisee && outlet.hqAccess !== 'manager') return null;
  if (franchiseRole === USER_ROLES.FRANCHISE_OWNER) {
    return franchisee ? USER_ROLES.MANAGER : USER_ROLES.FRANCHISE_OWNER;
  }
  if (franchiseRole === 'area_manager') {
    return outlet.inAreaScope === true ? USER_ROLES.MANAGER : null;
  }
  return null;
}

/** Roles an owner or manager can hand out through Team (never an owner role). */
export const ASSIGNABLE_ROLES = [
  'manager',
  'staff',
  'accountant',
] as const;

export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

/**
 * `FranchiseUser.role` vocabulary. These are franchise-level roles, separate
 * from business roles: franchise `viewer` is the read-only franchise console
 * member (legacy `manager` reads the same, Q38) and maps to no business role
 * at locations. `area_manager` (RX-34, franchise-plan §2.7) is MANAGER at the
 * outlets in its scope (`franchise_user_outlets`), see `franchiseRoleAtOutlet`.
 */
export const FRANCHISE_ROLES = [
  'franchise_owner',
  'manager',
  'viewer',
  'area_manager',
] as const;

export type FranchiseRole = (typeof FRANCHISE_ROLES)[number];

/**
 * `User.role` (platform) vocabulary. `user` is Better Auth's `defaultRole` and
 * the value most accounts carry; it is not in `USER_ROLES`, so the admin role
 * endpoint cannot assign it yet (BE-37).
 */
export const PLATFORM_ROLES = ['user', 'franchise_owner', 'super_admin'] as const;

export type PlatformRole = (typeof PLATFORM_ROLES)[number];
