import type { QueryClient } from '@tanstack/svelte-query';
import { CONSENT_POLICY_VERSION } from '@ocopus/domain/browser';
import {
  STORAGE_KEYS,
  adoptUser,
  browserStorage,
  clearAllQueries,
  clearUserStorage,
  createStaffAuth,
  createStaffClient,
  detectRuntime,
  disposeSessionResources,
  loginUrl,
  maintenanceUrl,
  readStored,
  acknowledgeNotice,
  removeStored,
  writeStored,
  returnToFromUrl,
  stopImpersonation,
  type PolicyClient,
  type StaffAuth,
} from '@ocopus/client-core';
import { toast } from '@ocopus/ui';
import { publicEnv } from '$lib/env';
import { IS_SPA } from '$lib/platform';
import { apiFetch, bearerTransport } from './transport';
import { lockLocal, wipeAllUsersLocal } from '$lib/local/store';
import { clearServiceWorkerRuntime } from '$lib/pwa/clear-runtime';
import { forgetDevicePinOnSignOut } from '$lib/offline/pin-signout';
import { clearPostHogStorage, productAnalytics } from '$lib/analytics/gate';

/**
 * The browser's Better Auth client (`/api/auth`, via the dev proxy when
 * PUBLIC_API_BASE is empty). In the SPA build on another origin it signs in
 * through the device-bound bearer transport (TAURI-02, `transport.ts`).
 */
export function browserStaffAuth(): StaffAuth {
  return createStaffAuth({ baseUrl: publicEnv().PUBLIC_API_BASE, fetch: apiFetch() });
}

let client: PolicyClient | undefined;

/**
 * The browser's staff API client (PRD 00 `FND-FR-21`): a 401 sends the user
 * to `/login?returnTo=<here>&reason=session-expired`.
 */
export function browserStaffClient(): PolicyClient {
  client ??= createStaffClient({
    baseUrl: publicEnv().PUBLIC_API_BASE,
    fetch: apiFetch(),
    onUnauthorized: () => {
      const to = loginUrl(returnToFromUrl(new URL(window.location.href)), 'session-expired');
      // The device read cache is locked, not wiped: the same user gets an
      // instant warm boot after signing in again (read-layer-brief §9.2).
      void lockLocal().finally(() => window.location.assign(to));
    },
    // A 503 MAINTENANCE (FND-FR-26, D17): super admins never get one; inside
    // the console it would only be a stale state, so stay there.
    onMaintenance: () => {
      const here = new URL(window.location.href);
      if (here.pathname.startsWith('/admin') || here.pathname === '/maintenance') return;
      window.location.assign(maintenanceUrl(returnToFromUrl(here)));
    },
  });
  return client;
}

/** What the sign-up form chose, held for the tab until the first session (AUTH-FR-09). */
export interface PendingSignupConsent {
  marketing: boolean;
}

/**
 * The privacy-notice version the API records against (compliance PR-5): the
 * one constant in `@ocopus/domain`, so the app and the API agree.
 */
export const CONSENT_VERSION = CONSENT_POLICY_VERSION;

/**
 * Everything that happens right after any successful sign-in, before the
 * redirect: purge a previous user's leftovers on this device (`FND-FR-77`)
 * and record the sign-up consent choices if this tab holds them
 * (`AUTH-FR-09`). A failed consent post is not fatal: the consent
 * interstitial asks again (`AUTH-FR-30`).
 */
