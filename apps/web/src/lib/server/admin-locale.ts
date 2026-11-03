import { BASE_LOCALE } from '@ocopus/i18n';
import { getServerAsyncLocalStorage } from '@ocopus/i18n/runtime';
import type { RequestEvent, ResolveOptions } from '@sveltejs/kit';
import { isAdminPath } from '$lib/i18n/admin-path';

/**
 * The platform admin console renders in English on the server too (user
 * 2026-11-03: "admin will always be in English"): a request under `/admin`
 * switches this request's Paraglide store and `<html lang>` to English,
 * whatever the staff cookie says. The cookie itself is left alone, so the
 * person's own language comes back outside the console.
 */
export function pinAdminLocale(event: Pick<RequestEvent, 'url' | 'locals'>): boolean {
  if (!isAdminPath(event.url.pathname)) return false;
  event.locals.locale = BASE_LOCALE;
  const store = getServerAsyncLocalStorage()?.getStore() as { locale?: string } | undefined;
  if (store) store.locale = BASE_LOCALE;
  return true;
}

/** `resolve` that pins the admin console to English first (`hooks.server.ts`). */
export function withAdminLocale(
  resolve: (event: RequestEvent, opts?: ResolveOptions) => Response | Promise<Response>,
): (event: RequestEvent, opts?: ResolveOptions) => Response | Promise<Response> {
  return (event, opts) => {
    pinAdminLocale(event);
    return resolve(event, opts);
  };
}
