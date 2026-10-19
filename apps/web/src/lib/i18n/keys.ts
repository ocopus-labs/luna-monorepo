import type { LunaLocale } from '@ocopus/i18n';

/**
 * Where the UI language is kept on a device. The inline bootstrap in
 * `src/app.html` reads the same storage keys before first paint (the SPA
 * has no server to set `<html lang>`), so keep them in step.
 */

/** This device's override (shared kitchen tablet). Survives sign-out. */
export const DEVICE_LOCALE_KEY = 'ocopus:device-locale';
/** The last signed-in person's language on this device. */
export const USER_LOCALE_KEY = 'ocopus:locale';
/**
 * The default staff language of the business this device last opened
 * (i18n PR 5): applies to a person who never chose a language of their own.
 */
export const BUSINESS_LOCALE_KEY = 'ocopus:business-locale';
/** Picked on the sign-in screen; saved to the account after sign-in. */
export const PENDING_LOCALE_KEY = 'ocopus:locale-choice';
/** The server's copy (SSR first paint). Paraglide's `cookieName`. */
export const LOCALE_COOKIE = 'ocopus-locale';

/**
 * A guest's language on the guest pages (i18n PR 4). Its own cookie, so a
 * diner switching the menu to Marathi never changes a staff member's app on
 * the same device (single origin), and the staff language never decides a
 * guest page.
 */
export const GUEST_LOCALE_COOKIE = 'ocopus-guest-locale';

/** The `document.cookie` assignment for the guest's choice (a year, Lax). */
export function guestLocaleCookie(locale: LunaLocale, secure: boolean): string {
  return `${GUEST_LOCALE_COOKIE}=${locale}; Path=/; Max-Age=31536000; SameSite=Lax${secure ? '; Secure' : ''}`;
}

/** The `document.cookie` assignment for the server's copy (a year, Lax). */
export function localeCookie(locale: LunaLocale, secure: boolean): string {
  return `${LOCALE_COOKIE}=${locale}; Path=/; Max-Age=31536000; SameSite=Lax${secure ? '; Secure' : ''}`;
}
