import type { CapabilityReason, CapabilityResult, RouteRef } from './can';
import { getFeatureLabel } from './feature-registry';
import { OWNER_ROLES, type UserRole } from './roles';

/**
 * The tenant nav list (PRD 00 §4.3, `FND-FR-14`, `-118`, `-119`): one ordered,
 * grouped list that the sidebar, the mobile bottom nav and the "More" sheet
 * all filter through `can()`, so they can never disagree.
 *
 * `path` is relative to the tenant base `/{business.type}/{slug}`. `icon` is a
 * Lucide icon name; the app maps it to a component. Each item names the API
 * route its page depends on, so role, feature and plan gates come from the
 * generated capability manifest instead of hand-written role lists.
 */

export type NavGroupId =
  | 'overview'
  | 'operations'
  | 'catalog'
  | 'customers'
  | 'finance'
  | 'team'
  | 'settings';

export interface NavGroup {
  readonly id: NavGroupId;
  readonly label: string;
}

export interface NavItem {
  readonly id: string;
  readonly group: NavGroupId;
  /** Static label; feature-backed items use the feature's per-type label instead. */
  readonly label: string;
  readonly path: string;
  readonly icon: string;
  /** Feature slug whose per-type label names the item and which must be enabled. */
  readonly feature?: string;
  /**
   * Take the per-type label from this feature instead of the gating one
   * (pricing v4: Inventory is gated on `simple-stock` but keeps the
   * `inventory` names, "Stock" for retail).
   */
  readonly labelFeature?: string;
  /** Keep `label` even though a feature gates the item (the waitlist rides on `reservations`). */
  readonly ownLabel?: boolean;
  readonly route: RouteRef;
  /**
   * A live count the shell shows next to the item, from a server figure
   * (never a count of a loaded page). `pendingApprovals` = the `total` of
   * `GET …/orders?status=pending_approval`, for roles that may approve.
   */
  readonly badge?: 'pendingApprovals';
}

export const NAV_GROUPS: readonly NavGroup[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'operations', label: 'Operations' },
  { id: 'catalog', label: 'Menu & stock' },
  { id: 'customers', label: 'Customers' },
  { id: 'finance', label: 'Finance' },
  { id: 'team', label: 'Team' },
  { id: 'settings', label: 'Business' },
];

/**
 * A business-scoped API route, as the capability map names it
 * (`businessRoute('menu/items', 'POST')`). Apps use this instead of writing
 * `/api/…` paths themselves.
 */
export function businessRoute(rest: string, method: RouteRef['method'] = 'GET'): RouteRef {
  return { method, path: `/api/v1/business/:businessId/${rest}` };
}

/** The business row itself (`PATCH /business/:businessId`, identity and type). */
export function businessRootRoute(method: RouteRef['method'] = 'GET'): RouteRef {
  return { method, path: '/api/v1/business/:businessId' };
}

const biz = businessRoute;

