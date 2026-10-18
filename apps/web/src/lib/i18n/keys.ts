import type { LunaLocale } from '@ocopus/i18n';

/**
 * Where the UI language is kept on a device. The inline bootstrap in
 * `src/app.html` reads the same two storage keys before first paint (the SPA
 * has no server to set `<html lang>`), so keep them in step.
 */

/** This device's override (shared kitchen tablet). Survives sign-out. */
export const DEVICE_LOCALE_KEY = 'ocopus:device-locale';
/** The last signed-in person's language on this device. */
export const USER_LOCALE_KEY = 'ocopus:locale';
/** Picked on the sign-in screen; saved to the account after sign-in. */
export const PENDING_LOCALE_KEY = 'ocopus:locale-choice';
/** The server's copy (SSR first paint). Paraglide's `cookieName`. */
export const LOCALE_COOKIE = 'ocopus-locale';

/** The `document.cookie` assignment for the server's copy (a year, Lax). */
export function localeCookie(locale: LunaLocale, secure: boolean): string {
  return `${LOCALE_COOKIE}=${locale}; Path=/; Max-Age=31536000; SameSite=Lax${secure ? '; Secure' : ''}`;
}
