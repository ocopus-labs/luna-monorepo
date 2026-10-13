# NAT-00: Capacitor spike kit (throwaway)

A Capacitor 8 Android shell, **never shipped**, that measures what the native-apps brief (§9 NAT-00, §10.1) needs before we commit to Capacitor (D-N2) and to the WebView floor (D-N13). App id `com.ocopuslabs.luna.spike`, name "Luna Spike". The real id stays unused.

It is outside the pnpm workspace (`apps/*`, `packages/*`, `tools/*`), has its own lockfile, and turbo and CI never see it. Delete the folder when NAT-00 is done.

Results and per-device instructions: **[RESULTS.md](RESULTS.md)**.

## What's in the APK

| Piece | Where |
|---|---|
| Launcher with presets: hosted preview (`server.url`), LAN stack, bundled SPA (the TAURI-02 build, plus an optional `build.target chrome90` variant), custom URL. The last choice is remembered and can open directly on start. | `launcher/index.html`, `MainActivity.kt` (builds the Capacitor config at runtime) |
| Measurement harness: injected at document start into every page (ES5, so it runs on old WebViews). Records cold start, boot/syntax errors, scroll fps (real touch swipes) and JS heap. A "NAT" pill drives it. | `launcher/harness.js`, `SpikePlugin.kt`, `SpikeJsBridge.kt`, `Swiper.kt` |
| Spike screen: device, WebView, RAM and GMS facts, result tables, print tests, push token, Send results. | `launcher/spike.html`, `spike.js` |
| WebView gate check: syntax, API and CSS features with the minimum Chromium version for each. | `launcher/gate.html` |
| KDS soak sampler: app PSS plus JS heap and DOM nodes every N minutes to a CSV. Keeps the screen on and survives renderer crashes. | `Soak.kt`, `SpikeWebViewClient.kt` |
| Print test plugin (Kotlin), raw ESC/POS: LAN 9100, Bluetooth SPP (secure → insecure → channel 1, chunked), Sunmi built-in (`com.sunmi:printerlibrary`, Maven Central), iMin built-in (`IminPrinterLibrary` 2.0, JitPack). | `print/`, `src/vendor/` |
| Golden ticket: header, items, a Devanagari line as raw UTF-8 and as a GS v 0 raster, QR, cut, drawer kick. 2,738 bytes. | `golden/` |
| FCM: `@capacitor/push-notifications` behind a missing-config guard. | `spike.js`, `SpikePlugin.pushStatus` |

Results live on the device at `/sdcard/Android/data/com.ocopuslabs.luna.spike/files/nat00/` (`results.jsonl`, `soak-*.csv`, `device.json`). **Send results** on the Spike screen shares all of them.

## Build

Needs Node 24, pnpm 10, JDK 21 (Android Studio's JBR is picked up automatically) and Android SDK platform 36. Run from the repo root on Windows:

```powershell
pwsh spikes/nat-00-capacitor/build.ps1 -BuildSpa -Legacy -Release `
  -GoogleServicesJson D:\ocopus\tmp-inv\firebase\google-services.json
```

- Output: `spikes/nat-00-capacitor/dist/luna-spike-debug.apk` (sideload this one) and, with `-Release`, `dist/luna-spike-release-unsigned.apk` (unsigned, so it won't install until you sign it).
- Without `-BuildSpa` the script reuses an existing `apps/web/build-spa`. Without `-Legacy` the chrome90 variant is left out.
- `-NoVendorSdks` builds without Sunmi/iMin. The two built-in transports then report "needs SDK".
- `google-services.json` is copied to `android/app/` (gitignored). You can also set `NAT00_GOOGLE_SERVICES_JSON` instead of passing the parameter.

Install: `adb install -r spikes/nat-00-capacitor/dist/luna-spike-debug.apk`, or copy the APK to the device and open it (allow "install unknown apps").

## Tools

| Tool | Use |
|---|---|
| `tools/mock-printer-9100.mjs` | Fake LAN printer. Stores each job and diffs it byte-for-byte against `golden/ticket.bin`. |
| `tools/send-test-push.mjs` | FCM HTTP v1 sender. Builds the JWT by hand with no SDK: `--token <from Spike screen> --key <service-account.json>` (or `GOOGLE_APPLICATION_CREDENTIALS`). Add `--data-only` for a data message. |
| `tools/cold-start-adb.ps1` | Scripted cold starts (force-stop, then `am start -W` with the target as extras). Prints medians. |
| `tools/soak-adb.ps1` | PC-side soak sampler that includes the WebView **renderer** PSS, which the app itself can't read. |
| `tools/seed-local.mjs`, `tools/kds-traffic.mjs` | Seed a business, then generate a steady stream of kitchen orders. **Local test stack only**: both refuse the hosted preview. |
| `tools/cdp-eval.mjs` | Run JS in the app's WebView over DevTools. Used to drive the emulator proof. |

adb can pick the target directly:

```
adb shell am start -n com.ocopuslabs.luna.spike/.MainActivity --es nat00.mode remote --es nat00.url https://frontend.rohitk06.in/login
adb shell am start -n com.ocopuslabs.luna.spike/.MainActivity --es nat00.mode bundled --es nat00.apiBase https://api.example --es nat00.variant legacy
```

## Spike-only shortcuts (never in NAT-03)

- `addJavascriptInterface` on every origin, the harness injected into every origin, and `allowNavigation: ["*"]`, cleartext and mixed content all allowed.
- The bundled SPA's API origin is changed at runtime by rewriting `/_app/env.js`.
- `minSdk` is 24, not 26, so the APK installs on the Android 7.x terminals R-N3 is about.
- A `server.url` shell. The brief (§4.1) rules this out for the stores.
