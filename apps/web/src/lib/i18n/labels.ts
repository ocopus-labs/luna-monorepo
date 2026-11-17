import { m } from '@ocopus/i18n/messages';
import { getLocale } from '@ocopus/i18n/runtime';
import { noun } from '@ocopus/i18n/nouns';
import type { Vertical } from '@ocopus/domain/browser';
import {
  ITEM_STATUS_META,
  ORDER_ITEM_CANCEL_REASON_LABELS,
  ORDER_PAYMENT_STATUS_META,
  ORDER_SOURCE_LABELS,
  ORDER_STATUS_META,
  PAYMENT_STATUS_META,
  REFUND_STATUS_META,
  RESERVATION_STATUS_META,
  TABLE_STATUS_META,
  WAITLIST_STATUS_META,
  statusLabel,
  type StatusMeta,
} from '@ocopus/domain/browser';
import { SERVICE_REQUEST_COPY } from '@ocopus/domain/browser';
import { ORDER_TYPE_LABELS as ORDER_TYPE_ENGLISH } from '$lib/pos/access';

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
  books: m.nav_books,
  receivables: m.nav_receivables,
  'stored-value': m.nav_stored_value,
  alterations: m.nav_alterations,
  exports: m.nav_exports,
  analytics: m.nav_analytics,
  reports: m.nav_reports,
  team: m.nav_team,
  settings: m.nav_settings,
};

