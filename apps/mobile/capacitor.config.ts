import type { CapacitorConfig } from '@capacitor/cli';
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
  },
};

export default config;
