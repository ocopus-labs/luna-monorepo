/**
 * The language of a server-sent message (i18n-plan §8 PR 5): emails, SMS,
 * push and WhatsApp render in the **recipient's** language.
 *
 * - Staff: their own choice (`User.preferences.language`) → the business
 *   default (`Restaurant.settings.language`) → English.
 * - Guests: the language they ordered in (`customerInfo.locale`, stored at
 *   checkout by i18n PR 4) → the business's default guest language
 *   (`settings.storefront.languages.default`) → English.
 *
 * Message texts live next to this file (`messages/*.ts`), one typed record
 * per locale, so a missing Hindi or Marathi string is a compile error. They
 * are first drafts: native-speaker review is pending (packages/i18n/README).
 */
import {
  GUEST_LANGUAGES,
  resolveStorefrontLanguages,
  staffLanguageOf,
} from '@ocopus/domain';

export const SERVER_LOCALES = ['en', 'hi', 'mr'] as const;
export type ServerLocale = (typeof SERVER_LOCALES)[number];

/** `hi`, `hi-IN`, `mr_IN`, `HI` → a launch language; anything else → null. */
export function toServerLocale(tag: unknown): ServerLocale | null {
  if (typeof tag !== 'string') return null;
  const base = tag.trim().toLowerCase().split(/[-_]/)[0];
  return (SERVER_LOCALES as readonly string[]).includes(base)
    ? (base as ServerLocale)
    : null;
}

/** The first candidate that is a launch language, else English. */
export function firstLocale(...candidates: unknown[]): ServerLocale {
  for (const c of candidates) {
    const l = toServerLocale(c);
    if (l) return l;
  }
  return 'en';
}

/** `User.preferences.language` read leniently (null = never chosen). */
export function userLanguageOf(preferences: unknown): ServerLocale | null {
  const p = preferences as { language?: unknown } | null | undefined;
  // `en-IN` is the pre-PR-5 stored default (not a choice); English chosen
  // since then is stored as `en` (auth.service LEGACY_DEFAULT_LANGUAGE).
  if (p?.language === 'en-IN') return null;
  return toServerLocale(p?.language);
}

/** Staff chain: the person's choice → the business default → English. */
export function staffLocale(
  preferences: unknown,
  businessSettings?: unknown,
): ServerLocale {
  return firstLocale(
    userLanguageOf(preferences),
    businessSettings === undefined ? null : staffLanguageOf(businessSettings),
  );
}

/**
 * Guest chain: the order's language (only if the business still offers it)
 * → the business's default guest language → English.
 */
export function guestLocale(
  orderLocale: unknown,
  businessSettings?: unknown,
): ServerLocale {
  const storefront = (
    businessSettings as
      { storefront?: { languages?: unknown } } | null | undefined
  )?.storefront;
  const langs = resolveStorefrontLanguages(storefront?.languages);
  const asked = toServerLocale(orderLocale);
  if (asked && (langs.offered as readonly string[]).includes(asked))
    return asked;
  const def = toServerLocale(langs.default);
  return def && (GUEST_LANGUAGES as readonly string[]).includes(def)
    ? def
    : 'en';
}

/** Dates in a message: local month names, Western digits (as the web app). */
export function dateLocaleOf(locale: ServerLocale): string {
  return locale === 'en' ? 'en-IN' : `${locale}-IN-u-nu-latn`;
}

/** The `lang` attribute of an email (`<html lang>`). */
export function htmlLangOf(locale: ServerLocale): string {
  return locale === 'en' ? 'en' : locale;
}

/**
 * Picks the texts for a locale from a per-locale record; English when the
 * locale is missing (never throws, never an empty message).
 */
export function pick<T>(
  table: Readonly<Record<ServerLocale, T>>,
  locale: ServerLocale | null | undefined,
): T {
  return table[locale ?? 'en'] ?? table.en;
}
