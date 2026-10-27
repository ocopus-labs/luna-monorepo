import { LOCALE_NAMES, LUNA_LOCALES, isLunaLocale, toLanguageTag } from '@ocopus/i18n';
import { m } from '@ocopus/i18n/messages';
import { queryKeys, toPresentedError, updateDisplayPreferences } from '@ocopus/client-core';
import type { QueryClient } from '@tanstack/svelte-query';
import { i18n } from '$lib/i18n/locale.svelte';
import { browserStaffClient } from '$lib/session/staff';

/**
 * The account's language choice (i18n-plan §3.2), shared by Account ›
 * Language and the user menu (QA I18N-2): saved to `User.preferences`, so it
 * follows the person to every device, and applied at once. "Business
 * default" stores no language (null), so each business's staff language
 * applies (i18n PR 5). A shared device's own language still wins there.
 */
export const FOLLOW_BUSINESS = 'business';

export interface LanguageOption {
  value: string;
  label: string;
  hint?: string;
  /** Each language named in its own script, marked as such (WCAG 3.1.2). */
  lang?: string;
}

/** The choices, in the UI language. Call at render time. */
export function languageOptions(): LanguageOption[] {
  return [
    {
      value: FOLLOW_BUSINESS,
      label: m.account_language_follow(),
      // The language the last business opened here uses.
      hint: m.account_language_follow_now({
        language: LOCALE_NAMES[i18n.businessLocale ?? 'en'].native,
      }),
    },
    ...LUNA_LOCALES.map((locale) => ({
      value: locale,
      label: LOCALE_NAMES[locale].native,
      lang: locale,
    })),
  ];
}

/** The chosen value (`business` when the person follows the business). */
export const currentLanguageChoice = (): string => i18n.userLocale ?? FOLLOW_BUSINESS;

/**
 * Apply and save a choice. Resolves to `null` on success (or no change),
 * else the presented error message (the language is put back).
 */
export async function chooseLanguage(
  value: string,
  queryClient: QueryClient,
): Promise<string | null> {
  const next = value === FOLLOW_BUSINESS ? null : isLunaLocale(value) ? value : undefined;
  if (next === undefined || next === i18n.userLocale) return null;
  const previous = i18n.userLocale;
  i18n.setUserLocale(next ? toLanguageTag(next) : null);
  try {
    const saved = await updateDisplayPreferences(browserStaffClient(), {
      language: next ? toLanguageTag(next) : null,
    });
    queryClient.setQueryData(queryKeys.account.preferences(), saved);
    return null;
  } catch (error) {
    i18n.setUserLocale(previous ? toLanguageTag(previous) : null);
    return toPresentedError(error).message;
  }
}
