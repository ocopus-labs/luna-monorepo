import { type LunaLocale } from '@ocopus/i18n';
import { m } from '@ocopus/i18n/messages';
import type { KotLabels } from '@ocopus/print';

/**
 * Printed words in a printer's language (i18n-plan §4, PR 3). The layout
 * package (`@ocopus/print`) carries no catalogue, so the words come from
 * here, read with an explicit `{ locale }`: a kitchen printer set to Marathi
 * prints Marathi whatever language the screen is in.
 *
 * Numbers are never formatted here: call numbers, table names, quantities
 * and amounts reach the paper exactly as given (Western digits).
 */

/** The KOT's fixed words. English equals `KOT_LABELS_EN` (a test holds them together). */
export function kotLabels(locale: LunaLocale): KotLabels {
  const o = { locale };
  return {
    kot: m.print_kot_title({}, o),
    reprint: m.print_kot_reprint({}, o),
    round: (round) => m.print_kot_round({ round: String(round) }, o),
    void: m.print_kot_void({}, o),
    voidStop: m.print_kot_void_stop({}, o),
    order: (number) => m.print_kot_order({ number }, o),
    orderTable: (type, table) => m.print_kot_order_table({ type, table }, o),
    tablePin: (pin) => m.print_kot_table_pin({ pin }, o),
    note: (note) => m.print_kot_note({ note }, o),
    food: (veg) => (veg ? m.print_kot_veg({}, o) : m.print_kot_non_veg({}, o)),
  };
}

/** "Dine-in", "डाइन-इन", "पार्सल"; null for a type with no words (the caller's label then). */
export function printedOrderType(type: string, locale: LunaLocale): string | null {
  const o = { locale };
  switch (type) {
    case 'dine_in':
      return m.orders_type_dine_in({}, o);
    case 'takeaway':
      return m.orders_type_takeaway({}, o);
    case 'delivery':
      return m.orders_type_delivery({}, o);
    case 'online':
      return m.orders_type_online({}, o);
    case 'counter':
      return m.orders_type_counter({}, o);
    case 'service':
      return m.orders_type_service({}, o);
    default:
      return null;
  }
}

/**
 * A removed ingredient as the kitchen reads it: "No onion", "बिना onion",
 * "onion नको". The ingredient is the menu's own word (tenant data).
 */
export function withoutLabel(item: string, locale?: LunaLocale): string {
  return m.print_without({ item }, locale ? { locale } : undefined);
}

/** The bill's thank-you line in a local language; null in English (the bill already says it). */
export function localThanks(locale: LunaLocale): string | null {
  return locale === 'en' ? null : m.print_receipt_thanks({}, { locale });
}

/**
 * A name in a language from a menu item's `translations` (`{ hi: { name } }`,
 * PR 4's multilingual menu), or null when it has none. Defensive: the field
 * is tenant JSON.
 */
export function translatedName(translations: unknown, locale: LunaLocale): string | null {
  if (locale === 'en' || !translations || typeof translations !== 'object') return null;
  const entry = (translations as Record<string, unknown>)[locale];
  if (!entry || typeof entry !== 'object') return null;
  const name = (entry as Record<string, unknown>).name;
  return typeof name === 'string' && name.trim() ? name.trim() : null;
}

/** A KOT line's name in `locale`: the menu's translation when there is one, else the stored name. */
export function kotPrintedName(
  item: { readonly name: string; readonly translations?: unknown },
  locale: LunaLocale,
): string {
  return translatedName(item.translations, locale) ?? item.name;
}
