import {
  LUNA_LOCALES,
  isLunaLocale,
  parseAcceptLanguage,
  resolveGuestLocale,
  type LunaLocale,
} from '@ocopus/i18n';
import { getServerAsyncLocalStorage } from '@ocopus/i18n/runtime';
import type { StorefrontLanguages } from '@ocopus/domain/browser';
import type { RequestEvent } from '@sveltejs/kit';
import { GUEST_LOCALE_COOKIE } from '$lib/i18n/keys';

/**
 * A guest page's language, on the server (i18n PR 4, plan §3.2 store row):
 * `?lang` → the guest cookie → `Accept-Language`, each only if the business
 * offers it → the business default → English. The SSR render, `<html lang>`
 * and the page data all use the result, so a Hindi page has no flash of
 * English.
 *
 * Paraglide's per-request locale is set by `paraglideMiddleware` from the
 * staff cookie before any load runs; this switches that request's store to
 * the guest language (messages read it on every call), and `hooks.server.ts`
 * paints `<html lang>` from `locals.locale`.
 */
export interface GuestLocaleData {
  /** The language this page renders in. */
  readonly guestLocale: LunaLocale;
  /** What the guest may switch to (the business's offered list). */
  readonly guestLanguages: readonly LunaLocale[];
}

type GuestLocaleEvent = Pick<RequestEvent, 'url' | 'cookies' | 'request' | 'locals'>;

/**
 * `languages` = the business's guest languages, or null when the page has no
 * business to ask (an unknown or closed store): then any launch language may
 * be followed, so the "can't open this menu" page is in the guest's language.
 */
export function adoptGuestLocale(
  event: GuestLocaleEvent,
  languages: StorefrontLanguages | null,
): GuestLocaleData {
  const offered: readonly LunaLocale[] = languages
    ? languages.offered.filter(isLunaLocale)
    : LUNA_LOCALES;
  const query = event.url.searchParams.get('lang');
  const locale = resolveGuestLocale({
    query,
    cookie: event.cookies.get(GUEST_LOCALE_COOKIE) ?? null,
    browser: parseAcceptLanguage(event.request.headers.get('accept-language')),
    offered,
    fallback: languages?.default ?? null,
  });
  // A shared `?lang=` link is a choice: remember it like the switch does.
  if (query && locale === query) {
    event.cookies.set(GUEST_LOCALE_COOKIE, locale, {
      path: '/',
      maxAge: 60 * 60 * 24 * 365,
      sameSite: 'lax',
      httpOnly: false,
      secure: event.url.protocol === 'https:',
    });
  }
  setRequestLocale(event, locale);
  return { guestLocale: locale, guestLanguages: offered.length ? offered : ['en'] };
}

/** This request's render language (SSR messages and `<html lang>`). */
function setRequestLocale(event: Pick<RequestEvent, 'locals'>, locale: LunaLocale): void {
  event.locals.locale = locale;
  const store = getServerAsyncLocalStorage()?.getStore() as { locale?: string } | undefined;
  if (store) store.locale = locale;
}
