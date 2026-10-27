import { m } from '@ocopus/i18n/messages';

/**
 * The business type's resource words (`getResourceLabel`: "Orders",
 * "Tables", "Appointments") in the UI language, for the dashboard. The
 * domain gives English; a word we know gets its message, anything else
 * stays as given. Call at render time.
 */
const PLURAL: Record<string, () => string> = {
  Orders: m.dash_res_orders,
  Tables: m.dash_res_tables,
  Appointments: m.dash_res_appointments,
  // QA I18N-1: a shop's operations word ("Sales"; Hindi "बिल", so the
  // dashboard's sentences keep their grammar).
  Sales: m.dash_res_sales,
};
const SINGULAR: Record<string, () => string> = {
  Orders: m.dash_res_order,
  Appointments: m.dash_res_appointment,
  Sales: m.dash_res_sale,
};

/** "Orders" → "Orders" / "ऑर्डर". */
export const resourceWord = (label: string): string => PLURAL[label]?.() ?? label;

/** The lower-case plural for inside a sentence ("No orders in this period"). */
export const resourceNoun = (label: string): string => resourceWord(label).toLowerCase();

/** The lower-case singular ("New order"). */
export const resourceNounOne = (label: string): string =>
  (SINGULAR[label]?.() ?? label.replace(/s$/, '')).toLowerCase();

/**
 * The word for a count of the operations word where "Sales" would clash with
 * the money figure beside it (the chart's Orders/Sales switch): a shop
 * counts bills.
 */
export const resourceCountWord = (label: string): string =>
  label === 'Sales' ? m.dash_res_bills() : resourceWord(label);

/** "12 orders" for the business's operations word, the count in en-IN digits. */
export function resourceCount(count: number, label: string): string {
  const shown = count.toLocaleString('en-IN');
  if (label === 'Orders') return m.dash_count_orders({ count, shown });
  if (label === 'Appointments') return m.dash_count_appointments({ count, shown });
  if (label === 'Sales') return m.dash_count_bills({ count, shown });
  return m.dash_count_noun({
    shown,
    noun: count === 1 ? resourceNounOne(label) : resourceNoun(label),
  });
}
