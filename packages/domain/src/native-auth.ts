/**
 * Sign-in in the native apps without cookies (tauri-offline-brief §3.3,
 * native-apps-brief §4.3, TAURI-07). Shared by the API, client-core and the
 * shells so every side agrees on the header names, paths and limits.
 *
 * Two pieces:
 *
 * 1. **Two-step verification in bearer mode.** Better Auth keeps the pending
 *    second factor in a signed `two_factor` cookie between the password step
 *    and the code step. An app sends no cookies, so the API hands that value
 *    back in {@link TWO_FACTOR_PENDING_HEADER}, sealed to the device that
 *    signed the password request, and the app sends it back on the code step.
 *    It is held in memory only, never stored.
 *
 * 2. **Google (and later other providers) through the system browser.** The
 *    app can't run OAuth inside its WebView (Google refuses embedded
 *    browsers), so:
 *    - the app (device-signed) starts a flow with a PKCE `S256` challenge and
 *      the callback it wants ({@link NATIVE_OAUTH_PATHS.start});
 *    - it opens the returned URL in the system browser (Custom Tabs);
 *    - the API runs the normal Google sign-in on its own origin (the
 *      registered redirect URI is unchanged), then sends the browser to the
 *      app's callback with a **one-time code**: 256-bit, single use, valid for
 *      {@link NATIVE_OAUTH_LIMITS.codeTtlSeconds} seconds, bound to the device
 *      that started the flow. The session token never appears in a URL;
 *    - the app (device-signed) exchanges code + verifier for a device-bound
 *      bearer session ({@link NATIVE_OAUTH_PATHS.exchange}).
 *    Android returns through an App Link on the web app's domain when Android
 *    verified it, else through the app's own scheme. Tauri uses the
 *    `ocopus://auth/callback` deep link (`tauri-plugin-deep-link`).
 */

/** Response header (sealed pending second factor) and the request header it goes back in. */
export const TWO_FACTOR_PENDING_HEADER = 'x-ocopus-two-factor';

/** Better Auth paths (under `/api/auth`). */
export const NATIVE_OAUTH_PATHS = {
  start: '/native/oauth/start',
  begin: '/native/oauth/begin',
  finish: '/native/oauth/finish',
  exchange: '/native/oauth/exchange',
} as const;

/** Providers the native flow can start. */
export const NATIVE_OAUTH_PROVIDERS = ['google'] as const;
export type NativeOAuthProvider = (typeof NATIVE_OAUTH_PROVIDERS)[number];

/** The path every native callback ends in: `<scheme>://auth/callback` or `https://<host>/auth/callback`. */
export const NATIVE_OAUTH_CALLBACK_PATH = '/auth/callback';

/**
 * Custom schemes the API returns to when `NATIVE_AUTH_SCHEMES` isn't set: the
 * Tauri desktop app's, and the Android app's applicationId (reverse-DNS,
 * RFC 8252 §7.1; it mirrors `apps/mobile/app-identity.properties`, plus the
 * `.spike` suffix the local push builds use). Deploys set the env instead.
 */
export const NATIVE_AUTH_DEFAULT_SCHEMES = [
  'ocopus',
  'com.ocopuslabs.luna',
  'com.ocopuslabs.luna.spike',
] as const;

export const NATIVE_OAUTH_LIMITS = {
  /** How long the browser part may take, start to callback. */
  flowTtlSeconds: 600,
  /** How long the one-time code in the callback works. */
  codeTtlSeconds: 60,
  /** Exchange attempts per device (or enrolling key) per minute. */
  exchangesPerMinute: 10,
  /** Flow starts per device (or enrolling key) per minute. */
  startsPerMinute: 10,
  /** PKCE verifier length bounds (RFC 7636 §4.1). */
  verifierMinLength: 43,
  verifierMaxLength: 128,
} as const;

/**
 * Whether `uri` names a native callback: `<scheme>://auth/callback` for a
 * scheme in `schemes`, or `https://<host>/auth/callback` for a host in
 * `hosts`. No query, fragment, credentials or port tricks.
 */
export function isNativeCallbackUri(
  uri: unknown,
  allowed: { schemes: readonly string[]; hosts: readonly string[] },
): boolean {
  if (typeof uri !== 'string' || uri.length > 200) return false;
  // `<scheme>://<host><path>` and nothing else: no userinfo, port, query,
  // fragment or percent-escapes (this package has no URL global; a strict
  // pattern is also easier to reason about than a parser).
  const m = /^([a-z][a-z0-9+.-]*):\/\/([a-z0-9.-]+)(\/[a-z/]*)$/i.exec(uri);
  if (!m) return false;
  const scheme = m[1]!.toLowerCase();
  const host = m[2]!.toLowerCase();
  const path = m[3]!;
  if (scheme === 'https') {
    return allowed.hosts.includes(host) && path === NATIVE_OAUTH_CALLBACK_PATH;
  }
  if (['http', 'javascript', 'data', 'file', 'vbscript'].includes(scheme)) return false;
  if (!allowed.schemes.includes(scheme)) return false;
  // `scheme://auth/callback`: host `auth`, path `/callback`.
  return `/${host}${path}` === NATIVE_OAUTH_CALLBACK_PATH;
}