export const NAV_ITEMS: readonly NavItem[] = [
  {
    id: 'dashboard',
    group: 'overview',
    label: 'Dashboard',
    path: '/dashboard',
    icon: 'LayoutDashboard',
    // Member-readable and money-free (analytics-brief BE-ANA-07), so STAFF
    // keep Home; the money is `analytics/overview`, for revenue roles.
    route: biz('home'),
  },
  {
    id: 'assistant',
    group: 'overview',
    label: 'Assistant',
    path: '/assistant',
    // Registry name (Solar chat-round-dots); see feature-registry `ai-assistant`.
    icon: 'assistant',
    feature: 'ai-assistant',
    route: biz('agent/sessions'),
  },

  {
    id: 'pos',
    group: 'operations',
    label: 'POS',
    path: '/pos',
    icon: 'CreditCard',
    feature: 'pos',
    route: biz('orders', 'POST'),
  },
  {
    id: 'orders',
    group: 'operations',
    label: 'Orders',
    path: '/orders',
    icon: 'ClipboardList',
    feature: 'orders',
    route: biz('orders'),
    badge: 'pendingApprovals',
  },
  {
    id: 'kds',
    group: 'operations',
    label: 'Kitchen display',
    path: '/kitchen-display/orders',
    icon: 'ChefHat',
    feature: 'kds',
    route: biz('kitchen-stations'),
  },
  {
    id: 'tables',
    group: 'operations',
    label: 'Tables',
    path: '/tables',
    icon: 'Table2',
    feature: 'tables',
    route: biz('tables'),
  },
  {
    id: 'reservations',
    group: 'operations',
    label: 'Reservations',
    path: '/tables/reservations',
    icon: 'CalendarCheck',
    feature: 'reservations',
    route: biz('reservations'),
  },
  {
    id: 'waitlist',
    group: 'operations',
    label: 'Waitlist',
    path: '/tables/waitlist',
    ownLabel: true,
    icon: 'Hourglass',
    feature: 'reservations',
    route: biz('waitlist/active'),
  },
  {
    id: 'delivery',
    group: 'operations',
    label: 'Delivery',
    path: '/delivery',
    icon: 'Bike',
    feature: 'delivery',
    route: biz('delivery/active'),
  },
  {
    id: 'appointments',
    group: 'operations',
    label: 'Appointments',
    path: '/appointments',
    icon: 'CalendarClock',
    feature: 'appointments',
    route: biz('appointments'),
  },
  {
    // RX-49: Operations › Alterations (the tailoring board). STAFF too: they
    // take the garments in and hand them back.
    id: 'alterations',
    group: 'operations',
    label: 'Alterations',
    path: '/alterations',
    icon: 'Ruler',
    feature: 'alterations',
    route: biz('alterations'),
  },

  {
    id: 'menu',
    group: 'catalog',
    label: 'Menu',
    path: '/menu',
    icon: 'UtensilsCrossed',
    feature: 'menu',
    route: biz('menu'),
  },
  {
    id: 'inventory',
    group: 'catalog',
    label: 'Inventory',
    path: '/inventory',
    icon: 'Package',
    // Pricing v4: the stock screens are `simple-stock` (STARTER; FREE for
    // retail), which `inventory` covers; recipes, counts and purchase
    // orders inside the area keep their own `inventory` gates.
    feature: 'simple-stock',
    labelFeature: 'inventory',
    route: biz('inventory'),
  },

  {
    id: 'customers',
    group: 'customers',
    label: 'Customers',
    path: '/customers',
    icon: 'Contact',
    feature: 'customers',
    route: biz('customers'),
  },
  {
    id: 'loyalty',
    group: 'customers',
    label: 'Loyalty',
    path: '/loyalty',
    icon: 'Award',
    feature: 'loyalty',
    // The /loyalty overview's data: figures, weekly bars, members by tier
    // (M+ and ACCOUNTANT; top members M+ only). Customers-brief §2.1, §5.4.
    route: biz('loyalty/overview'),
  },
  {
    id: 'coupons',
    group: 'customers',
    label: 'Coupons',
    path: '/coupons',
    icon: 'TicketPercent',
    feature: 'coupons',
    route: biz('coupons'),
  },
  {
    id: 'campaigns',
    group: 'customers',
    label: 'Campaigns',
    path: '/campaigns',
    icon: 'Megaphone',
    feature: 'campaigns',
    route: biz('campaigns'),
  },
  {
    id: 'reviews',
    group: 'customers',
    label: 'Reviews',
    path: '/reviews',
    icon: 'Star',
    route: biz('reviews'),
  },

  {
    id: 'payments',
    group: 'finance',
    label: 'Payments',
    path: '/payments',
    icon: 'Wallet',
    // The summary, not the list: STAFF may read the list only as their own
    // shift (D12) and get no Payments entry, which the summary's roles say.
    route: biz('payments/summary'),
  },
  {
    id: 'cash-drawer',
    group: 'finance',
    label: 'Cash drawer',
    path: '/cash-drawer',
    icon: 'Banknote',
    route: biz('cash-drawer/current'),
  },
  {
    id: 'expenses',
    group: 'finance',
    label: 'Expenses',
    path: '/expenses',
    icon: 'Receipt',
    feature: 'expenses',
    route: biz('expenses'),
  },
  {
    id: 'gst',
    group: 'finance',
    label: 'GST',
    path: '/gst',
    icon: 'ReceiptIndianRupee',
    // The shell shows it only for a GST-registered business (finance-brief §2.1).
    route: biz('tax/gst-summary'),
  },
  {
    // RX-31: Finance › Receivables (who owes on account, ageing, receipts).
    // MANAGER+ and the accountant; STAFF never (money).
    id: 'receivables',
    group: 'finance',
    label: 'Receivables',
    path: '/receivables',
    icon: 'HandCoins',
    route: biz('receivables'),
  },
  {
    // RX-48: Finance › Gift vouchers & store credit (vouchers sold, wallets,
    // what the business owes in stored value). MANAGER+ and the accountant.
    id: 'stored-value',
    group: 'finance',
    label: 'Gift vouchers',
    path: '/stored-value',
    icon: 'Gift',
    route: biz('stored-value/summary'),
  },
  {
    // RX-30: Finance › Books (day book, ledgers, trial balance, P&L, period
    // lock). MANAGER+ and the accountant; STAFF never (money).
    id: 'books',
    group: 'finance',
    label: 'Books',
    path: '/books',
    icon: 'BookOpen',
    feature: 'accounting-ledgers',
    route: biz('ledger/overview'),
  },
  {
    id: 'exports',
    group: 'finance',
    label: 'Exports',
    path: '/exports',
    icon: 'FileDown',
    route: biz('accounting/exports'),
  },
  {
    id: 'analytics',
    group: 'finance',
    label: 'Analytics',
    path: '/dashboard/analytics',
    icon: 'ChartLine',
    feature: 'analytics',
    route: biz('analytics/sales'),
  },
  {
    id: 'reports',
    group: 'finance',
    label: 'Reports',
    path: '/dashboard/reports',
    icon: 'FileChartColumn',
    feature: 'analytics',
    // Gated by `analytics` but named on its own: without this it took the
    // feature's label and the sidebar showed "Analytics" twice.
    ownLabel: true,
    route: biz('analytics/report'),
  },

  {
    id: 'team',
    group: 'team',
    label: 'Team',
    path: '/team',
    icon: 'Users',
    feature: 'team',
    route: biz('team'),
  },

  {
    id: 'settings',
    group: 'settings',
    label: 'Settings',
    path: '/settings',
    icon: 'Settings',
    // PRD 16 SET-FR-01: the settings area opens for whoever may save business
    // settings (owners and managers). Sections inside filter further.
    route: biz('settings', 'PATCH'),
  },
];

