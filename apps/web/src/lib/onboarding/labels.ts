import type { OnboardingStepId, Vertical, Weekday } from '@ocopus/domain/browser';
import { uiDateLocale } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';

/**
 * Setup-wizard words for ids that `@ocopus/domain` and client-core name in
 * English (i18n PR 5): step labels, the progress line, the opening-hours
 * problems and weekday names. Call these in markup or a `$derived`.
 */

const STEP_LABELS: Readonly<Record<OnboardingStepId, (vertical: Vertical) => string>> = {
  essentials: m.onboarding_step_essentials,
  features: m.onboarding_step_features,
  // QA ONB-2: "Menu" for a restaurant, "Products" for a shop.
  catalog: (vertical) => m.onboarding_step_catalog({ vertical }),
  tables: m.onboarding_step_tables,
  payment: m.onboarding_step_payment,
  launch: m.onboarding_step_launch,
};

/**
 * "Essentials", "Payments & tax", …; `vertical` names the catalog step. ML-3:
 * a warehouse takes no payments, so its payment step is "Tax".
 */
export function stepLabel(
  id: OnboardingStepId,
  vertical: Vertical = 'restaurant',
  warehouse = false,
): string {
  if (warehouse && id === 'payment') return m.onboarding_step_tax();
  return STEP_LABELS[id](vertical);
}

/** "3 of 6 steps done" */
export function stepProgressLabel(progress: { done: number; total: number }): string {
  return m.onboarding_steps_done({ done: progress.done, total: progress.total });
}

const HOURS_PROBLEMS: Readonly<Record<string, () => string>> = {
  'Enter both times as HH:MM.': m.onboarding_hours_both_times,
  'Opening and closing times are the same.': m.onboarding_hours_same,
};

/** client-core's `validateDayHours` sentence in the UI language. */
export function hoursProblemText(problem: string | null | undefined): string | null {
  if (!problem) return null;
  return HOURS_PROBLEMS[problem]?.() ?? problem;
}

const DAY_INDEX: Readonly<Record<Weekday, number>> = {
  Monday: 1,
  Tuesday: 2,
  Wednesday: 3,
  Thursday: 4,
  Friday: 5,
  Saturday: 6,
  Sunday: 7,
};

/** A weekday in the UI language ("Monday", "सोमवार"); 1–7 Jan 2024 run Monday to Sunday. */
export function weekdayName(day: Weekday): string {
  return new Intl.DateTimeFormat(uiDateLocale(), { weekday: 'long', timeZone: 'UTC' }).format(
    new Date(Date.UTC(2024, 0, DAY_INDEX[day])),
  );
}

const TEMPLATE_LABELS: Readonly<Record<string, () => string>> = {
  'fast-food': m.onboarding_tpl_fast_food,
  cafe: m.onboarding_tpl_cafe,
  bakery: m.onboarding_tpl_bakery,
  bar: m.onboarding_tpl_bar,
  salon: m.onboarding_tpl_salon,
  gym: m.onboarding_tpl_gym,
  apparel: m.onboarding_tpl_apparel,
  footwear: m.onboarding_tpl_footwear,
  'general-store': m.onboarding_tpl_general_store,
};

/** A menu template's name ("Bar and lounge"); `english` is the domain's label. */
export function templateLabel(key: string, english: string): string {
  return TEMPLATE_LABELS[key]?.() ?? english;
}

const CSV_ERRORS: Readonly<Record<string, () => string>> = {
  'Name is missing': m.onboarding_csv_name_missing,
  'Name is longer than 100 characters': m.onboarding_csv_name_long,
  'Price is missing': m.onboarding_csv_price_missing,
  'Price must be a number above 0, like 120 or 99.50': m.onboarding_csv_price_bad,
  'Category is longer than 50 characters': m.onboarding_csv_category_long,
  'Description is longer than 500 characters': m.onboarding_csv_description_long,
};

/**
 * client-core's `parseMenuCsv` row problem in the UI language. Column names
 * (`name_hi`, `description_mr`) are the file format and stay as they are.
 */
export function csvErrorText(error: string): string {
  const known = CSV_ERRORS[error];
  if (known) return known();
  const column = /^(\w+) is longer than (\d+) characters$/.exec(error);
  if (column) return m.onboarding_csv_column_long({ column: column[1]!, max: column[2]! });
  return error;
}

const READINESS: Readonly<Record<string, () => string>> = {
  'Webhook secret missing': m.onboarding_rd_webhook_missing,
  'No payment gateway connected yet': m.onboarding_rd_no_gateway,
  'No opening hours yet': m.onboarding_rd_no_hours,
  'Open every day': m.onboarding_rd_open_every_day,
  'Set it, or leave it at 0%, in Tax & charges': m.onboarding_rd_service_unknown,
  'Not decided yet': m.onboarding_rd_not_decided,
  'No service charge': m.onboarding_rd_no_service_charge,
};

/** client-core's readiness `detail` (payments, hours, service charge) in the UI language. */
export function readinessDetail(detail: string): string {
  const known = READINESS[detail];
  if (known) return known();
  let match = /^(Razorpay|Stripe) is connected$/.exec(detail);
  if (match) return m.onboarding_rd_gateway_connected({ name: match[1]! });
  match = /^Open (\d+) days a week$/.exec(detail);
  if (match) return m.onboarding_rd_open_days({ count: Number(match[1]) });
  match = /^([\d.]+)% on dine-in bills$/.exec(detail);
  if (match) return m.onboarding_rd_service_rate({ rate: match[1]! });
  return detail;
}
