import { m } from '@ocopus/i18n/messages';
import type { RadioOption } from '@ocopus/ui';

/**
 * RX-35: the words for what a brand HQ reads at an outlet and what it never
 * gets (the API sends stable keys: `hqSees`, `hqNeverSees`), and the two HQ
 * access levels a franchisee chooses between.
 */
const SEES: Record<string, () => string> = {
  sales: m.settings_brand_sees_sales,
  menu: m.settings_brand_sees_menu,
  activity: m.settings_brand_sees_activity,
  day_to_day: m.settings_brand_sees_day_to_day,
  // ML-1: the brand owner's own business, shown from its first day.
  history_before_joining: m.settings_brand_sees_history,
};
const NEVER: Record<string, () => string> = {
  guests: m.settings_brand_never_guests,
  history_before_joining: m.settings_brand_never_history,
  payment_credentials: m.settings_brand_never_credentials,
  billing: m.settings_brand_never_billing,
  owner_actions: m.settings_brand_never_owner_actions,
};

/** Known keys only: a key this build doesn't know is left out, never shown raw. */
export function hqSeesLabels(keys: readonly string[]): string[] {
  return keys.flatMap((k) => (SEES[k] ? [SEES[k]()] : []));
}

export function hqNeverSeesLabels(keys: readonly string[]): string[] {
  return keys.flatMap((k) => (NEVER[k] ? [NEVER[k]()] : []));
}

export function hqAccessOptions(): RadioOption[] {
  return [
    {
      value: 'console',
      label: m.settings_brand_access_console(),
      description: m.settings_brand_access_console_desc(),
    },
    {
      value: 'manager',
      label: m.settings_brand_access_manager(),
      description: m.settings_brand_access_manager_desc(),
    },
  ];
}

export function hqAccessLabel(value: string | null | undefined): string {
  return value === 'manager'
    ? m.settings_brand_access_manager()
    : m.settings_brand_access_console();
}

export function relationLabel(value: string | null | undefined): string {
  return value === 'company'
    ? m.settings_brand_relation_company()
    : m.settings_brand_relation_franchisee();
}
