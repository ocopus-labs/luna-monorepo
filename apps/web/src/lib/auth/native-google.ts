import { createPkcePair, detectRuntime, type PkcePair, type StaffUser } from '@ocopus/client-core';
import { NATIVE_OAUTH_CALLBACK_PATH, NATIVE_OAUTH_LIMITS } from '@ocopus/domain/browser';
import { goto } from '$app/navigation';
import { IS_SPA } from '$lib/platform';
import { browserStaffAuth } from '$lib/session/staff';
import { DESKTOP_SCHEME } from '$lib/native/shell';
import { usesBearer } from '$lib/session/transport';

/**
 * "Continue with Google" in the native apps (TAURI-07 shared design,
 * native-apps-brief §4.3). Google refuses OAuth inside a WebView, and the app
 * has no cookie the web flow could finish with, so:
 *
 * 1. a PKCE pair is made here; the verifier never leaves this module;
 * 2. the API (device-signed request) starts a flow for this device and
 *    returns its sign-in URL, which opens in a Custom Tab;
 * 3. Google returns to the API's registered callback; the API sends the
 *    browser to the app's callback (its App Link when Android verified it,
 *    else `<applicationId>://auth/callback`) with a one-time code;
 * 4. `completeNativeSignIn` (from the deep-link handler) trades code +
 *    verifier for a device-bound bearer session (the transport keeps the
 *    token in the keystore), and the sign-in page carries on as after a
 *    password sign-in.
 *
 * One sign-in at a time; nothing about it is stored, so an app killed while
 * the browser was open just asks again. Tauri (TAURI-04/07) plugs its own
 * opener and `ocopus://auth/callback` into the same flow.
 */

export type NativeSignInFailure = 'cancelled' | 'failed' | 'expired' | 'unavailable';

export class NativeSignInError extends Error {
  constructor(readonly reason: NativeSignInFailure) {
    super(
      reason === 'cancelled'
        ? 'Google sign-in was cancelled.'
        : reason === 'unavailable'
          ? 'Google sign-in isn’t available in this app.'
          : "Google sign-in didn't finish.",
    );
    this.name = 'NativeSignInError';
  }
}

/** What the flow needs from the shell; injected so it is unit-tested. */
export interface NativeSignInShell {
  /** The callback this install can receive. */
  redirectUri(): Promise<string>;
  /** Open the sign-in URL in the system browser. */
  openBrowser(url: string): Promise<void>;
  /** Run `fn` the next time the app is foregrounded; returns the unsubscribe. */
  onNextResume(fn: () => void): Promise<() => void>;
  start(input: {
    provider: 'google';
    codeChallenge: string;
    redirectUri: string;
  }): Promise<{ url: string }>;
  exchange(input: { code: string; codeVerifier: string }): Promise<{ user: StaffUser }>;
  pkce(): Promise<PkcePair>;
}

/** After the app comes back, how long to wait for the callback before calling it cancelled. */
export const RETURN_GRACE_MS = 2500;

interface Pending {
  pkce: PkcePair;
  resolve: (user: StaffUser) => void;
  reject: (error: unknown) => void;
  cleanup: () => void;
  exchanging: boolean;
}

