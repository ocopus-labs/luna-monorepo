import {
  BASE_LOCALE,
  isLunaLocale,
  resolveLocale,
  toLunaLocale,
  type LunaLocale,
} from '@ocopus/i18n';
import { overwriteGetLocale } from '@ocopus/i18n/runtime';
import {
  BUSINESS_LOCALE_KEY,
  DEVICE_LOCALE_KEY,
  LOCALE_COOKIE,
  PENDING_LOCALE_KEY,
  USER_LOCALE_KEY,
  guestLocaleCookie,
  localeCookie,
} from './keys';
import { isAdminPath } from './admin-path';

/**
 * The UI language in the browser (i18n-plan §3.2). One rune holds it, and
 * Paraglide's `getLocale()` reads that rune, so every `m.key()` in markup or a
 * `$derived` re-renders when it changes: no reload and no re-mount (an open
 * ticket or form keeps its state).
 *
 * Chain, first match wins: this device's override (a shared kitchen tablet
 * set to Marathi, kept across sign-ins) → the signed-in person's preference
 * (`User.preferences.language`, mirrored here so the first paint, the sign-in
 * screen and offline starts know it) → the business's default staff language
 * (Settings › General, i18n PR 5; the last business opened on this device,
 * kept for the account screens and the next cold start) → English.
 *
 * The server's copy is the `ocopus-locale` cookie (SSR paints `<html lang>`
 * and the first render from it); the SPA's inline bootstrap in app.html reads
 * the same storage keys before first paint.
 */
interface LocaleState {
  device: LunaLocale | null;
  /** Null = this person never chose one (the business default applies). */
  user: LunaLocale | null;
  /** The open (or last opened) business's default staff language. */
  business: LunaLocale | null;
  /**
   * On a guest page (i18n PR 4): the guest's language, which beats the
   * device and the signed-in person (a diner's phone is nobody's staff
   * device). Null on every staff screen.
   */
  guest: LunaLocale | null;
  /**
   * In the platform admin console: always English (user 2026-11-03, "admin
   * will always be in English"), whatever the device or person chose.
   * Nothing is saved: leaving the console restores the chain.
   */
  admin: boolean;
  locale: LunaLocale;
}

const browser = typeof window !== 'undefined';

function read(key: string): LunaLocale | null {
  try {
    const value = localStorage.getItem(key);
    return isLunaLocale(value) ? value : null;
  } catch {
    return null;
  }
}

function write(key: string, value: LunaLocale | null): void {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // Private mode / storage full: the choice still applies to this tab.
  }
}

function initial(): LocaleState {
  if (!browser)
    return {
      device: null,
      user: null,
      business: null,
      guest: null,
      admin: false,
      locale: BASE_LOCALE,
    };
  const device = read(DEVICE_LOCALE_KEY);
  const user = read(USER_LOCALE_KEY);
  const business = read(BUSINESS_LOCALE_KEY);
  // What the first paint used (the server's cookie, or the SPA bootstrap), so
  // hydration renders the same words; `start()` then applies the chain.
  const painted = toLunaLocale(document.documentElement.lang);
  const admin = isAdminPath(location.pathname);
  return {
    device,
    user,
    business,
    guest: null,
    admin,
    locale: admin ? BASE_LOCALE : (painted ?? resolveLocale({ device, user, business })),
  };
}

const state = $state<LocaleState>(initial());

// The browser's `getLocale()` is the rune (the server keeps Paraglide's own,
// per request, from the cookie). Reading it in a template makes messages
// reactive.
if (browser) overwriteGetLocale(() => state.locale);

function apply(): void {
  const next =
    state.guest ??
    (state.admin
      ? BASE_LOCALE
      : resolveLocale({ device: state.device, user: state.user, business: state.business }));
  if (state.locale !== next) state.locale = next;
  if (!browser) return;
  document.documentElement.lang = next;
  // A guest's choice has its own cookie (`chooseGuest`); the staff cookie
  // keeps the staff language.
  // The admin console's English isn't anyone's choice: the cookie keeps it.
  if (!state.guest && !state.admin)
    document.cookie = localeCookie(next, location.protocol === 'https:');
}

