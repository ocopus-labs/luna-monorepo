import { m } from '@ocopus/i18n/messages';
import { getLocale } from '@ocopus/i18n/runtime';

/**
 * The permission tree's words in Hindi and Marathi. The API sends English
 * (group names in the business's words, "Create", "Create new operations");
 * English shows exactly that, other languages look the group name, the
 * action (the key's part after `:`) and the key's description up here, and
 * fall back to the server's English for anything new.
 */

type Message = () => string;
type ResourceMessage = (params: { resource: string }) => string;

const GROUPS: Readonly<Record<string, Message>> = {
  Orders: m.team_perm_group_orders,
  Menu: m.team_perm_group_menu,
  Tables: m.team_perm_group_tables,
  Ingredients: m.team_perm_group_ingredients,
  Payments: m.team_perm_group_payments,
  Staff: m.team_perm_group_staff,
  Analytics: m.team_perm_group_analytics,
  Stock: m.team_perm_group_stock,
  Appointments: m.team_perm_group_appointments,
  Services: m.team_perm_group_services,
  Slots: m.team_perm_group_slots,
  Products: m.team_perm_group_products,
  Sales: m.team_perm_group_sales,
  Shifts: m.team_perm_group_shifts,
  Customers: m.team_perm_group_customers,
  Loyalty: m.team_perm_group_loyalty,
  Coupons: m.team_perm_group_coupons,
  Campaigns: m.team_perm_group_campaigns,
  Inventory: m.team_perm_group_inventory,
  Scheduling: m.team_perm_group_scheduling,
  Expenses: m.team_perm_group_expenses,
  Operations: m.team_perm_group_operations,
  Billing: m.team_perm_group_billing,
  'Billing & Payments': m.team_perm_group_billing_payments,
  'Catalog / Menu': m.team_perm_group_catalog_menu,
  Catalog: m.team_perm_group_catalog,
  'Analytics & Reporting': m.team_perm_group_analytics_reporting,
  'Staff Management': m.team_perm_group_staff_management,
  'Business Settings': m.team_perm_group_business_settings,
};

const ACTIONS: Readonly<Record<string, Message>> = {
  create: m.team_perm_action_create,
  read: m.team_perm_action_read,
  update: m.team_perm_action_update,
  cancel: m.team_perm_action_cancel,
  complete: m.team_perm_action_complete,
  view_all: m.team_perm_action_view_all,
  create_invoice: m.team_perm_action_create_invoice,
  read_invoice: m.team_perm_action_read_invoice,
  process_payment: m.team_perm_action_process_payment,
  refund: m.team_perm_action_refund,
  view_reports: m.team_perm_action_view_reports,
  manage_subscriptions: m.team_perm_action_manage_subscriptions,
  delete: m.team_perm_action_delete,
  publish: m.team_perm_action_publish,
  write: m.team_perm_action_write,
  export: m.team_perm_action_export,
  consent: m.team_perm_action_consent,
  redeem: m.team_perm_action_redeem,
  manage: m.team_perm_action_manage,
  manage_stock: m.team_perm_action_manage_stock,
  waste: m.team_perm_action_waste,
  adjust: m.team_perm_action_adjust,
  count: m.team_perm_action_count,
  post_count: m.team_perm_action_post_count,
  view_cost: m.team_perm_action_view_cost,
  reserve: m.team_perm_action_reserve,
  approve: m.team_perm_action_approve,
  reject: m.team_perm_action_reject,
  view: m.team_perm_action_view,
  share: m.team_perm_action_share,
  advanced_reporting: m.team_perm_action_advanced_reporting,
  view_attendance: m.team_perm_action_view_attendance,
  manage_shifts: m.team_perm_action_manage_shifts,
  assign_to_operation: m.team_perm_action_assign_to_operation,
  manage_settings: m.team_perm_action_manage_settings,
  view_analytics: m.team_perm_action_view_analytics,
  manage_staff: m.team_perm_action_manage_staff,
  manage_inventory: m.team_perm_action_manage_inventory,
};