export function createNativeSignIn(shell: NativeSignInShell) {
  let pending: Pending | null = null;

  function settle(p: Pending, fn: () => void) {
    if (pending !== p) return;
    pending = null;
    p.cleanup();
    fn();
  }

  return {
    get busy(): boolean {
      return pending !== null;
    },

    async begin(): Promise<StaffUser> {
      const previous = pending;
      if (previous) settle(previous, () => previous.reject(new NativeSignInError('cancelled')));
      const pkce = await shell.pkce();
      const redirectUri = await shell.redirectUri();
      const { url } = await shell.start({
        provider: 'google',
        codeChallenge: pkce.challenge,
        redirectUri,
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      let grace: ReturnType<typeof setTimeout> | undefined;
      const resumed: { off?: () => void } = {};
      const result = new Promise<StaffUser>((resolve, reject) => {
        const p: Pending = {
          pkce,
          resolve,
          reject,
          exchanging: false,
          cleanup: () => {
            clearTimeout(timer);
            clearTimeout(grace);
            resumed.off?.();
          },
        };
        pending = p;
        timer = setTimeout(
          () => settle(p, () => reject(new NativeSignInError('expired'))),
          NATIVE_OAUTH_LIMITS.flowTtlSeconds * 1000,
        );
      });
      const mine = pending!;
      // Back in the app without a callback (the tab was closed): cancelled.
      resumed.off = await shell.onNextResume(() => {
        grace = setTimeout(() => {
          if (pending === mine && !mine.exchanging) {
            settle(mine, () => mine.reject(new NativeSignInError('cancelled')));
          }
        }, RETURN_GRACE_MS);
      });
      try {
        await shell.openBrowser(url);
      } catch {
        settle(mine, () => mine.reject(new NativeSignInError('unavailable')));
      }
      return result;
    },

    /**
     * The callback arrived (`resolveDeepLink` → `auth-callback`). False when
     * no sign-in was waiting for it (an old link, or the app was restarted).
     */
    async complete(callback: { code: string | null; error: string | null }): Promise<boolean> {
      const p = pending;
      if (!p || p.exchanging) return false;
      if (callback.error || !callback.code) {
        const reason = callback.error === 'access_denied' ? 'cancelled' : 'failed';
        settle(p, () => p.reject(new NativeSignInError(reason)));
        return true;
      }
      p.exchanging = true;
      try {
        const { user } = await shell.exchange({
          code: callback.code,
          codeVerifier: p.pkce.verifier,
        });
        settle(p, () => p.resolve(user));
      } catch (error) {
        settle(p, () => p.reject(error));
      }
      return true;
    },
  };
}

// ── The Android app's instance ─────────────────────────────────────────

/** Whether "Continue with Google" can run here: the web, the Android app or the desktop app. */
export function googleSignInAvailable(): boolean {
  if (!usesBearer()) return true;
  const runtime = detectRuntime();
  return IS_SPA && (runtime === 'capacitor-android' || runtime === 'tauri');
}

/** Whether the native flow (not the web redirect) is the one to use. */
export function usesNativeGoogle(): boolean {
  return usesBearer() && googleSignInAvailable();
}

const native = () => import('$lib/native/capacitor');

let instance: ReturnType<typeof createNativeSignIn> | null = null;

function androidSignIn() {
  instance ??= createNativeSignIn({
    async redirectUri() {
      const info = await (await native()).appInfo();
      // The App Link when Android verified the domain for this install, else
      // the app's own scheme (always, until the domain is chosen).
      return info.appLinkVerified && info.appLinkHost
        ? `https://${info.appLinkHost}${NATIVE_OAUTH_CALLBACK_PATH}`
        : `${info.appId.toLowerCase()}:/${NATIVE_OAUTH_CALLBACK_PATH}`;
    },
    openBrowser: async (url) => (await native()).openAuthSession(url),
    onNextResume: async (fn) => (await native()).onNextResume(fn),
    start: (input) => browserStaffAuth().nativeOAuthStart(input),
    exchange: (input) => browserStaffAuth().nativeOAuthExchange(input),
    pkce: () => createPkcePair(),
  });
  return instance;
}

const desktop = () => import('$lib/native/tauri');

/**
 * The desktop app's instance (TAURI-04): the system browser through our own
 * `open_auth_url` command (the API's sign-in page only), back through the
 * `ocopus://auth/callback` deep link, which the single-instance plugin hands
 * to the running app. "Came back" is the window regaining focus.
 */
function desktopSignIn() {
  instance ??= createNativeSignIn({
    redirectUri: async () => `${DESKTOP_SCHEME}:/${NATIVE_OAUTH_CALLBACK_PATH}`,
    openBrowser: async (url) => (await desktop()).openAuthSession(url),
    onNextResume: async (fn) => (await desktop()).onNextResume(fn),
    start: (input) => browserStaffAuth().nativeOAuthStart(input),
    exchange: (input) => browserStaffAuth().nativeOAuthExchange(input),
    pkce: () => createPkcePair(),
  });
  return instance;
}

function shellSignIn() {
  return detectRuntime() === 'tauri' ? desktopSignIn() : androidSignIn();
}

/** Run the native Google sign-in; resolves with the signed-in user. */
export function signInWithGoogleNative(): Promise<StaffUser> {
  return shellSignIn().begin();
}

/** The deep-link handler's entry (`$lib/native/capacitor.ts`). */
export async function completeNativeSignIn(callback: {
  code: string | null;
  error: string | null;
}): Promise<void> {
  const handled = await shellSignIn().complete(callback);
  if (handled) return;
  // Nothing was waiting (the app restarted while the browser was open): say
  // so on the sign-in page rather than dropping the user somewhere else.
  const here = location.pathname;
  if (here === '/login' || here === '/register') {
    await goto('/login?error=failed', { replaceState: true });
  }
}