export const i18n = {
  /** The UI language now. */
  get locale(): LunaLocale {
    return state.locale;
  },
  /** This device's override, or null to follow the person. */
  get deviceOverride(): LunaLocale | null {
    return state.device;
  },
  /** The signed-in person's language as this device last knew it (null = not chosen). */
  get userLocale(): LunaLocale | null {
    return state.user;
  },
  /** The business default the chain falls back to (null = English). */
  get businessLocale(): LunaLocale | null {
    return state.business;
  },

  /** Once in the browser (root layout): settle the chain and the cookie. */
  start(): void {
    apply();
  },

  /**
   * The person's saved preference (a BCP 47 tag from the API). `null` = they
   * never chose one (or cleared it): the business default applies. An
   * unknown tag changes nothing.
   */
  setUserLocale(tag: string | null | undefined): void {
    const next = tag === null ? null : toLunaLocale(tag);
    if (next === undefined || (next === null && tag !== null)) return;
    if (next === state.user) {
      apply();
      return;
    }
    state.user = next;
    write(USER_LOCALE_KEY, next);
    apply();
  },

  /**
   * The open business's default staff language (`settings.language`), or
   * null for English. Kept on this device so the account screens and the
   * next cold start (SPA, offline) use it too.
   */
  setBusinessLocale(tag: string | null | undefined): void {
    const next = toLunaLocale(tag) ?? null;
    if (next === state.business) return;
    state.business = next;
    write(BUSINESS_LOCALE_KEY, next);
    apply();
  },

  /**
   * Chosen on the sign-in screen, before anyone is signed in: it applies at
   * once and is saved to the account after sign-in (`syncAccountLocale`).
   */
  chooseBeforeSignIn(locale: LunaLocale): void {
    state.user = locale;
    write(USER_LOCALE_KEY, locale);
    write(PENDING_LOCALE_KEY, locale);
    apply();
  },

  /** The sign-in screen's choice still waiting to be saved, if any; clears it. */
  takePendingChoice(): LunaLocale | null {
    const pending = browser ? read(PENDING_LOCALE_KEY) : null;
    if (pending) write(PENDING_LOCALE_KEY, null);
    return pending;
  },

  /** This device's override (null = follow each person's own language). */
  setDeviceOverride(locale: LunaLocale | null): void {
    state.device = locale;
    write(DEVICE_LOCALE_KEY, locale);
    apply();
  },

  /** In the admin console (always English). */
  get inAdmin(): boolean {
    return state.admin;
  },

  /** The admin console opened: English until `leaveAdmin()`. */
  enterAdmin(): void {
    if (!browser || state.admin) return;
    state.admin = true;
    apply();
  },

  /** Back out of the admin console: the device / person chain again. */
  leaveAdmin(): void {
    if (!browser || !state.admin) return;
    state.admin = false;
    apply();
  },

  /** On a guest page: the guest's language (null = not on a guest page). */
  get guestLocale(): LunaLocale | null {
    return state.guest;
  },

  /**
   * A guest page opened (or its data changed): render in the language its
   * server load chose (`adoptGuestLocale`), the same as the first paint.
   * Browser only; the server keeps Paraglide's per-request locale.
   */
  enterGuest(locale: LunaLocale): void {
    if (!browser) return;
    state.guest = locale;
    apply();
  },

  /** Back to a staff screen: the device / person chain again. */
  leaveGuest(): void {
    if (!browser || state.guest === null) return;
    state.guest = null;
    apply();
  },

  /**
   * The guest picked a language in the store header: applies at once (no
   * reload; messages and menu names re-render) and is remembered on this
   * device for the next guest page load.
   */
  chooseGuest(locale: LunaLocale): void {
    if (!browser) return;
    state.guest = locale;
    document.cookie = guestLocaleCookie(locale, location.protocol === 'https:');
    apply();
  },
};

export { LOCALE_COOKIE };