/** Descriptions naming the group's own resource ("Create new {resource}"). */
const RESOURCE_DESCRIPTIONS: Readonly<Record<string, ResourceMessage>> = {
  'operations:create': m.team_perm_desc_create_new,
  'operations:read': m.team_perm_desc_view,
  'operations:update': m.team_perm_desc_edit_existing,
  'operations:cancel': m.team_perm_desc_cancel,
  'operations:complete': m.team_perm_desc_complete,
  'operations:view_all': m.team_perm_desc_view_all,
  'catalog:create': m.team_perm_desc_add,
  'catalog:read': m.team_perm_desc_view,
  'catalog:update': m.team_perm_desc_edit,
  'catalog:delete': m.team_perm_desc_remove,
  'catalog:publish': m.team_perm_desc_publish,
  'inventory:create': m.team_perm_desc_add,
  'inventory:read': m.team_perm_desc_view,
  'inventory:update': m.team_perm_desc_edit,
  'inventory:delete': m.team_perm_desc_remove,
  'scheduling:create': m.team_perm_desc_add,
  'scheduling:read': m.team_perm_desc_view,
  'scheduling:update': m.team_perm_desc_edit,
  'scheduling:delete': m.team_perm_desc_remove,
  'expense:create': m.team_perm_desc_add,
  'expense:read': m.team_perm_desc_view,
  'expense:update': m.team_perm_desc_edit,
  'expense:delete': m.team_perm_desc_remove,
  'expense:approve': m.team_perm_desc_approve,
  'expense:reject': m.team_perm_desc_reject,
};

const DESCRIPTIONS: Readonly<Record<string, Message>> = {
  'inventory:manage_stock': m.team_perm_desc_manage_stock,
  'billing:create_invoice': m.team_perm_desc_create_invoice,
  'billing:read_invoice': m.team_perm_desc_read_invoice,
  'billing:process_payment': m.team_perm_desc_process_payment,
  'billing:refund': m.team_perm_desc_refund,
  'billing:view_reports': m.team_perm_desc_view_reports,
  'billing:manage_subscriptions': m.team_perm_desc_manage_subscriptions,
  'customers:read': m.team_perm_desc_customers_read,
  'customers:write': m.team_perm_desc_customers_write,
  'customers:export': m.team_perm_desc_customers_export,
  'customers:consent': m.team_perm_desc_customers_consent,
  'loyalty:redeem': m.team_perm_desc_loyalty_redeem,
  'loyalty:manage': m.team_perm_desc_loyalty_manage,
  'coupons:manage': m.team_perm_desc_coupons_manage,
  'campaigns:manage': m.team_perm_desc_campaigns_manage,
  'scheduling:reserve': m.team_perm_desc_reserve,
  'scheduling:manage': m.team_perm_desc_scheduling_manage,
  'analytics:view': m.team_perm_desc_analytics_view,
  'analytics:export': m.team_perm_desc_analytics_export,
  'analytics:share': m.team_perm_desc_analytics_share,
  'analytics:advanced_reporting': m.team_perm_desc_analytics_advanced,
  'staff:manage': m.team_perm_desc_staff_manage,
  'staff:view_attendance': m.team_perm_desc_staff_attendance,
  'staff:manage_shifts': m.team_perm_desc_staff_shifts,
  'business:create': m.team_perm_desc_business_create,
  'business:read': m.team_perm_desc_business_read,
  'business:update': m.team_perm_desc_business_update,
  'business:delete': m.team_perm_desc_business_delete,
  'business:manage_settings': m.team_perm_desc_business_settings,
  'business:view_analytics': m.team_perm_desc_business_analytics,
  'business:manage_staff': m.team_perm_desc_business_staff,
  'business:manage_inventory': m.team_perm_desc_business_inventory,
};

const english = () => getLocale() === 'en';

/** A group's name ("Orders"); `label` is the server's English. */
export function groupWord(label: string): string {
  const words = GROUPS[label];
  return english() || !words ? label : words();
}

/**
 * A permission's short name ("Create"), from its key; `label` is the server's.
 * CQ-22 (R-9): English uses the catalogue too, in plain words ("View",
 * "Record waste"), not the server's raw verbs ("Read", "Waste").
 */
export function actionWord(key: string, label: string): string {
  const words = ACTIONS[key.slice(key.indexOf(':') + 1)];
  return words ? words() : label;
}

/** "Orders: cancel" for errors and screen readers; `group` and `label` are the server's. */
export function fullWord(key: string, group: string, label: string): string {
  if (english()) return `${group}: ${actionWord(key, label).toLowerCase()}`;
  return m.team_perm_full({ group: groupWord(group), action: actionWord(key, label) });
}

/**
 * A permission's description. `englishText` is the server's text already
 * said in the business's words; `group` is the server's group name.
 */
export function descriptionWord(key: string, group: string, englishText: string): string {
  const withResource = RESOURCE_DESCRIPTIONS[key];
  // CQ-22 (R-9): in English too, so "Tables: View" says "View tables", not
  // the server's generic "View schedules".
  if (withResource) {
    return withResource({ resource: english() ? group.toLowerCase() : groupWord(group) });
  }
  if (english()) return englishText;
  if (key === 'staff:assign_to_operation') {
    return m.team_perm_desc_staff_assign({ resource: m.team_perm_group_operations() });
  }
  return DESCRIPTIONS[key]?.() ?? englishText;
}
