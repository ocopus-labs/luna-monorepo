# NAT-00 results

One page: device × metric, then go/no-go on the WebView floor (D-N13) and on Capacitor (D-N2). Source: native-apps brief §9 NAT-00, §10.1, §3.4, R-N3/R-N4. Kit: [README.md](README.md).

**Status:** kit built and proven on an **emulator only**. Every device row is blank until the hardware runs arrive. Decisions stay **pending** until then.

## 1. Device × metric

Pass thresholds come from §10.1 and are pre-filled in the header. "Cold" means process start (`Process.getStartElapsedRealtime`) to the app's first contentful paint, read from the harness. "Ready" means the SvelteKit router has started. Cold starts are the median of 5. Fps is the median of 3 scripted runs over the POS menu grid. Each run is 12 touch swipes.

| Device (class) | Android · WebView · GMS · RAM | Gate check (D-N13) | Cold start, hosted `server.url` (< 3 s) | Cold start, bundled SPA (< 3 s) | POS scroll fps avg / min 1 s / p5 (≥ 50) | KDS 12 h soak: JS heap Δ, app PSS Δ, renderer PSS Δ (≤ 30 %) | Print golden ticket: LAN · BT SPP · built-in (built-in < 1 s) | FCM push, app killed (after battery guide) |
|---|---|---|---|---|---|---|---|---|
| **Emulator (not a device)**: Pixel Tablet AVD, x86_64, host GPU (RTX 3060), 4 GB | 16 (SDK 36) · 134.0.6998.135 · yes · 4 GB | pass (Chrome 134, all features) | FCP **2,140 ms**, ready 2,242 ms (n=4; `am` TotalTime 1,586 ms) | FCP **2,022 ms**, ready 1,850 ms (n=5); chrome90 variant FCP 2,297 ms (n=3) | bundled **59.8 / 59 / 59.5**; LAN SSR **59.8 / 58 / 59.9**; 0 frames > 50 ms | 11 min only (emulator): JS heap flat (coarse buckets), app PSS −2.7 %, renderer PSS +2.5 %, 0 crashes | LAN to the mock: **byte-exact MATCH**, 7 ms; BT: n/a (no BT on the AVD); Sunmi/iMin: n/a (service absent, reported cleanly) | foreground ✓, app killed ✓ (tray + tap opens the app) |
| ₹10k tablet (Redmi Pad SE / Galaxy Tab A9) | | | | | | | | — |
| Budget phone, Xiaomi/Redmi (HyperOS) | | | | | at 393 px: | — | | |
| Budget phone, Samsung Galaxy A | | | | | at 393 px: | — | | |
| Sunmi terminal (current model) | | | | | | | built-in: | foreground only if no GMS |
| Sunmi terminal (older unit, record WebView) | | | | | — | — | built-in: | — |
| iMin terminal (Swan / Falcon) | | | | | | | built-in: | foreground only if no GMS |

Read the emulator row as "the kit works", not as performance. An x86 emulator on a desktop GPU is far faster than a ₹10k tablet. Its fps only shows that the scripted swipes produce real compositor scrolling: the menu grid moved 0 → 1,144 px and back on every run.

## 2. Emulator proof: what was checked (2026-10-13)

AVD `nat00_pixel_tablet` (`system-images;android-36.1;google_apis_playstore;x86_64`, Pixel Tablet profile, RAM set to 4 GB). Local stack: API on :3010 and web dev on :5181, both against **`pos_test`**. The hosted preview was used read-only: its sign-in page only, never signed in, nothing written.