const NAV_GROUPS: Readonly<Record<string, Message>> = {
  overview: m.nav_group_overview,
  operations: m.nav_group_operations,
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
  '/dashboard/notifications': {
    label: m.shell_account_notifications,
    short: m.shell_account_notifications_short,
  },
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

/**
 * Nav entries named by the business's vertical (I18N-1) in every language:
 * the catalog is "Menu" for a restaurant, "Services" for a salon, "Products"
 * for a shop. The restaurant words are the domain's own.
 */
const VERTICAL_ITEMS: Readonly<Record<string, (vertical: Vertical) => string>> = {
  menu: (vertical) => noun('catalog', vertical),
};

export function navItemLabel(
  item: { readonly id: string; readonly label: string },
  vertical: Vertical,
): string {
  const byVertical = VERTICAL_ITEMS[item.id];
  return byVertical ? byVertical(vertical) : pick(item.label, NAV_ITEMS[item.id]);
}

export function navGroupLabel(
  group: { readonly id: string; readonly label: string },
  vertical: Vertical,
): string {
  // "Menu & stock" / "Services & stock" / "Products & stock" / "Catalog & stock".
  if (group.id === 'catalog') return m.nav_group_catalog({ vertical });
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

/**
 * Roles that own the business on screen. `franchise_owner` is granted at a
 * business only at the brand's own (company) outlets (`franchiseRoleAtOutlet`:
 * at a franchisee's outlet HQ is at most a manager), so there it is the
 * owner of that store, not a franchisee (CQ-17a, VE-8).
 */
const BUSINESS_OWNER_ROLES: ReadonlySet<string> = new Set(['restaurant_owner', 'franchise_owner']);

/**
 * A business role's name (the switcher, the user menu, the till); `english`
 * is the domain's. The one place a role becomes words (ML-6 extends it).
 *
 * Inside a business (pass its `businessType`), the owner is named by what
 * the business is: "Café Owner", "Store Owner", "Restaurant Owner", plain
 * "Owner" for a type with no word (QA ONB-10, CQ-17a A-19). The brand owner
 * at a company outlet is that store's owner too (VE-8), never "Franchise
 * Owner". Without a business (an invite, a recipient list) the role keeps
 * its own name.
 */
export function roleName(
  role: string | null | undefined,
  english: string,
  businessType?: string | null,
): string {
  if (role && businessType && BUSINESS_OWNER_ROLES.has(role))
    return m.shell_role_owner_by_type({ businessType });
  return pick(english, role ? ROLES[role] : undefined);
}

// ── Order, table and booking words (PR 2) ──────────────────────────────
// The domain's `*_STATUS_META` keeps its English labels and tones; these
// give the words in the UI language. A value with no entry falls back to the
// domain's `statusLabel` (never raw snake_case). Printed KOTs and bills stay
// English (decision D1, PR 3), so print code keeps the domain maps.

const ORDER_STATUSES: Readonly<Record<string, Message>> = {
  pending_approval: m.orders_status_pending_approval,
  active: m.orders_status_active,
  preparing: m.orders_status_preparing,
  ready: m.orders_status_ready,
  serving: m.orders_status_serving,
  completed: m.orders_status_completed,
  cancelled: m.orders_status_cancelled,
  refunded: m.orders_status_refunded,
};

const ITEM_STATUSES: Readonly<Record<string, Message>> = {
  pending: m.orders_item_status_pending,
  preparing: m.orders_status_preparing,
  ready: m.orders_status_ready,
  served: m.orders_status_serving,
  cancelled: m.orders_status_cancelled,
};

const ORDER_PAYMENT_STATUSES: Readonly<Record<string, Message>> = {
  pending: m.orders_pay_status_pending,
  partial: m.orders_pay_status_partial,
  paid: m.orders_pay_status_paid,
  partially_refunded: m.orders_pay_status_partially_refunded,
  refunded: m.orders_status_refunded,
};

const PAYMENT_STATUSES: Readonly<Record<string, Message>> = {
  pending: m.orders_payment_status_pending,
  completed: m.orders_pay_status_paid,
  failed: m.orders_payment_status_failed,
  refunded: m.orders_status_refunded,
  partially_refunded: m.orders_pay_status_partially_refunded,
  cancelled: m.orders_payment_status_cancelled,
};

const REFUND_STATUSES: Readonly<Record<string, Message>> = {
  pending: m.orders_refund_status_pending,
  completed: m.orders_status_refunded,
  failed: m.orders_refund_status_failed,
};

const ORDER_SOURCES: Readonly<Record<string, Message>> = {
  online: m.orders_source_online,
  appointment: m.orders_source_appointment,
  aggregator: m.orders_source_aggregator,
};

const CANCEL_REASONS: Readonly<Record<string, Message>> = {
  customer_changed_mind: m.orders_cancel_reason_customer_changed_mind,
  out_of_stock: m.orders_cancel_reason_out_of_stock,
  wrong_item: m.orders_cancel_reason_wrong_item,
  kitchen_error: m.orders_cancel_reason_kitchen_error,
  other: m.orders_cancel_reason_other,
};

const ORDER_TYPES: Readonly<Record<string, Message>> = {
  dine_in: m.orders_type_dine_in,
  takeaway: m.orders_type_takeaway,
  delivery: m.orders_type_delivery,
  online: m.orders_type_online,
  counter: m.orders_type_counter,
  service: m.orders_type_service,
};

const TABLE_STATUSES: Readonly<Record<string, Message>> = {
  available: m.tables_status_available,
  occupied: m.tables_status_occupied,
  reserved: m.tables_status_reserved,
  maintenance: m.tables_status_maintenance,
  out_of_service: m.tables_status_out_of_service,
};

const RESERVATION_STATUSES: Readonly<Record<string, Message>> = {
  pending: m.tables_res_status_pending,
  confirmed: m.tables_res_status_confirmed,
  seated: m.tables_res_status_seated,
  completed: m.tables_res_status_completed,
  cancelled: m.tables_res_status_cancelled,
  no_show: m.tables_res_status_no_show,
};

const WAITLIST_STATUSES: Readonly<Record<string, Message>> = {
  waiting: m.tables_wait_status_waiting,
  notified: m.tables_wait_status_notified,
  seated: m.tables_res_status_seated,
  cancelled: m.tables_res_status_cancelled,
  no_show: m.tables_res_status_no_show,
};

/** A status value's words; `meta` is the domain's map (English, and the fallback). */
function statusWords(
  words: Readonly<Record<string, Message>>,
  meta: Readonly<Record<string, StatusMeta>>,
  value: string | null | undefined,
): string {
  const english = statusLabel(meta, value);
  return pick(english, value ? words[value] : undefined);
}

export const orderStatusLabel = (value: string | null | undefined) =>
  statusWords(ORDER_STATUSES, ORDER_STATUS_META, value);
export const itemStatusLabel = (value: string | null | undefined) =>
  statusWords(ITEM_STATUSES, ITEM_STATUS_META, value);
export const orderPaymentStatusLabel = (value: string | null | undefined) =>
  statusWords(ORDER_PAYMENT_STATUSES, ORDER_PAYMENT_STATUS_META, value);
export const paymentStatusLabel = (value: string | null | undefined) =>
  statusWords(PAYMENT_STATUSES, PAYMENT_STATUS_META, value);
export const refundStatusLabel = (value: string | null | undefined) =>
  statusWords(REFUND_STATUSES, REFUND_STATUS_META, value);
export const tableStatusLabel = (value: string | null | undefined) =>
  statusWords(TABLE_STATUSES, TABLE_STATUS_META, value);
export const reservationStatusLabel = (value: string | null | undefined) =>
  statusWords(RESERVATION_STATUSES, RESERVATION_STATUS_META, value);
export const waitlistStatusLabel = (value: string | null | undefined) =>
  statusWords(WAITLIST_STATUSES, WAITLIST_STATUS_META, value);

/** "QR" / "Online" / …; `null` for a source with no label (the POS is "POS" in every language). */
export function orderSourceLabel(source: string | null | undefined): string | null {
  if (!source) return null;
  const english = ORDER_SOURCE_LABELS[source];
  if (english === undefined) return null;
  return pick(english, ORDER_SOURCES[source]);
}

export function cancelReasonLabel(reason: string): string {
  return pick(ORDER_ITEM_CANCEL_REASON_LABELS[reason] ?? reason, CANCEL_REASONS[reason]);
}

/** "Dine-in", "Takeaway", … on screen and on the browser KOT. Native KOTs word it in the printer's language (client-core `printedOrderType`); bills stay English. */
export function orderTypeLabel(type: string | null | undefined): string {
  if (!type) return '';
  const english = (ORDER_TYPE_ENGLISH as Readonly<Record<string, string>>)[type] ?? type;
  return pick(english, ORDER_TYPES[type]);
}

/**
 * CQ-23 (PD-15): an order's type as staff read it: a dine-in order with no
 * table is a café's "Eat here".
 */
export function orderKindLabel(order: {
  readonly orderType: string | null | undefined;
  readonly tableId?: string | null;
  readonly tableNumber?: string | null;
}): string {
  return isEatHere(order) ? m.orders_type_eat_here() : orderTypeLabel(order.orderType);
}

const isEatHere = (order: {
  readonly orderType: string | null | undefined;
  readonly tableId?: string | null;
  readonly tableNumber?: string | null;
}): boolean => order.orderType === 'dine_in' && !(order.tableId || order.tableNumber);

// ── Guest calls, as staff read them (PR 2) ─────────────────────────────
// `SERVICE_REQUEST_COPY` keeps the English; the guest's own button words are
// the storefront's (PR 4).

const SERVICE_CALL_TYPES: Readonly<Record<string, Message>> = {
  waiter: m.calls_type_waiter,
  bill: m.calls_type_bill,
  water: m.calls_type_water,
};

/** "Bring the bill" on a staff screen ("T4 · Bring the bill"). */
export function serviceCallLabel(type: string): string {
  const english =
    (SERVICE_REQUEST_COPY as Readonly<Record<string, { staff: string }>>)[type]?.staff ?? type;
  return pick(english, SERVICE_CALL_TYPES[type]);
}