/**
 * Bottom-nav slot preferences per role (`FND-FR-118`): the first three items
 * the caller may see fill the slots; the fourth slot is always "More".
 */
export const BOTTOM_NAV_PREFERENCES: Readonly<
  Record<UserRole, readonly string[]>
> = {
  staff: ['pos', 'orders', 'tables', 'kds', 'reservations', 'menu'],
  manager: ['dashboard', 'orders', 'pos', 'tables', 'menu'],
  restaurant_owner: ['dashboard', 'orders', 'pos', 'menu'],
  franchise_owner: ['dashboard', 'orders', 'pos', 'menu'],
  super_admin: ['dashboard', 'orders', 'pos', 'menu'],
  accountant: ['dashboard', 'payments', 'expenses', 'reports'],
};

/** At most four slots, the last always "More" (`FND-FR-118`). */
export const BOTTOM_NAV_SLOTS = 3;

export type NavVisibility = 'shown' | 'locked' | 'hidden';

export interface ResolvedNavItem extends NavItem {
  readonly visibility: Exclude<NavVisibility, 'hidden'>;
  readonly reason?: CapabilityReason;
}

export interface ResolvedNavGroup extends NavGroup {
  readonly items: readonly ResolvedNavItem[];
}

/** How a nav entry renders for a capability outcome (§4.3 table). */
export function navVisibilityFor(
  result: CapabilityResult,
  role: string,
): { visibility: NavVisibility; reason?: CapabilityReason } {
  if (result.allowed) return { visibility: 'shown' };
  switch (result.reason) {
    case 'plan':
      return {
        visibility: OWNER_ROLES.includes(role as UserRole)
          ? 'locked'
          : 'hidden',
        reason: result.reason,
      };
    case 'grace_readonly':
      return { visibility: 'shown', reason: result.reason };
    default:
      return { visibility: 'hidden', reason: result.reason };
  }
}

export function navItemLabel(item: NavItem, businessType: string): string {
  const feature = item.labelFeature ?? item.feature;
  return feature && !item.ownLabel
    ? getFeatureLabel(feature, businessType)
    : item.label;
}

/**
 * The UI capability id a nav item is evaluated under
 * (`ui-capabilities.ts`): `nav.<item id>`.
 */
export function navCapabilityId(item: Pick<NavItem, 'id'>): `nav.${string}` {
  return `nav.${item.id}`;
}

/**
 * The grouped nav from each item's capability outcome; groups with no
 * visible item disappear. `resultOf` is `can()` on the server
 * (`resolveNav`) or the evaluated capability set in a client
 * (`GET /business/:businessId/capabilities`).
 */
export function resolveNavFrom(
  resultOf: (item: NavItem) => CapabilityResult,
  role: string,
  businessType: string,
  items: readonly NavItem[] = NAV_ITEMS,
): ResolvedNavGroup[] {
  return NAV_GROUPS.map((group) => ({
    ...group,
    items: items
      .filter((item) => item.group === group.id)
      .flatMap((item): ResolvedNavItem[] => {
        const { visibility, reason } = navVisibilityFor(resultOf(item), role);
        if (visibility === 'hidden') return [];
        const resolved: ResolvedNavItem = {
          ...item,
          label: navItemLabel(item, businessType),
          visibility,
          ...(reason ? { reason } : {}),
        };
        return [resolved];
      }),
  })).filter((group) => group.items.length > 0);
}

/**
 * The bottom-nav slots before "More": the first `BOTTOM_NAV_SLOTS` items from
 * the role's preference list that the sidebar shows unlocked.
 */
export function bottomNavItems(
  groups: readonly ResolvedNavGroup[],
  role: string,
): ResolvedNavItem[] {
  const shown = new Map(
    groups
      .flatMap((g) => g.items)
      .filter((i) => i.visibility === 'shown')
      .map((i) => [i.id, i] as const),
  );
  const prefs = BOTTOM_NAV_PREFERENCES[role as UserRole] ?? [];
  const slots: ResolvedNavItem[] = [];
  for (const id of prefs) {
    const item = shown.get(id);
    if (item) slots.push(item);
    if (slots.length === BOTTOM_NAV_SLOTS) break;
  }
  return slots;
}
