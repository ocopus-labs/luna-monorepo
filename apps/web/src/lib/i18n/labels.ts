import { m } from '@ocopus/i18n/messages';
import { getLocale } from '@ocopus/i18n/runtime';

/**
 * Words for the stable ids `@ocopus/domain` and the account area define
 * (i18n-plan §7.4). The domain keeps its English `label` (documentation, the
 * API, the hub runtime and the English UI, including per-business-type
 * feature labels); other languages look the id up here. Static maps, never
 * `m[key]`, so a chunk only carries the messages it names.
 *
 * Each helper reads `getLocale()`, so a call in markup or a `$derived`
 * follows a language change.
 */

type Message = () => string;

const NAV_ITEMS: Readonly<Record<string, Message>> = {
  dashboard: m.nav_dashboard,
  assistant: m.nav_assistant,
  pos: m.nav_pos,
  orders: m.nav_orders,
  kds: m.nav_kds,
  tables: m.nav_tables,
  reservations: m.nav_reservations,
  waitlist: m.nav_waitlist,
  delivery: m.nav_delivery,
  appointments: m.nav_appointments,
  menu: m.nav_menu,
  inventory: m.nav_inventory,
  customers: m.nav_customers,
  loyalty: m.nav_loyalty,
  coupons: m.nav_coupons,
  campaigns: m.nav_campaigns,
  reviews: m.nav_reviews,
  payments: m.nav_payments,
  'cash-drawer': m.nav_cash_drawer,
  expenses: m.nav_expenses,
  gst: m.nav_gst,
  exports: m.nav_exports,
  analytics: m.nav_analytics,
  reports: m.nav_reports,
  team: m.nav_team,
  settings: m.nav_settings,
};

const NAV_GROUPS: Readonly<Record<string, Message>> = {
  overview: m.nav_group_overview,
  operations: m.nav_group_operations,
  catalog: m.nav_group_catalog,
  customers: m.nav_group_customers,
  finance: m.nav_group_finance,
  team: m.nav_group_team,
  settings: m.nav_group_settings,
};

/** Account area items, by href (`lib/account/nav.ts`). */
const ACCOUNT_ITEMS: Readonly<Record<string, { label: Message; short?: Message }>> = {
  '/dashboard': { label: m.shell_account_businesses, short: m.common_home },
  '/dashboard/settings': { label: m.shell_account_profile },
  '/dashboard/security': { label: m.shell_account_security },
  '/dashboard/notifications': { label: m.shell_account_notifications },
  '/dashboard/privacy': { label: m.shell_account_privacy, short: m.shell_account_privacy_short },
  '/dashboard/billing': { label: m.shell_account_billing, short: m.shell_account_billing_short },
  '/dashboard/device': { label: m.shell_account_device, short: m.shell_account_device_short },
};

const ACCOUNT_GROUPS: Readonly<Record<string, Message>> = {
  account: m.shell_account_group_account,
  billing: m.shell_account_group_billing,
  device: m.shell_account_group_app,
};

const ROLES: Readonly<Record<string, Message>> = {
  franchise_owner: m.shell_role_franchise_owner,
  restaurant_owner: m.shell_role_restaurant_owner,
  manager: m.shell_role_manager,
  staff: m.shell_role_staff,
  accountant: m.shell_role_accountant,
};

/** English keeps the domain's own words (per-type feature labels included). */
function pick(english: string, translated: Message | undefined): string {
  return getLocale() === 'en' || !translated ? english : translated();
}

export function navItemLabel(item: { readonly id: string; readonly label: string }): string {
  return pick(item.label, NAV_ITEMS[item.id]);
}

export function navGroupLabel(group: { readonly id: string; readonly label: string }): string {
  return pick(group.label, NAV_GROUPS[group.id]);
}

export function accountItemLabel(item: { readonly href: string; readonly label: string }): string {
  return pick(item.label, ACCOUNT_ITEMS[item.href]?.label);
}

/** The bottom nav's shorter label. */
export function accountItemShort(item: {
  readonly href: string;
  readonly label: string;
  readonly short?: string;
}): string {
  const words = ACCOUNT_ITEMS[item.href];
  return pick(item.short ?? item.label, words?.short ?? words?.label);
}

export function accountGroupLabel(group: {
  readonly id: string;
  readonly label: string | null;
}): string | undefined {
  if (group.label === null) return undefined;
  return pick(group.label, ACCOUNT_GROUPS[group.id]);
}

/** A business role's name (the switcher, the user menu); `english` is the domain's. */
export function roleName(role: string | null | undefined, english: string): string {
  return pick(english, role ? ROLES[role] : undefined);
}
