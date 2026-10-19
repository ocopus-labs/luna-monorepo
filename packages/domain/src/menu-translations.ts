/**
 * The multilingual menu (i18n-plan §5): owners and managers can give items,
 * categories, modifier groups and options a name (and items and categories a
 * description) in Hindi and Marathi. It is tenant data, stored inside the menu
 * JSON (`MenuItem.categories`), so it needs no migration:
 *
 * ```json
 * { "name": "Paneer Tikka", "translations": { "hi": { "name": "पनीर टिक्का" }, "mr": { "name": "पनीर टिक्का" } } }
 * ```
 *
 * A missing translation falls back to the stored name everywhere (guest
 * pages, KOT, KDS, captain). Never on the money path: pricing, tax and
 * modifier rules read ids and prices only, so a translation can't change what
 * an order costs.
 *
 * Pure and browser-safe: the API normalises with it before storing, the web
 * form checks with the same limits, and the readers pick a name with it.
 */

import { cleanGuestText } from './storefront';

/** The languages a menu can be translated into (English is the stored name). */
export const MENU_TRANSLATION_LOCALES = ['hi', 'mr'] as const;
export type MenuTranslationLocale = (typeof MENU_TRANSLATION_LOCALES)[number];

/** Lengths, the same as the base fields'. */
export const MENU_TRANSLATION_LIMITS = {
  /** Item and category names (the API's own name limit). */
  name: 100,
  /** Modifier group and option names. */
  optionName: 100,
  /** Item and category descriptions. */
  description: 500,
} as const;

export interface MenuTextTranslation {
  readonly name: string;
  readonly description?: string;
}

/** `{ hi?: { name, description? }, mr?: … }` on items and categories. */
export type MenuTextTranslations = Partial<Record<MenuTranslationLocale, MenuTextTranslation>>;

/** `{ hi?: { name }, mr?: … }` on modifier groups and options, and the order-line snapshot. */
export type MenuNameTranslations = Partial<Record<MenuTranslationLocale, { readonly name: string }>>;

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

function clean(value: unknown, max: number, multiline = false): string {
  return cleanGuestText(value, { multiline }).slice(0, max);
}

/**
 * Translations as stored: each language kept only with a non-empty name
 * (a description without a name is dropped), text cleaned like guest-page
 * owner text (NFC, no control or bidi-override characters) and capped.
 * `undefined` when nothing is left, so the key is removed from the menu.
 */
export function normaliseMenuTranslations(
  raw: unknown,
  opts: { description?: boolean; nameMax?: number } = {},
): MenuTextTranslations | undefined {
  if (!isRecord(raw)) return undefined;
  const nameMax = opts.nameMax ?? MENU_TRANSLATION_LIMITS.name;
  const out: { -readonly [K in MenuTranslationLocale]?: MenuTextTranslation } = {};
  for (const locale of MENU_TRANSLATION_LOCALES) {
    const entry = raw[locale];
    if (!isRecord(entry)) continue;
    const name = clean(entry.name, nameMax);
    if (!name) continue;
    const description = opts.description
      ? clean(entry.description, MENU_TRANSLATION_LIMITS.description, true)
      : '';
    out[locale] = description ? { name, description } : { name };
  }
  return Object.keys(out).length ? out : undefined;
}

/** Names only (modifier groups and options). */
export function normaliseNameTranslations(raw: unknown): MenuNameTranslations | undefined {
  const t = normaliseMenuTranslations(raw, { nameMax: MENU_TRANSLATION_LIMITS.optionName });
  if (!t) return undefined;
  const out: { -readonly [K in MenuTranslationLocale]?: { name: string } } = {};
  for (const locale of MENU_TRANSLATION_LOCALES) {
    const name = t[locale]?.name;
    if (name) out[locale] = { name };
  }
  return out;
}

function entryOf(translations: unknown, locale: string | null | undefined): Json | null {
  if (!locale || !isRecord(translations)) return null;
  const entry = translations[locale];
  return isRecord(entry) ? entry : null;
}

/**
 * The name to show in `locale`: the translation when there is one, else the
 * stored name. Defensive: `translations` is tenant JSON.
 */
export function localizedMenuName(
  entity: { readonly name: string; readonly translations?: unknown },
  locale: string | null | undefined,
): string {
  const name = entryOf(entity.translations, locale)?.name;
  return typeof name === 'string' && name.trim() ? name.trim() : entity.name;
}

/**
 * The description to show in `locale`: the translated one, else the stored
 * one. A translated name with no translated description keeps the stored
 * description (better than none).
 */
export function localizedMenuDescription(
  entity: { readonly description?: string | null; readonly translations?: unknown },
  locale: string | null | undefined,
): string {
  const description = entryOf(entity.translations, locale)?.description;
  return typeof description === 'string' && description.trim()
    ? description.trim()
    : (entity.description ?? '');
}

/**
 * The names-only copy an order line keeps (and a KOT prints): small, and the
 * description never travels with an order. `undefined` when there is none.
 */
export function menuNameTranslations(translations: unknown): MenuNameTranslations | undefined {
  if (!isRecord(translations)) return undefined;
  const out: { -readonly [K in MenuTranslationLocale]?: { name: string } } = {};
  for (const locale of MENU_TRANSLATION_LOCALES) {
    // Cleaned and capped like a write, whatever wrote the menu JSON.
    const name = clean(entryOf(translations, locale)?.name, MENU_TRANSLATION_LIMITS.name);
    if (name) out[locale] = { name };
  }
  return Object.keys(out).length ? out : undefined;
}

/** NFC + lower case, so Devanagari typed on an Indic keyboard matches the stored text. */
export function normaliseMenuSearch(text: string): string {
  return text.normalize('NFC').toLocaleLowerCase('en-IN').trim();
}

/**
 * Every name an item is known by (the stored one and each translation),
 * normalised for search: POS and guest search match any of them.
 */
export function menuSearchNames(entity: { readonly name: string; readonly translations?: unknown }): string[] {
  const names = [entity.name];
  if (isRecord(entity.translations)) {
    for (const locale of MENU_TRANSLATION_LOCALES) {
      const name = entryOf(entity.translations, locale)?.name;
      if (typeof name === 'string' && name.trim()) names.push(name);
    }
  }
  return names.map(normaliseMenuSearch);
}

/** Whether `query` (any script) matches one of the item's names. */
export function matchesMenuSearch(
  entity: { readonly name: string; readonly translations?: unknown },
  query: string,
): boolean {
  const q = normaliseMenuSearch(query);
  if (!q) return true;
  return menuSearchNames(entity).some((n) => n.includes(q));
}