export async function afterSignIn(user: { id: string }): Promise<void> {
  const areas = browserStorage();
  // CQ-22 (A-27): read the sign-up choices first. They are cleared with the
  // previous user's leftovers just below (`clearOn: 'logout'`), so on a
  // device someone else used before, the choice made on the sign-up form was
  // lost and the notice screen asked about marketing a second time.
  const pending = readStored<PendingSignupConsent>(areas, STORAGE_KEYS.pendingSignupConsent);
  const previous = readStored<string>(areas, STORAGE_KEYS.lastUser);
  // Another user's device cache goes with their storage keys (§9.2).
  if (previous && previous !== user.id) await wipeAllUsersLocal();
  adoptUser(areas, user.id);
  if (!pending) return;
  // Kept for the interstitial until it is recorded (the wipe removed it).
  writeStored<PendingSignupConsent>(areas, STORAGE_KEYS.pendingSignupConsent, pending);
  try {
    // The sign-up form showed the notice: record the acknowledgement of
    // this version, plus the optional marketing choice (compliance PR-5).
    await acknowledgeNotice(browserStaffClient(), {
      version: CONSENT_VERSION,
      marketing: pending.marketing,
    });
    removeStored(areas, STORAGE_KEYS.pendingSignupConsent);
  } catch {
    // Kept for the interstitial; nothing to tell the user yet.
  }
}

/**
 * Sign out of the staff identity (`signOutEverywhere`, `FND-FR-76`): end the
 * session, drop every query and toast, remove user-scoped storage (the setup
 * draft among it), wipe the device read cache and the worker's runtime
 * caches (awaiting the worker's answer), then hard-navigate so no in-memory
 * state of this user survives.
 */
/**
 * Leave a support session (pa19, ADM-FR-03): the server ends it and restores
 * the admin's own session; the browser then forgets everything the target's
 * session loaded (queries, sockets, stored state) and reloads hard.
 */
/**
 * Sign-out step 2b (pwa-brief §6.9, native-apps-brief §6.6): delete this
 * device's push subscription while the session still authorises it (3 s at
 * most), then unsubscribe and forget it. The Android app's FCM registration
 * or the browser's Web Push one. Never throws. Also run when a support
 * session starts or ends, so an admin's browser never gets the other
 * account's alerts.
 */
export async function stopDeviceAlerts(): Promise<void> {
  if (IS_SPA) {
    if (detectRuntime() !== 'capacitor-android') return;
    await import('$lib/native/push')
      .then((push) => push.nativePushSignOut())
      .catch(() => undefined);
    // The home-screen widgets forget the business and every saved figure.
    await import('$lib/native/luna-shell')
      .then((shell) => shell.clearWidgetContext())
      .catch(() => undefined);
    return;
  }
  await import('$lib/pwa/web-push').then((push) => push.webPushSignOut()).catch(() => undefined);
}

export async function leaveSupportSession(
  queryClient: QueryClient,
  landing: string,
): Promise<void> {
  let restored = false;
  await stopDeviceAlerts();
  try {
    restored = (await stopImpersonation(browserStaffClient())).restored;
  } finally {
    await clearAllQueries(queryClient);
    disposeSessionResources();
    // Product analytics forgets this person (PostHog plan §1.3).
    productAnalytics.reset();
    clearPostHogStorage();
    clearUserStorage(browserStorage());
    // Neither identity's device cache survives a support session (§9.2).
    await Promise.all([wipeAllUsersLocal(), clearServiceWorkerRuntime()]);
    toast.clear();
    window.location.assign(restored ? landing : '/login');
  }
}

export async function signOutEverywhere(queryClient: QueryClient): Promise<void> {
  // Step 2b (pwa-brief §6.9, native-apps-brief §6.6): stop this device's
  // alerts while the session still authorises the DELETE (3 s at most).
  await stopDeviceAlerts();
  // OFF-02c: a device PIN not kept here is deregistered the same way.
  await forgetDevicePinOnSignOut(browserStaffClient());
  try {
    await browserStaffAuth().signOut();
  } finally {
    // The SPA's bearer token (TAURI-02); `clearUserStorage` drops it too.
    await bearerTransport()?.forgetSession();
    await clearAllQueries(queryClient);
    // Step 5/6 (read-layer-brief §9.2): the device read cache of every user
    // (device scope stays) and the worker's runtime caches. The worker
    // answers when done (1 s at most), so the navigation below can't cut the
    // clean-up short (finding 7). Device keys and the app shell stay.
    await Promise.all([wipeAllUsersLocal(), clearServiceWorkerRuntime()]);
    disposeSessionResources();
    clearUserStorage(browserStorage());
    toast.clear();
    window.location.assign('/login');
  }
}