| Check | Result |
|---|---|
| Launcher, remembered choice, "open directly on start", second "Spike launcher" icon | works ([01-launcher.png](results/emulator/01-launcher.png)) |
| Hosted preview via runtime `server.url` | loads. Cold FCP median 2,140 ms (runs 2,026–2,392). Run 1 after install was the first fetch with an empty HTTP cache and logged after the 20 s window, so it isn't counted. |
| Bundled SPA (TAURI-02 build) via `https://localhost` | boots and signs in with **bearer** auth against the local API (`NATIVE_APP_ORIGINS=https://localhost`), then reaches the POS ([04](results/emulator/04-bundled-local-login.png), [05](results/emulator/05-bundled-pos.png)). The API origin is switched at runtime by rewriting `_app/env.js`. |
| Bundled SPA against the **hosted** API | boots to "Can't reach the server" ([03](results/emulator/03-bundled-legacy-login.png)). `backend.rohitk06.in` doesn't allow the `https://localhost` origin (preflight 404), so the bundled-SPA cold-start number is boot-to-first-screen only. To sign in on a device, add `https://localhost` to the preview API's `NATIVE_APP_ORIGINS` (needs TAURI-03 deployed) or use a LAN stack. |
| LAN stack via `server.url` (`http://10.0.2.2:5181`, SSR + cookies) | sign-in, POS, KDS all work. The overlay shows boot OK, Chrome 134, 0 errors ([06](results/emulator/06-overlay-pos-remote.png)). |
| Scripted scroll | native `MotionEvent` swipes over the largest scroll container. 649–664 frames per run, avg 59.7–60 fps, worst frame 16.8–50 ms. |
| KDS soak | 11 min (1 min samples) on the LAN-stack KDS while `kds-traffic.mjs` added 23 orders and bumped old ones. On-device CSV ([soak-device-emulator.csv](results/emulator/soak-device-emulator.csv)): app PSS 133.5 → 129.8 MB (−2.7 %), JS heap flat at 104 MB, DOM nodes 357 → 617 (the board filling to about 8 open tickets, not a leak), 0 renderer crashes. adb CSV ([soak-adb-emulator.csv](results/emulator/soak-adb-emulator.csv)): renderer PSS 207.9 → 213.0 MB (+2.5 %), app + renderer 341 → 343 MB. **Caveat:** WebView reports `performance.memory` in coarse buckets (flat 104 MB here), so for the 12 h run, renderer PSS from `soak-adb.ps1` is the better leak signal. The JS heap only catches large growth. The emulator run was stopped early on purpose: it proves the sampler, while the 12 h soak is a device task. |
| Print, LAN 9100 | **MATCH**: the mock received 2,738 bytes, sha256 identical to `golden/ticket.bin`. Connect 5 ms, delivered in 7 ms (`10.0.2.2:9100`). |
| Print, Sunmi / iMin on a non-vendor device | Both fail cleanly with a clear message: "bindService returned false: no Sunmi print service (woyou.aidlservice.jiuiv5)" and "initPrinterService returned false: no iMin printer service". The SDK code paths are compiled in and fetched from Maven Central and JitPack. Bluetooth: the adapter is on with 0 paired devices, and the BLUETOOTH_CONNECT prompt works. |
| FCM push | Project `hyper-8bbbb`, Play-services image. Register → token (142 chars) in 1 s. `send-test-push.mjs` (FCM HTTP v1, hand-made JWT) **foreground**: received in the app and logged `push-received`. **App process killed** (home, then `am kill`, which is what Android does to a backgrounded app; `force-stop` would put the app in the stopped state, where no push arrives on any OEM): the notification showed in the tray on channel `nat00` (importance high) ([09](results/emulator/09-push-killed-tray.png)), and tapping it relaunched the app and logged `push-opened` with the FCM data. The latency field read −79 s because the emulator clock lags the host. Measure latency on devices with network time on. |
| Gate check page | all rows pass on Chrome 134 ([07](results/emulator/07-gate.png)) |
| Spike screen | [08](results/emulator/08-spike-screen.png), [08b](results/emulator/08b-spike-results.png) |

## 3. Static findings for D-N13 (from the build output, no device needed)

Checked by grepping the TAURI-02 SPA build (`apps/web/build-spa`, git `fb8f05ed`) and the same build with `vite build --target chrome90`:

