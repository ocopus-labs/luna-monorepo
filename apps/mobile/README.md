# apps/mobile: the Luna staff app for Android (NAT-03)

A Capacitor 8 shell around the TAURI-02 SPA build (`apps/web/build-spa`). There's one SPA artefact for the Tauri and Capacitor shells, and no remote `server.url`. iOS is NAT-10.

## Build

Needs Node 24, pnpm 10, JDK 21 (Android Studio's bundled JBR is used when `JAVA_HOME` isn't 21+) and the Android SDK with platform 36.

```sh
# SPA, then cap sync, then a debug APK (+ an unsigned release AAB with --release)
PUBLIC_API_BASE=https://api.<domain> PUBLIC_DISTRIBUTION=play \
  pnpm turbo run mobile:build --filter=mobile -- --release
# -> apps/mobile/dist/luna-<version>-debug.apk, luna-<version>-release-unsigned.aab

pnpm turbo run mobile:sync --filter=mobile   # SPA + cap sync only (then open android/ in Android Studio)
pnpm --filter mobile mobile:test             # the plugin's JVM unit tests (after one sync)
pnpm --filter mobile icons                   # regenerate launcher icons from packages/brand
```

`PUBLIC_*` values are baked into the SPA at build time. `PUBLIC_API_BASE` must be the API origin, and that API must list `https://localhost` (the app's origin) in `NATIVE_APP_ORIGINS`. Never put it in `FRONTEND_URL`.

### Against a local API on the emulator

```sh
adb reverse tcp:3020 tcp:3020
PUBLIC_API_BASE=http://localhost:3020 pnpm --filter web build:spa
pnpm --filter mobile mobile:build
adb install -r apps/mobile/dist/luna-0.1.0-debug.apk
```

Only debug builds allow cleartext http, and only to `localhost`, `127.0.0.1` and `10.0.2.2` (`android/app/src/debug/res/xml/network_security_config.xml`). Release builds are HTTPS only.

## Identity: one place, not final

`app-identity.properties` holds `appId`, `appName` and `appLinkHost`. `capacitor.config.ts` and `android/app/build.gradle` both read it, and a test fails if the id appears anywhere else. **`com.ocopuslabs.luna` isn't confirmed yet (NAT-01 / D-N19), and an applicationId can't change once a build is on Play.** The Kotlin namespace (`com.ocopuslabs.mobile`) is separate on purpose.

`versionName` is `package.json` `version`. `versionCode` is derived from it (`x*10000 + y*100 + z`) unless `-PversionCode` is passed. The app sends `x-ocopus-client: android/<versionName>` on every API call.

## App Links (domain not chosen)

- The intent filter claims `https://<appLinkHost>/invite/…` and `/pair/…`. The host is a placeholder (`app.example.in`). Override it per build with `--app-link-host=<host>` or `MOBILE_APP_LINK_HOST`.
- The web app serves `/.well-known/assetlinks.json` from `ANDROID_APP_LINKS_PACKAGE` + `ANDROID_APP_LINKS_SHA256` (`apps/web/.env.example`). Use the Play App Signing certificate's SHA-256 from Play Console, plus the upload or debug key for sideloaded tests. If either is empty, the file is `[]` and nothing is claimed.
- `/invite/…` and `/pair/…` open in the app (`$lib/native/shell.ts` `resolveDeepLink`).

## Sign-in without cookies

- **Two-step verification**: the API returns the pending second factor sealed to this device (`x-ocopus-two-factor`); the bearer transport keeps it in memory for the code step. "Trust this device" isn't offered in the app.
- **Google** (TAURI-07 shared design, `apps/api/src/lib/auth/native-oauth.ts`, `$lib/auth/native-google.ts`): the app starts a device-signed flow with a PKCE challenge, opens the API's sign-in URL in a Custom Tab (`openAuthSession`), Google returns to the API's registered callback, and the API sends the browser to `https://<appLinkHost>/auth/callback` (when Android 12+ verified the host for this install) or `<applicationId>://auth/callback` with a one-time code (single use, 60 s, bound to this install's key and verifier). The app exchanges it for a bearer session. The API's `NATIVE_AUTH_SCHEMES` must include the applicationId being built (the default lists `com.ocopuslabs.luna` and `.spike`).
- **Downloads** (exports, backup codes): fetched through the bearer transport and saved with `saveFile` (Downloads on Android 10+, the share sheet on 8–9).

## What lives where

| Piece | Where |
|---|---|
| Keystore token, P-256 device key (StrongBox when present), device id, biometric gate, WebView floor, bar colours | `packages/capacitor-device` (`@ocopus/capacitor-device`, Kotlin) |
| Store interfaces over the plugin (`keystoreStores`, `deferredBridge`), runtime detection | `packages/client-core/src/native` |
| Injection, back button, App Links, status bar, 426 screen, push wiring | `apps/web/src/lib/native`, `apps/web/src/lib/session/transport.ts` |
| WebView < 111 screen (before the bridge starts) | `android/app/src/main/java/com/ocopuslabs/mobile/MainActivity.kt` |

## Push (NAT-02)

- `@capacitor/push-notifications` with FCM. The app creates the Android notification channels (`orders`, `approvals`, `summaries`, `stock`, `device`) natively at process start and registers its token with the API through client-core's state machine. It asks for permission only on the orders, POS, tables or dashboard screens, never on first launch. Taps open the notification's screen (killed app included); in the foreground it shows an in-app toast.
- `google-services.json` is never committed. `mobile:sync` copies it from `GOOGLE_SERVICES_JSON` (a path; on the Windows dev machine `tmp-inv/firebase/google-services.json` under `D:/ocopus` when it exists) and fails with the fix when it has no client for the package being built. Without one the app builds with push off.
- `--benchmark` also builds `dist/luna-<version>-benchmark.apk`: the release build (baseline profile, no debug checks) signed with the debug key, with WebView debugging on, for cold-start measurement only (`docs/benchmarks/2026-10-20-apk-cold-start.md`). Never distribute it.
- `--app-id-suffix=.spike` (or `MOBILE_APP_ID_SUFFIX`) builds under `<appId>.spike` for local push tests while the Firebase project only knows the NAT-00 spike's package. Never ship it. Details: `docs/native/NAT-02-push.md`.

## Kiosk (NAT-06)

Shared kitchen screens and counters (not waiter phones or personal phones):

- **Keep awake**: `FLAG_KEEP_SCREEN_ON` on the window for the kitchen and counter modes, on top of the web Wake Lock the till and KDS already use.
- **Pin / lock**: `startLockTask()`. On an ordinary device that's screen pinning (Android asks to confirm; its own unpin gesture still works). When the app is the device owner it allow-lists itself first and the same call is a full lock task. A kitchen screen pins itself at launch; a counter opts in on Account › This device. The back button never leaves the app while it's held.
- **Leave**: a manager's till PIN, checked by `POST /api/v1/business/:id/manager-approvals/kiosk-exit` (same picker, five-strike lock and audit as discount approvals). Nothing about the PIN is stored on the device. Changing the device's mode doesn't unlock it; unpairing does.
- **Start on boot**: opt-in switch on This device (`KioskBootReceiver`). Android 10+ only lets it open the app as device owner or with "Display over other apps" allowed; otherwise it posts a notification to tap.
- **Dedicated device**: Account › This device › Set up a dedicated device documents pinning, `adb shell dpm set-device-owner <appId>/com.ocopuslabs.capacitor.device.KioskAdminReceiver` (on a freshly reset device with no accounts; undo is a factory reset) and battery exemptions. Provisioning is never automated here (MDM is NAT-18).

Kotlin: `packages/capacitor-device` (`Kiosk.kt`, `KioskReceivers.kt`); rules and state: `apps/web/src/lib/device/kiosk.ts`, `kiosk.svelte.ts`.

## Local store (OFF-01)

- `@ocopus/capacitor-store` (`packages/capacitor-store`, Kotlin) is the device read cache's store (read-layer-brief §4.7): SQLCipher for Android (`net.zetetic:sqlcipher-android`) in the app's private files, with a random raw 256-bit key wrapped by an AES-GCM key inside the Android Keystore. The WebView sends allow-listed statement ids and parameters only (`run`, `batch`); the SQL is client-core's `local-store/statements.json`, shipped as `android/src/main/assets/ocopus-store/statements.json` (a client-core test fails if the copy drifts). Our own plugin rather than `@capacitor-community/sqlite`, which exposes a generic `execute`.
- If the Keystore key is lost (restore onto another device) the store starts empty: it is a cache. `mobile:test` runs the plugin's JVM tests (`KvStore` over JDBC SQLite).

## Offline sales in the background (NAT-12)

- The till's outbox (OFF-03b/OFF-04) lives in the same SQLCipher store. While the app is open the JS replayer sends it; when the app is backgrounded or killed, `OutboxDrainWorker` (WorkManager, needs a network, Doze-friendly, linear backoff of 30 s per attempt) sends what's left. It is scheduled when the app pauses with unsent commands and 60 s after every capture.
- The worker is a Kotlin twin of the JS replayer (`OutboxDrainer`, same named statements and outcome rules). It sends the stored bytes the device key signed at capture and only signs the request (bearer token + device signature, from `@ocopus/capacitor-device` `DeviceCredentials`). `LunaApplication` wires the two plugins.
- Both take one lease lock (`drainLock`), so a command is never in flight from both; the server dedupes by command id anyway.
- The worker sends only to the API origin pinned in the APK: `capacitor.config.ts` copies the SPA's `PUBLIC_API_BASE` (from `apps/web/build-spa/_app/env.js`) into `plugins.OcopusStore.apiBase` at `cap sync`. Rebuild the SPA before syncing when the API changes.
- The store never deletes itself on a transient error any more (it holds unsent sales): a Keystore hiccup answers `STORE_UNAVAILABLE`; a file that can never be read is renamed `local.db.unreadable`.
- When the app comes back it rebuilds the local orders the worker touched (`takeBackgroundDrainReport`). A force-stop from Android settings cancels the job; the next app start sends.
- Logs: `adb logcat -s OcopusDrain` shows each run's outcome and counts (never a payload).
- `GOOGLE_SERVICES_JSON=off` builds with push off even when the local Firebase file exists; with `-- --app-id-suffix=.nat12` the test build installs beside the real app.

## Printing (NAT-05)

- `@ocopus/capacitor-print` (`packages/capacitor-print`, Kotlin) moves ESC/POS bytes; the layout is `@ocopus/print`, shared with the API's thermal receipt (TAURI-05). Transports: LAN raw TCP 9100 (with `DLE EOT` paper/cover status), Bluetooth Classic SPP to printers paired in Android settings (secure → insecure → RFCOMM channel 1, chunked writes, socket kept 20 s), USB OTG (printer-class bulk OUT, Android's per-device prompt), the Sunmi built-in printer (`sendRAWData`, bound only when Sunmi's print service exists). iMin is detected only (TODO: its SDK isn't on Maven Central; many iMin models expose the printer over USB).
- Permissions: `BLUETOOTH_CONNECT` (Android 12+, asked when adding a Bluetooth printer). No `BLUETOOTH_SCAN` and no location: the app never scans.
- Setup is Account › This device › Printers (`/device/printers`): printers, receipt printer, kitchen station → KOT printer, cash drawer. Config is device storage (`device:device-printers`).
- The till prints KOTs per station and receipts through the printers, kicks the drawer on cash, and falls back to `window.print()` for anything without a printer. The web build always uses `window.print()`.
- Local test: `node apps/mobile/scripts/escpos-mock.mjs --port=9100` is a fake LAN printer; on the emulator add it as `10.0.2.2:9100`.

## Permissions, widgets and shortcuts (native polish, 2026-11-05)

- **Permissions are asked just in time, never at app start.** `$lib/native/permissions.ts` (`ensurePermission`) shows our reason (`PermissionPrompt.svelte`), then Android's dialog through the app module's own `LunaShell` plugin (`shell/LunaShellPlugin.kt`, registered in `MainActivity`). Refused once: the reason again, then Android asks once more. Refused for good: "Open settings" (the app's details page). Location allowed but the device switch off: "Turn on location" (`ACTION_LOCATION_SOURCE_SETTINGS`; no Play services dependency, so it works on terminals without Google). State rules: `permissions/PermissionPolicy.kt` (JVM-tested).
  - **Location** (`ACCESS_COARSE_LOCATION` + `ACCESS_FINE_LOCATION`, foreground only): from "Use my location" (`@ocopus/ui/maps/locate` `setLocateGate`, installed by `startCapacitorShell`). `LunaChromeClient` grants the WebView's geolocation request when either is held (Capacitor's own client wants both, so "Approximate" would ask again every time).
  - **Notifications** (Android 13+): the push registration's ask (orders/POS/tables/dashboard screens) goes through the reason first. Channels are created natively at process start with names in the device's language (`notify/NotificationChannels.kt`, ids = `ANDROID_NOTIFICATION_CHANNELS`; `test/native-parity.test.ts`). Account › Notifications lists them with a link to each channel's system page.
  - **Camera**: the scan sheet asks first; denied for good offers "Open settings". Haptic tick on a successful scan (`performHapticFeedback`, no `VIBRATE`).
  - **Nearby devices**: `@ocopus/capacitor-print` keeps its own `BLUETOOTH_CONNECT` ask (Android 12+; no `BLUETOOTH_SCAN`, no location). Account › This device › Permissions shows it too.
  - Account › This device › **Permissions** (`/dashboard/device/permissions`): each permission, its state and why, with Allow or Open settings.
- **Widgets** (RemoteViews, `widgets/`): Today (net sales vs the same weekday last week, bills, average bill: `GET …/owner-home/today`, MANAGER+ only, never on a shared device), Orders (open and to-accept counts: `GET …/orders/counts`), Quick actions (New sale, Scan, Orders). `WidgetRefreshWorker` refreshes every 15 min while a data widget is placed, and on app foreground / business change; requests are signed like the NAT-12 drain (bearer + Keystore device signature, `DeviceCredentials`) to the APK-pinned origin (`plugins.LunaShell.apiBase`). Last figures are sealed with the Keystore (`DeviceCredentials.writeSealed`) and dropped on sign-out, business change or a 401/403. Logs: `adb logcat -s LunaWidgets` (outcomes only).
- **Shortcuts** (dynamic only: a static `shortcuts.xml` needs the literal package, which breaks `--app-id-suffix`): the last business, New sale, Scan, Orders. They, the widgets and the Quick Settings tile ("New sale", `NewSaleTileService`) open `<applicationId>://go/<target>` explicitly on `MainActivity`; `resolveDeepLink` allow-lists the targets and `/start?go=` picks the screen.
