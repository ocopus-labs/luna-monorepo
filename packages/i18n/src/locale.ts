/**
 * Luna's UI languages and how one is chosen (i18n-plan §3.2, §3.3).
 *
 * Two settings that are deliberately separate:
 * - the **UI language** (`LunaLocale`): which words the screens use;
 * - the **formatting locale**: money and counts are always `en-IN` (Western
 *   digits, lakh grouping) whatever the UI language, because `mr-IN` would
 *   print Devanagari digits and Western grouping on a bill. Dates take the
 *   UI language for month and day names, with Western digits forced.
 *
 * Pure and dependency-free: the web app, client-core and (later) the API all
 * use it.
 */

/** The UI languages, in picker order. English is the default and fallback. */
export const LUNA_LOCALES = ['en', 'hi', 'mr'] as const;
export type LunaLocale = (typeof LUNA_LOCALES)[number];

export const BASE_LOCALE: LunaLocale = 'en';

/**
 * Each language's name in its own script (what a picker shows, so a person
 * who can't read the current language still finds theirs) and in English.
 */
export const LOCALE_NAMES: Readonly<
  Record<LunaLocale, { native: string; english: string }>
> = {
  en: { native: 'English', english: 'English' },
  hi: { native: 'हिन्दी', english: 'Hindi' },
  mr: { native: 'मराठी', english: 'Marathi' },
};

/**
 * The BCP 47 tag stored in `User.preferences.language` (it has always been
 * region-qualified: the default is `en-IN`).
 */
export const LOCALE_TAGS: Readonly<Record<LunaLocale, string>> = {
  en: 'en-IN',
  hi: 'hi-IN',
  mr: 'mr-IN',
};

export function isLunaLocale(value: unknown): value is LunaLocale {
  return (
    typeof value === 'string' &&
    (LUNA_LOCALES as readonly string[]).includes(value)
  );
}

/**
 * A BCP 47 tag (`hi-IN`, `mr`, `en-GB`, `HI_in`) → the UI language it names,
 * or `null` when it names none we ship (`fr`, `ta-IN`, garbage).
 */
export function toLunaLocale(
  tag: string | null | undefined,
): LunaLocale | null {
  if (typeof tag !== 'string') return null;
  const language = tag.trim().toLowerCase().split(/[-_]/)[0];
  return isLunaLocale(language) ? language : null;
}

/** The tag to store for a UI language (`hi` → `hi-IN`). */
export function toLanguageTag(locale: LunaLocale): string {
  return LOCALE_TAGS[locale];
}

/**
 * Everything that can name a language, most specific first. Each is a raw
 * tag (or `null` when unknown); unsupported tags are skipped.
 */
export interface LocaleSources {
  /** This device's override (a kitchen tablet set to Marathi). */
  readonly device?: string | null;
  /** The signed-in person's saved preference (`User.preferences.language`). */
  readonly user?: string | null;
  /** The business's default language. */
  readonly business?: string | null;
  /**
   * Guests only (store pages): the browser's languages, best first. Staff
   * screens never follow the browser: they follow the person or the device.
   */
  readonly browser?: readonly string[] | null;
}

/**
 * The UI language to show (i18n-plan §3.2): device override → the person →
 * the business → (guests) the browser → English. First supported match wins.
 */
export function resolveLocale(sources: LocaleSources): LunaLocale {
  const chain = [
    sources.device,
    sources.user,
    sources.business,
    ...(sources.browser ?? []),
  ];
  for (const tag of chain) {
    const locale = toLunaLocale(tag);
    if (locale) return locale;
  }
  return BASE_LOCALE;
}

/**
 * The locale for numbers, money and counts: `en-IN` by default and for any
 * Hindi or Marathi tag, so the UI language never reaches a number (`mr-IN`
 * would print Devanagari digits with Western grouping). Any other explicit
 * tag (`en`, `en-US`, `de-DE`) passes through, so other markets keep their
 * own grouping later. Formatting that follows the screen passes nothing.
 */
export function formattingLocale(tag?: string | null): string {
  if (!tag) return 'en-IN';
  const locale = toLunaLocale(tag);
  return locale === 'hi' || locale === 'mr' ? 'en-IN' : tag;
}

/**
 * The locale for dates and times: localised month and day names, Western
 * digits (`6 अक्टू॰ 2026`, `6 ऑक्टो, 2026`). An explicit non-launch tag
 * passes through.
 */
export function dateLocale(tag?: string | null): string {
  const locale = toLunaLocale(tag ?? BASE_LOCALE);
  if (!locale) return tag as string;
  return locale === 'en' ? 'en-IN' : `${LOCALE_TAGS[locale]}-u-nu-latn`;
}