- **JS syntax isn't the binding constraint.** The default build already contains nothing newer than logical assignment (`??=`, Chrome 85). There are no class static blocks, no `#x in o`, and no top-level await in chunks. The chrome90 build is byte-identical apart from one CSS file and the entry chunk.
- **Runtime APIs need about Chrome 98.** The build calls `structuredClone` (98), `Array.prototype.findLast` (97), `Object.hasOwn` (93) and `.at()` (92). `build.target` doesn't polyfill APIs, so a chrome90 build still breaks wherever those run.
- **CSS needs Chrome 111.** Tailwind v4 emits 462 `oklch()` and 356 `color-mix()` uses, and a JS target doesn't lower them. Below 111 the palette and opacity modifiers fail, so colours are wrong or missing even if the JS runs.
- **Conclusion:** "lower `build.target`" (the brief's §3.4 option) isn't enough on its own. Supporting Chromium < 111 needs (a) API polyfills (core-js or targeted ones) and (b) a CSS colour fallback pass (for example `@csstools/postcss-oklab-function` plus `color-mix` fallbacks), and each costs bundle size and testing. The device gate checks and boot checks decide whether that's worth it.

## 4. Go / no-go criteria

### D-N13: WebView floor (Android 8 / API 26, Chromium ≥ 111)

Record from every device: WebView package and version, whether it updates (GMS present), the gate page result, and the boot check result (default build and legacy build).

- **GO (keep the floor at 111, no lowering):** every current-model device in the matrix reports WebView ≥ 111, or can update to it (GMS devices via Play; Sunmi/iMin via a vendor firmware that exists today). Older units below 111 are a short, nameable list for the supported-devices page and the "web engine too old" screen.
- **LOWER (build a legacy target):** a **current, still-sold** Sunmi or iMin model ships a WebView < 111 with no firmware update, or most of the older terminals our launch customers actually own are below 111. Then plan polyfills + CSS fallbacks (§3 above), not just `build.target`, and set the floor at the lowest version where the legacy build's boot check passes.
- **NO-GO for those devices:** WebView < 90 or Android < 8 with no update path. Exclude them; don't build for them.

### D-N2: Capacitor 8 for Android (and iOS later)

- **GO** if all of these hold on the ₹10k tablet and one terminal:
  1. Cold start < 3 s (median of 5) with the bundled SPA. The hosted `server.url` number is for comparison only.
  2. POS scroll avg ≥ 50 fps and p5 ≥ 40 on the menu grid.
  3. 12 h KDS soak: JS heap and renderer PSS growth ≤ 30 %, no renderer crash.
  4. The golden ticket prints correctly over LAN and BT SPP from Kotlin, and on at least one built-in printer (Sunmi or iMin) in < 1 s. This proves the plugin model, not Capacitor itself.
  5. An FCM push reaches a Samsung with the app killed. Xiaomi may need the battery guide, which is expected (R-N7).
- **NO-GO / rethink** if fps or soak fails on the ₹10k tablet **and** the same page fails in Chrome on that tablet too. That's a WebView/web-app problem (R-N4: virtualise lists, image sizes), not a Capacitor one, so fix the web app before revisiting the shell. If only the shell fails (Chrome passes, the app doesn't), check the harness overhead first: close the NAT panel during runs. If it still fails, consider the narrow native KDS (R-N4 last resort).
- Printing or push failures alone don't sink Capacitor: they're Kotlin/vendor/OEM issues that any shell (Tauri mobile included) would hit.

## 5. What to do on each device class

Everyone, first: install `luna-spike-debug.apk` (copy it over and open it, or `adb install -r`). Open **Spike launcher**, check the WebView line at the top, then tap **WebView gate check** → **Save to results**.

When you're done on a device: Spike screen → **Send results** (WhatsApp/email to yourself). That shares `results.jsonl`, `device.json` and any soak CSVs. Also send one photo of each printed ticket.

### ₹10k tablet (counter/KDS baseline), about 13 h, mostly unattended

1. **Cold start, hosted:** Launcher → Hosted preview → tick *Open it directly on next start* → Open. When it has loaded: NAT pill → **Close app** → tap the Luna Spike icon. Repeat 5 times.
2. **Cold start, bundled:** Launcher (second icon) → Bundled SPA → keep the API field, *Default build* → Open → Close app → icon, 5 times. Then the same with *Legacy build*, 3 times.
3. **POS scroll:** the hosted preview must not get test data, so use a **LAN stack** (a PC running `start-api` + `start-web` against a test DB, seeded with `tools/seed-local.mjs`; the URL is `http://<pc-ip>:5181/login`). Sign in with the seeded account, open POS, then NAT → **Scripted scroll**, 3 times, waiting for "avg … fps" each time. Then **Record manual**, fling the grid hard for 10 s, and **Stop manual**.
4. **KDS soak (12 h):** on the LAN stack, open Kitchen display, then NAT → **Start (5 min)**. On the PC run `node tools/kds-traffic.mjs --api http://localhost:3010 --origin http://localhost:5181 --seed results/local-seed.json --every 45 --minutes 720`. Leave the tablet on the charger, screen on (the soak keeps it on). Optionally, with USB attached, also run `pwsh tools/soak-adb.ps1 -Hours 12` for the renderer PSS. After 12 h: NAT → **Stop**, then Send results.
5. **Print:** see Printers below.

