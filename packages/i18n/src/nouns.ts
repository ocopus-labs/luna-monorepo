/**
 * Nouns that depend on the kind of business (I18N-1, foundations-plan §6):
 * a restaurant's "Menu" is a salon's "Services" and a shop's "Products".
 *
 * `vertical` is `@ocopus/domain`'s `verticalOf(business.type)`: `restaurant`,
 * `services` or `retail` have their own words; anything else (`default`, or
 * an id this catalogue doesn't know yet) gets the message's `*` variant. The
 * restaurant words are exactly the ones the app showed before I18N-1.
 *
 * Use this for a noun on its own (a heading, a nav label, a tab). A sentence
 * that names one gets its own message with a `vertical` input and a variant
 * per vertical instead (`m.catalog_ro_view({ vertical })`): never interpolate
 * a noun into a sentence, since Hindi and Marathi verbs agree with its gender
 * and number.
 *
 * The map is written out (never `m[key]`) so a chunk only carries the nouns
 * it can show. Call it in markup or a `$derived` so it follows a language
 * change.
 */
import { m } from './paraglide/messages.js';

/** A vertical id (`@ocopus/domain` `VERTICALS`); unknown ids read as `default`. */
export type NounVertical = 'restaurant' | 'services' | 'retail' | 'default';

type NounMessage = (
  inputs: { vertical: string },
  options?: { locale?: 'en' | 'hi' | 'mr' },
) => string;

const NOUNS = {
  /** Menu · Services · Products · Catalog */
  catalog: m.noun_catalog,
  /** Item · Service · Product · Item */
  catalogItem: m.noun_catalog_item,
  /** Items · Services · Products · Items */
  catalogItems: m.noun_catalog_items,
  /** Order · Sale · Sale · Order */
  order: m.noun_order,
  /** Orders · Sales · Sales · Orders */
  orders: m.noun_orders,
  /** Kitchen station · Station · Counter · Station */
  station: m.noun_station,
  /** KOT · Ticket · Ticket · Ticket */
  ticket: m.noun_ticket,
  /** Table · Chair · Counter · Table */
  table: m.noun_table,
  /** Customer · Client · Customer · Customer */
  customer: m.noun_customer,
} satisfies Record<string, NounMessage>;

export type NounKind = keyof typeof NOUNS;

export const NOUN_KINDS = Object.keys(NOUNS) as NounKind[];

/** `noun('catalog', 'services')` → "Services" (or "सर्विस" in Hindi). */
export function noun(
  kind: NounKind,
  vertical: NounVertical | (string & {}),
  options?: { locale?: 'en' | 'hi' | 'mr' },
): string {
  return NOUNS[kind]({ vertical }, options);
}
