import type { CapacitorConfig } from '@capacitor/cli';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readIdentity } from './scripts/identity.cjs';

/**
 * The Luna staff app shell (NAT-03, native-apps-brief §4.1).
 *
 * - `webDir` is the TAURI-02 SPA artefact (`pnpm --filter web build:spa`,
 *   `apps/web/build-spa`): one SPA build feeds the Tauri and Capacitor shells.
 *   `cap sync` copies it into the APK; there is no remote `server.url` (a
 *   store build that loads the hosted site would be a 4.2 "repackaged
 *   website" rejection and can't work offline, §4.1).
 * - The app is served from `https://localhost` (Capacitor's default Android
 *   scheme and host). That origin is cross-site to the API, so the app signs
 *   in with the TAURI-03 device-bound bearer session; the API must list
 *   `https://localhost` in `NATIVE_APP_ORIGINS` (never in `FRONTEND_URL`).
 * - appId and appName come from `app-identity.properties`, the one place
 *   they are set (NAT-01 / D-N19: the id is not confirmed and is immutable
 *   once published).
 */
const identity = readIdentity();

/**
 * The API origin the SPA was built with (`PUBLIC_API_BASE`, baked into
 * `build-spa/_app/env.js`), pinned for the native background outbox drain
 * (NAT-12, `@ocopus/capacitor-store`). The plugin only sends the outbox and
 * its bearer session there; the WebView can't point it anywhere else. Read
 * at `cap sync` time, so it always matches the SPA in the same APK.
 */
function spaApiBase(): string | undefined {
  // The CLI evaluates this file as CommonJS from apps/mobile.
  const here = typeof __dirname === 'string' ? __dirname : process.cwd();
  const file = join(here, '..', 'web', 'build-spa', '_app', 'env.js');
  if (!existsSync(file)) return undefined;
  const m = /PUBLIC_API_BASE:\s*"([^"]*)"/.exec(readFileSync(file, 'utf8'));
  return m?.[1] || undefined;
}
const apiBase = spaApiBase();

const config: CapacitorConfig = {
  appId: identity.appId,
  appName: identity.appName,
  webDir: '../web/build-spa',
  // Capacitor's debug builds log every plugin call's options to logcat; those
  // include the session token and device PINs (OFF-02c), so never log them.
  loggingBehavior: 'none',
  android: {
    // No http:// subresources on the https://localhost page. (http://localhost
    // is a secure context, so a debug build can still reach a local API
    // through `adb reverse`; see android/app/src/debug.)
    allowMixedContent: false,
  },
  server: {
    androidScheme: 'https',
    hostname: 'localhost',
  },
  plugins: {
    SystemBars: {
      // Capacitor pads the WebView by the system bar insets and exposes them
      // as --safe-area-inset-* (the web shell already uses env(safe-area-*)).
      insetsHandling: 'css',
    },
    PushNotifications: {
      // NAT-02: in the foreground the app shows its own toast (apps/web
      // $lib/native/push.ts), so the OS banner stays off (iOS; Android never
      // shows one for a foreground FCM message).
      presentationOptions: [],
    },
    // NAT-12: the only origin the background drain sends to (see spaApiBase).
    ...(apiBase && { OcopusStore: { apiBase } }),
    // NAT-13: the only origin the hub client reads the trust list
    // (`devices/keys`: who the hub is, which key to pin) from.
    ...(apiBase && { OcopusHub: { apiBase } }),
    // The home-screen widgets read today's counts (and, for a manager's own
    // phone, figures) only from this origin (MainActivity's LunaShell plugin).
    ...(apiBase && { LunaShell: { apiBase } }),
  },
};

export default config;