### Budget phones, Xiaomi/Redmi and Samsung (captain + push), about 30 min plus an overnight check

1. Gate check, then cold starts (hosted, 5 times).
2. Captain flow at phone width: hosted preview sign-in page, or the LAN stack: POS → Scripted scroll, 3 times.
3. **Push:** Spike screen → **Register for push** → allow notifications → **Copy token** and send it to whoever runs `tools/send-test-push.mjs`. Do three sends:
   1. App open: the Spike screen logs *received in foreground* with the latency.
   2. App in the background (press home).
   3. **App killed:** swipe it away from recents and wait 1 min before sending. Note whether the notification arrives, roughly how long it took, and whether tapping it opens the app (it logs `push-opened`).
   - On Xiaomi, repeat the killed test after: Settings → Apps → Luna Spike → Battery saver → *No restrictions*, and *Autostart* on. On Samsung, repeat after: Settings → Battery → Background usage limits → *Never sleeping apps* → add Luna Spike. Note which settings were needed.
4. Optional: reboot, don't open the app, send again.

### Sunmi and iMin terminals, about 20 min each

1. Gate check. On **older units, the WebView version is the headline number**: write down the Android version, the WebView version and whether a firmware update exists in the vendor's settings.
2. Cold start, bundled, 5 times. The terminal may have no Play services, so check the GMS line on the Spike screen.
3. Spike screen → **Print Sunmi built-in** (or **Print iMin built-in**). Note the OK/FAILED line and the ms (the time to finished paper, reported by the printer service), and photograph the ticket. Check: header, items, a garbled or correct UTF-8 Devanagari line, a **correct raster Devanagari line**, a QR code that scans, the cut (desktop models), the drawer kick if a drawer is attached.
4. If a build reports "needs SDK" or a bind failure: older iMin units (Android 11) need iMin SDK 1.0, which isn't on a public repository (§6).
5. Push: only if GMS is present. Otherwise write "no GMS" (R-N8).

### Printers (any Android device)

- **LAN (80 mm, e.g. TVS RP3160 / Epson TM-T82):** Spike screen → LAN printer IP, port 9100 → **Print LAN**.
- **Bluetooth 58 mm:** pair it in Android Bluetooth settings first (PIN often 0000 or 1234), then **List paired** → pick it → **Print Bluetooth** (allow Nearby devices). The result shows which socket method worked (secure / insecure / channel 1).
- Photograph each ticket. The bytes are identical on every transport (sha256 `2489f527…`), so any difference on paper comes from the printer.

## 6. What still needs the user

| Need | Why |
|---|---|
| The devices in §1 (borrowed is fine), including one **older** Sunmi | everything in the device rows |
| A LAN PC on the same Wi-Fi running the local stack against a test DB, with the Windows firewall open for 5181, 3010 and 9100 | POS scroll and KDS soak without touching the hosted preview |
| `https://localhost` in the hosted preview API's `NATIVE_APP_ORIGINS` (optional) | sign-in in bundled mode against the preview |
| Firebase project `hyper-8bbbb` (provided). The service-account key stays outside the repo. | push tests |
| **Sunmi:** none for the spike. `com.sunmi:printerlibrary` 1.0.24 is on Maven Central (Apache-2.0). | — |
| **iMin:** SDK 2.0 is fetched from JitPack (`com.github.iminsoftware:IminPrinterLibrary:V2.0.0.18`, no declared licence: fetched at build time, never committed). For **Android 11 iMin units**, iMin's SDK 1.0 jar from their developer portal and a partner account (NAT-01). | built-in print on older iMin |
| A printer or two from the §10.1 list and a cash drawer on RJ11 | LAN, BT, drawer kick |
