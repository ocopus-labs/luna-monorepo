# Native apps: Android, iOS and desktop (research and planning brief)

Status: **plan, docs only.** This PR changes no app code.
Date: 2026-10-12.

Surfaces:

- `apps/web`: SvelteKit 2.70, Svelte 5 runes, Vite 8, adapter-node SSR.
- `apps/api`: NestJS 12, Prisma 7, Postgres, Redis/BullMQ, Socket.IO.
- Packages: `domain`, `contract`, `validation`, `client-core`, `ui`, `brand`.
- Proposed here: `apps/mobile` (Capacitor 8 shell for Android and iOS). `apps/desktop` (Tauri 2) is already proposed by the Tauri brief.

This brief **builds on** two others and keeps their IDs:

- [`tauri-offline-brief.md`](tauri-offline-brief.md) (branch `docs/tauri-offline-brief`, PR #150, not merged). It decided: one route tree → three targets (web SSR, PWA, Tauri SPA via `adapter-static`); TAURI-01 capability endpoint; TAURI-02 universal loads and the `KIT_TARGET=spa` build; TAURI-03 bearer auth + device registry; TAURI-04 Windows shell, signing and updater; TAURI-05 native ESC/POS printing; TAURI-06 Android "later"; the OFF-xx offline outbox; the LAN hub (LAN-01/02). References below use the form "Tauri §3.3".
- [`pwa-brief.md`](pwa-brief.md). Phase A (installable app) shipped as PR #151. Phase B (web push, PUSH-01..10) is designed but not built.

**Where this brief disagrees with the Tauri brief, it says so and why.** There are two places:

1. **TAURI-06 (Android on Tauri) is superseded.** Mobile goes on **Capacitor**, desktop stays on Tauri (§3).
2. **Tauri §2.2's non-goal "a separate React Native app"** still stands. Capacitor isn't a separate UI codebase: it wraps the same SPA build Tauri uses.

And one place where it amends the PWA brief:

3. **PWA D-B1** ("retire Firebase and `DeviceToken`, there is no native app") becomes "**one push module, three delivery channels**: Web Push (VAPID), FCM HTTP v1 (Android), APNs (iOS)". PUSH-01's migration should get a `channel` column **before** it's built, so it's built once (§6).

Read for this brief:

- `CLAUDE.md`; `docs/frontend/design/tauri-offline-brief.md` (full); `pwa-brief.md` (§1.3 push path, §3.B decisions, §6 web push, phase table); `qr-ordering-simple-brief.md` (§2, call-waiter out of scope); `pos-redesign-brief.md` (§4.4 the 375 px phone layout); `account-area.md` (in-app account deletion); `billing-razorpay-brief.md` (§0 plan billing on Razorpay).
- `apps/api`: `prisma/schema.prisma` (`DeviceToken`), `modules/notification/providers/firebase-push.provider.ts`, `lib/queues/notifications.processor.ts` (`DailySummaryJobData`: an email job with **no producer** today), `modules/receipt/whatsapp/whatsapp.provider.ts` (Twilio WhatsApp for receipts), `modules/manager-approval/*` (till PIN approvals).
- `apps/web/vite.config.ts` and `package.json` (Vite 8, no explicit `build.target`).

Sources are listed in §13 and cited inline as `[n]`. Research was done on 2026-10-12.

---

## 0. Summary

**Which apps.**

| # | App | For | Platforms | Priority |
|---|---|---|---|---|
| A | **Staff app** (one binary, "device modes": **Counter POS**, **Captain** (waiter order-taking), **Kitchen display**, **Owner home**) | Cashiers, waiters, cooks, managers, owners | **Android** phones, tablets and all-in-one terminals (Sunmi, iMin; PAX later) → then **iOS/iPadOS** | **1** (Android), **2** (iOS) |
| B | Owner experience (figures, approvals, alerts, daily summary) | Owners, managers | Inside app A as the "Owner home" mode on phones. **No separate owner listing at first.** | 2 (ships with the iOS app; Android gets it at the same time) |
| C | **Desktop counter** (Tauri, already planned) | Windows counter PCs; macOS later | Windows → macOS | Per the Tauri brief (phase 1 is the first native item overall) |
| D | **Customer app** | Diners | — | **Not planned** (§2.4) |

**Which stack.**

| Platform | Stack | Why, in one line |
|---|---|---|
| Windows (and later macOS) | **Tauri 2** (unchanged) | Small, Rust side owns printing, SQLCipher store and the LAN hub; decided in the Tauri brief |
| Android | **Capacitor 8** wrapping the `KIT_TARGET=spa` build | Official, maintained push and app plugins; years of store acceptance; Kotlin plugins for Sunmi/iMin printers are ordinary Android library modules; same Svelte UI |
| iOS / iPadOS | **Capacitor 8** (same project) | Tauri iOS is the least mature target; Capacitor iOS is mainstream |
| Web / PWA | SvelteKit SSR + service worker (unchanged) | PWA phase A shipped |

**React Native, Flutter and native Kotlin/Swift are rejected** because each means a second UI codebase with no reuse of `packages/ui` or the 70+ Svelte routes. Svelte-native renderers (NativeScript, Lynx) don't support Svelte 5 yet [8].

**Corrections and facts that change earlier assumptions.**

1. **Tauri mobile can't do remote push with first-party code.** The official notification plugin is local-only. Remote push (FCM/APNs) needs 0.x community plugins [5]. The Tauri brief refused a 0.x community plugin for printing (D18); the same rule rules them out for push. Capacitor has an official, Ionic-maintained push plugin [4]. This is the main reason TAURI-06 moves to Capacitor.
2. **The web build won't run on old POS WebViews.** Vite's default `build.target` is `baseline-widely-available`, which resolves to **Chrome 111 / Safari 16.4** for this Vite major [18]. `apps/web` doesn't override it. Some Sunmi handhelds are stuck on Android 7.1 with a system WebView that can't be updated without Google Play [17]. These white-screen. NAT-00 measures the real terminal fleet before we commit (§9).
3. **The PWA brief's "no native app, retire Firebase" (D-B1) no longer holds.** Native Android push is FCM; native iOS push is APNs. The good news: PUSH-01 isn't built, so adding a `channel` column now costs nothing (§6.3).
4. **Store billing rules do allow us to sell plans on the web and keep the apps free, but the apps must stay silent about prices.**
   - Google Play: an app may be "consumption-only, even if it is part of a paid service" [23b]. In-app links or buttons to an outside payment are not allowed [23a]. **"Business productivity software" is not exempt** from Play billing if we sell inside the app [23a].
   - Apple: 3.1.3(f) "Free stand-alone apps" companion to a paid web tool need no in-app purchase "provided there is no purchasing inside the app, or calls to action for purchase outside of the app"; 3.1.3(c) covers apps sold only to organisations; App Review has rejected org-only apps that still allowed individual sign-up [24].
   - So the store builds show **no Upgrade buttons, prices or "buy on the web" links**. Gated features say "Not included in this business's plan", with no call to action (§5.3). **Legal — confirm.**
5. **Sideloaded APKs are not a policy-free zone forever.** Google's developer verification applies to apps installed on certified Android devices from any source: four countries from 30 Sep 2026, **global (India included) in 2027** [22]. We'll have a verified organisation Play account anyway; register every package name we sideload.
6. **Chinese-OEM battery management is the real push risk in India**, not the framework. Xiaomi, Oppo, Vivo and Realme aggressively kill background apps [32]. Push is a nudge; a KDS or counter never depends on it (it runs in the foreground with the socket).
7. **The daily summary already half-exists.** `DailySummaryJobData` sends an email but nothing enqueues it. WhatsApp sending exists for receipts (Twilio). NAT-09 adds the scheduler, push and an optional WhatsApp template.
8. **Many terminals have no Google Play Services.** Without GMS there is no FCM. Terminals run the app in the foreground on the socket, so that's acceptable, but "push works" is only promised on GMS devices (§6.7).

**Timing (§13): post-launch.** Pre-launch, do only the long-lead and free items: the D-U-N-S number and organisation store accounts (weeks of verification), the bundle id decision (immutable), and the PUSH-01 `channel` amendment. The native build programme is **14 NAT items, ~13–19 agent-weeks serial**, on top of the shared TAURI-01..03 work it reuses.

---

## 1. Market and competitor context

### 1.1 What Indian restaurants actually run

| Hardware | Where | Implication |
|---|---|---|
| **Cheap Android tablets** (~₹10k class: Redmi Pad SE, Galaxy Tab A9, Lenovo Tab M-series; 3–4 GB RAM) | Counters of small outlets, KDS on the wall, waiter tablets | The baseline device. Must run the POS at 60 fps-ish and a KDS for 12 h without leaks |
| **Budget Android phones** (₹8–15k) | Waiters (captains), owners | Captain mode at 375–412 px; push must survive OEM battery killers |
| **Android all-in-one POS** with built-in 58/80 mm printers: **Sunmi** (V-series handhelds, T/D-series desktops), **iMin** (Swan, Falcon), **PAX** (A920 family; often supplied by acquirers) | QSRs, cafés, food trucks | Built-in printers via vendor SDKs; vendor app stores; often no GMS; sometimes old Android/WebView [17] |
| **Bluetooth thermal printers** (58 mm, mostly Bluetooth Classic SPP; some dual-mode BLE) | Everywhere with a tablet | Android: SPP works natively. iOS: no SPP without MFi; only BLE or LAN [12][33] |
| **LAN printers** (Epson TM-T82, TVS RP3160, Everycom, Rugtek; Tauri R7) | Kitchens, larger outlets | Raw TCP 9100 from native code on every platform |
| **iPads** | Premium cafés, bakeries | Counter POS and KDS on iPad; printing over LAN or MFi/BLE printers (Star, Epson) [33] |
| **Windows PCs** | Mid/large restaurants, bars | Tauri desktop (Tauri brief) |

### 1.2 Competitors

| Vendor | Native apps | What's notable |
|---|---|---|
| **Petpooja** | Windows/Electron POS + "POS Local"; **Captain app** (Android-first; an iOS listing exists, v13); **Merchant (owner) app** on Play [34] | Captain: station-wise KOT routing, KOT edits logged with captain name, offline "up to 5 days", discounts/loyalty/coupons at the table, UPI/card payments. Owner app reviews complain it can't show previous days' sales on the home screen [34] |
| **RestroIQ** | Web, Android, iOS, Windows, macOS installers [34] | Downloads page lists every platform; ₹499/mo entry |
| **DotPe** | Waiter app: accept/reject QR orders, bill approval, table switch (QR brief §2) | Accept/reject on the waiter's phone is the QR pattern we already chose |
| Toast, Square, Loyverse | Native iOS/Android POS, KDS and owner apps | Kiosk/lock-task KDS, store-and-forward offline (Tauri §2.5) |

**What this tells us.** Captain (waiter phone ordering) and an owner view are table stakes in India. Windows is the second most important native surface. iOS is a "premium café + owner's phone" market, not a fleet market.

---

## 2. Which apps, for whom

### 2.1 One staff app with device modes (A), not three apps

Petpooja ships separate POS, Captain and Merchant apps. We recommend **one binary** with a mode chosen when the device is paired:

| Mode | Default for | Layout | Kiosk | What it is in `apps/web` terms |
|---|---|---|---|---|
| **Counter POS** | Paired as "Counter" | Tablet/terminal, landscape | Optional (lock task) | The POS routes (`pos-redesign-brief.md`) |
| **Captain** | Paired as "Waiter phone", or a personal phone of a STAFF user | Phone portrait, one-handed | No | POS at 375 px (POS brief §4.4) with a **table-first** entry: floor → table → menu → Send KOT; open-order rounds; QR accept/reject for those allowed |
| **Kitchen display** | Paired as "Kitchen" | Tablet landscape, large type | Yes (lock task + wake lock) | The KDS route (`KitchenDisplay.svelte`) |
| **Owner home** | Personal phone of OWNER/FRANCHISE_OWNER/MANAGER | Phone | No | New: today's figures, approvals inbox, alerts, daily summary (§2.2) |

Why one app:

- **One store review, one listing, one push pipeline, one set of privacy forms.** Each store listing costs its own review cycles and its own Data safety / nutrition labels.
- **People wear several hats.** A small-outlet owner takes orders at lunch and checks figures at night. Switching modes is a menu item, not a second install.
- **The route tree is already one app.** Modes are an entry point and a layout default, not separate code. The capability set (TAURI-01) decides what each person sees, the same as on the web.

Why not one app forever: an owner-only listing could rank better in store search ("restaurant sales report app") and look simpler to an owner who never touches the POS. **Revisit after the Android pilot** (D-N3).

### 2.2 The owner experience (B)

The owner's phone is where daily value is felt. Scope for v1 of Owner home:

- **Today:** net sales, orders, average ticket, payment-method split, vs the same weekday last week. Server aggregates only, the same definitions as Analytics/Finance (analytics brief: no client `reduce` over money). Roles: OWNER, FRANCHISE_OWNER, MANAGER with the finance read permission. **STAFF never see this mode** (memory: staff see only accessible; no money totals for STAFF anywhere, server-enforced).
- **Approvals inbox:** QR orders waiting (where the role may accept), orders waiting for a manager (PWA E2), and **remote manager approval** for till requests (discount above cap, void, refund). Today a manager approves with a PIN at the till (`manager-approval` module, BE-POS-03). Remote approval is new API work: BE-NAT-01 (§7.1).
- **Alerts:** the push events of §6 as an in-app list (a small notification history; the PWA brief kept a "notification centre" out of scope, and this brief brings in only a 7-day list of the user's own pushes).
- **Daily summary:** after the business day closes (§6.5).
- **Multi-outlet:** the business switcher already exists in the shell; franchise owners get an "all outlets" total only where the franchise console already provides one.
- **Biometric unlock** for the Owner home (Face ID / fingerprint) on re-open after 5 min, because figures are on screen.

Out of v1: report builder, exports, settings editing beyond toggles (those stay on the web/tablet).

### 2.3 Desktop (C)

As in the Tauri brief: Windows first (TAURI-04/05). **macOS becomes cheap** once the Apple Developer account exists for iOS (notarisation is included in the same $99/yr [19b in Tauri brief]): NAT-11, optional, after iOS.

### 2.4 Customer app (D): no

1. **QR web ordering needs zero install.** A diner at a table won't install an app to order one meal; every extra step loses orders. The QR brief's flow already works on any phone browser.
2. **Aggregators own the diner's app.** Discovery, delivery and loyalty for diners live in Zomato, Swiggy and District. A per-platform "ocopus" diner app has no reason to exist.
3. **A white-label app per restaurant is a different business.** Apple 4.2.6 rejects template apps "unless they are submitted directly by the provider of the app's content", i.e. each restaurant's own developer account, or a single "picker" app aggregating all clients [24]. That means one listing, review and account per customer: a services line, not a product feature.
4. **Order status reaches diners already** via the tracking page and WhatsApp/SMS.
5. **Revisit trigger:** a franchise chain asking for a branded app as a paid service. That would be a separate PRD (white-label build pipeline, submitted under the client's account).

---

## 3. Mobile tech choice

### 3.1 Requirements the choice must meet

| # | Requirement | Weight |
|---|---|---|
| Q1 | Reuse `apps/web` routes, `packages/ui`, `client-core` (one UI codebase: Tauri G6) | Very high |
| Q2 | Remote push on Android (FCM) and iOS (APNs) with first-party or vendor-maintained code | High |
| Q3 | Printing: Sunmi/iMin built-in (vendor SDKs, Kotlin), Bluetooth SPP, BLE, USB OTG, LAN 9100; drawer kick | Very high |
| Q4 | Offline later: encrypted SQLite (no webview IndexedDB for money data, Tauri §3.4), outbox worker | High (phase N4) |
| Q5 | Kiosk / lock-task for KDS and counters; boot autostart; wake lock | Medium |
| Q6 | Store acceptance on Play and App Store; sideload APKs for vendor stores | High |
| Q7 | Updates: store updates; OTA of the web layer only if we want it and within policy | Medium |
| Q8 | Size and performance on a ₹10k tablet and old terminals | High |
| Q9 | Team skills: TypeScript/Svelte today; Rust for desktop (Tauri) | Medium |

### 3.2 Options compared (October 2026)

| Option | Code reuse | Push | Printing | Offline store | Kiosk | Store acceptance | OTA | Perf on low-end | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| **Tauri 2 mobile** (2.11 line [6]) | Full (same SPA) | Official plugin is **local only**; remote push via 0.x community plugins (`tauri-plugin-notifications` 0.4.x, `tauri-plugin-mobile-push` 0.1.x, Apr 2026) [5] | Kotlin/Swift mobile plugins possible; no maintained Sunmi plugin | **Best**: the Rust `ocopus-store` (SQLCipher) would compile for Android/iOS too | Hand-written Kotlin | Possible; 2026 write-ups still describe "rough edges around plugin support, signing and webview quirks" and lean to RN/Flutter for mobile-first apps [6] | None built-in | System WebView, same as Capacitor | **Not now.** Revisit when push is first-party and mobile has a year of stable releases |
| **Capacitor 8** (8.5.3, 7 Oct 2026 [2]) | Full (same SPA, `adapter-static`, `fallback: index.html` [3]) | **Official** `@capacitor/push-notifications` (FCM on Android, APNs on iOS) [4] | Kotlin/Swift plugins are plain Android library / Swift package modules; community Sunmi and raw-bytes printer plugins exist as references [11][12] | Native plugin we write (SQLCipher), same typed-command interface (§4.4) | Community lock-task plugin and well-documented device-owner path [19] | Mainstream (~1M weekly downloads [1]); edge-to-edge for Android 15/16 built in from 8.0 [1] | Web-layer OTA allowed by both stores within limits [10]; vendors Capgo/Capawesome (Appflow sunsets 31 Dec 2027 [9]) | System WebView | **Chosen** for Android and iOS |
| **React Native / Expo** (RN 0.85+ New Architecture standard [7]) | **None** of the Svelte UI; `client-core` core logic yes | Mature (expo-notifications) | Good (incl. `expo-thermal-printer`) [12] | Mature (expo-sqlite, op-sqlite) | Possible | Mainstream | EAS Update | Better than WebView on lists/animation [7] | Rejected: a second UI codebase for ~150 screens |
| **Flutter** (3.47 [7]) | None (Dart) | Mature | **Best printer ecosystem**: `unified_esc_pos_printer` (USB, BT Classic, BLE, LAN), PAX/Sunmi Flutter wrappers [12][13] | Mature | Possible | Mainstream | Shorebird | Best frame pacing [7] | Rejected: full rewrite. Reconsider only for a narrow KDS-only terminal app if WebView perf fails (§11 R-N4) |
| **Native Kotlin + Swift** | None | Best | Best (vendor SDKs are Android-native) | Best | Best | Best | No | Best | Rejected: two more codebases |
| **Svelte native renderers** (Svelte Native/NativeScript, Lynx) | Partial | — | — | — | — | — | — | — | Not viable: Svelte 5 custom renderer API isn't merged; Lynx+Svelte is a POC [8] |

### 3.3 Why Capacitor on mobile and Tauri on desktop (not one shell everywhere)

**Arguments for "Tauri everywhere"** (taken seriously):

- One shell, one capability/permission model, one updater story.
- The SQLCipher store and its typed commands are Rust (Tauri §3.4). On Tauri Android/iOS the same crate would compile, so offline storage would be written once.

**Why we still split:**

1. **Push (Q2).** The thing a mobile staff app most needs, and Tauri has no first-party remote push [5]. Capacitor's is official [4].
2. **Printing (Q3) needs Kotlin either way.** Sunmi's InnerPrinter, iMin's printer and PAX's NeptuneLite are Android SDKs [11][13]. In Tauri or Capacitor we write the same Kotlin; Capacitor's plugin model is the one those SDK communities already target.
3. **Maturity and store history (Q6).** Capacitor has years of Play and App Store submissions; 2026 sources still call Tauri mobile younger and rougher [6].
4. **The storage duplication is small and bounded.** §4.4 designs the native store as a **named-statement allow-list**: SQL text lives once in `client-core/local/schema.ts`, generated into both the Rust and the Kotlin/Swift plugin at build time. Each native side is ~5 methods (`open`, `run`, `batch`, `migrate`, `wipe`) over SQLCipher. The outbox replayer stays in TypeScript (`client-core/sync`) on every target.
5. **Desktop stays Tauri** because there is no Capacitor for Windows, and Tauri's Rust side is where the LAN hub (`axum`, `mdns-sd`) and Windows RAW-spooler printing live.

**Revisit trigger (D-N2):** Tauri ships first-party remote push for Android and iOS, and the mobile target has had 12 months of stable releases. Then consolidating onto Tauri could remove the Capacitor shell; the UI and `client-core` wouldn't change.

### 3.4 Performance and size on low-end Android

- **Size.** A Capacitor shell is a few MB plus the SPA bundle (the PWA brief's precache report warns at 4 MB and never fails, PWA-11). Expect a 10–20 MB APK/AAB download. Fine for the target devices.
- **Rendering.** It is the same Chromium WebView a PWA uses, so the POS feels the same as the installed PWA on that device; there's no bridge overhead for UI. NAT-00 measures cold start, menu-grid scroll and KDS memory over 12 h on the device matrix (§10.1).
- **The WebView floor.** Vite's default target is Chrome 111 / Safari 16.4 [18]. Policy:
  - **Android:** minSdk 26 (Android 8), and at runtime the app checks the WebView major version; below 111 it shows "This device's web engine is too old" with update steps, instead of a white screen. GMS devices update WebView through Play; non-GMS terminals need a vendor firmware update [17].
  - **iOS:** iOS 16.4+.
  - **Option:** lower `build.target` (for example `chrome90`) for the SPA build only, if NAT-00 finds a large installed base of old terminals. The cost is larger bundles and transpiled syntax; decide on data (D-N13).

### 3.5 OTA (web-layer live updates)

- **Policy.** Apple's licence allows downloaded interpreted code that doesn't change the app's primary purpose, create a storefront, or bypass security; Guideline 2.5.2 forbids code that "introduces or changes features or functionality" [10][24]. Google allows JavaScript in a WebView updated outside Play [10]. Both: native changes (plugins, manifest, Info.plist) still need a store release.
- **Vendors.** Ionic Appflow stopped taking new customers in Feb 2025 and sunsets on 31 Dec 2027 [9]. Capawesome Cloud (Ionic's recommended migration partner, from $9/mo) and Capgo (open source, hosted from ~$12/mo) are the options [9]; both claims come from the vendors themselves.
- **Recommendation: no OTA in v1** (parity with Tauri D20: the bundled SPA updates with the app). Store staged rollouts give a controlled channel; the API's `minVersion` + `426 CLIENT_TOO_OLD` (Tauri §3.12) applies to mobile too. Revisit OTA at NAT-15 if store review latency hurts a real hotfix. If adopted: self-hosted signed bundles, never a feature change (2.5.2), drained outbox before reload.

---

## 4. Architecture

### 4.1 Build targets (extends Tauri §3.1)

```
                         packages/ui  packages/client-core (local/, sync/, print/, push/)
                               \           |
apps/web (routes, components) ─┼───────────┼──────────────────────────────────────┐
   ├─ web-ssr  : adapter-node (today)                                              │
   ├─ web-pwa  : + service worker (PWA phase A, shipped)                           │
   └─ spa      : adapter-static, ssr=false, fallback index.html (TAURI-02)         │
                   │                                  │
     apps/desktop (Tauri 2)                 apps/mobile (Capacitor 8)
       Windows → macOS                        android/ (Gradle, Kotlin plugins)
       Rust: ocopus-print/store/hub           ios/ (Xcode, SPM, Swift plugins)
                                              plugins: @ocopus/capacitor-print,
                                                       -store, -device, -kiosk
```

- **One SPA artefact feeds both shells.** `KIT_TARGET=spa` (TAURI-02) is built once in CI; `apps/desktop` points `frontendDist` at it, `apps/mobile` points `webDir` at it. Capacitor guides use exactly this shape (`adapter-static` with `fallback: "index.html"`, root `ssr = false`) [3].
- **A runtime platform module** in `client-core` (`platform.ts`): `web | pwa | tauri | capacitor-android | capacitor-ios`, plus `hasNativePrint`, `hasNativePush`, `hasSecureStore`. Components ask capabilities, never sniff the UA.
- **Native-only routes** stay under `/device/**` (Tauri §4.1): pairing, printers, kiosk, push status, diagnostics. Shared between Tauri and Capacitor; each calls its own plugin through one TS interface.
- **`(public)` and `(store)` routes are excluded** from the SPA (Tauri §3.1). The mobile app has no storefront.
- **No remote-URL shells in the stores.** A Capacitor `server.url` pointing at the hosted app is fine for the NAT-00 spike only. Shipping it would invite a 4.2 "repackaged website" rejection [24] and can't work offline.

### 4.2 Origins, CORS and cookies

- Capacitor serves the SPA from `https://localhost` on Android and `capacitor://localhost` on iOS [1b]. Both are cross-site to the API, so **cookies don't work**, the same finding as Tauri §0 item 3.
- TAURI-03 (bearer + registered device) applies unchanged. Add the two Capacitor origins to `FRONTEND_URL`-derived CORS, the Socket.IO CORS list and Better Auth `trustedOrigins` **only for bearer requests carrying a device header** (Tauri B6). They must **not** become cookie-trusted origins.

### 4.3 Auth, devices and sign-in on phones

Everything in Tauri §3.3 holds, with these mobile specifics:

| Topic | Mobile design |
|---|---|
| Token storage | Android Keystore / iOS Keychain via our `@ocopus/capacitor-device` plugin (`session_token_get`, `device_key_sign`), never `localStorage` or `@capacitor/preferences` (not encrypted). |
| Device identity | Ed25519 keypair generated on first run; private key in Keystore/Keychain (StrongBox / Secure Enclave where available; Secure Enclave is P-256 only, so on iOS use P-256 ECDSA and record the algorithm on the device row). |
| Pairing | Shared devices (counter, kitchen, terminal) pair with the Tauri §5.2 QR/code flow. **Personal phones** (captain on own phone, owner) **don't pair**: they sign in, and a device row is created with `kind: personal`. Personal devices get no offline grant and no device PIN. |
| Sign-in methods | Email + password + TOTP / email OTP (as on desktop). Google sign-in later via App Links / Universal Links callback (Tauri TAURI-07). If Google is offered on iOS, Apple 4.8 needs an equivalent private-email option **unless** the app "requires an existing … business account" [24]. A staff app qualifies; note it in review notes. |
| Deep links | Android App Links + iOS Universal Links on the app domain for `/invite/…`, `/pair/…` and push deep links. `assetlinks.json` and `apple-app-site-association` served by `apps/web`. |
| Biometrics | Owner home re-lock (§2.2) and the device PIN on shared devices may be replaced by biometrics on personal devices. |
| Account deletion | Apple 5.1.1(v) requires in-app deletion where accounts can be created [24]. The web account area already has it (`account-area.md`, blocked while the user owns businesses). It must be reachable in the app (Account › Delete account). |

### 4.4 Local store on mobile (phase N4)

- **Interface:** the same `LocalStore` from OFF-01 (`client-core/local/store.ts`).
- **Adapter:** `client-core/local/adapters/capacitor-sqlite.ts` calls `@ocopus/capacitor-store`.
- **Named-statement allow-list** (amends the Tauri store design so both shells share SQL):
  - Every SQL statement is declared once in `client-core/local/statements.ts` with an id (`outbox.enqueue`, `orders_local.list`, …).
  - A build step generates `statements.json`, compiled into the Rust plugin (`include_str!`) and the Kotlin/Swift plugins (assets).
  - JS calls `run(id, params)` / `batch([…])`. **There is no generic `execute`**, so XSS can't run arbitrary SQL (the Tauri §3.4 reason).
- **Encryption:** SQLCipher (`net.zetetic:sqlcipher-android`, SQLCipher for iOS via SPM), 256-bit key wrapped by Keystore/Keychain (Tauri §3.11).
- **Not IndexedDB** for money data, for the same eviction reason as Tauri §3.4.

### 4.5 Printing on mobile

**One interface, every shell.** `client-core/print` builds ESC/POS bytes with the shared encoder (TAURI-05 moves it out of the API's `PrintService`). Natives only move bytes:

```ts
interface NativePrinter {
  list(): Promise<PrinterInfo[]>;                       // discovered + configured
  print(printerId: string, bytes: Uint8Array): Promise<PrintResult>;
  openDrawer(printerId: string): Promise<void>;         // ESC p 0 25 250 (Tauri §3.10)
  status(printerId: string): Promise<PrinterStatus>;    // paper out, cover open where the SDK reports it
}
```

| Transport | Android | iOS | Notes |
|---|---|---|---|
| **LAN raw TCP 9100** | yes | yes (needs `NSLocalNetworkUsageDescription`) | **Recommended** for kitchens and iPad cafés |
| **Bluetooth Classic SPP** | yes (`BluetoothSocket`, secure → insecure → RFCOMM ch 1 fallback, chunked writes [12]) | **no** (MFi only) [12] | Most cheap 58 mm printers |
| **BLE** (dual-mode printers) | yes | yes | Write-without-response chunks at the negotiated MTU |
| **USB OTG** | yes (`UsbManager`) | no | Counters with a tablet + USB printer |
| **Sunmi built-in** | yes: the print service's raw ESC/POS path (`sendRAWData`) [11] | — | Sunmi also exposes a "virtual Bluetooth" printer and an H5 JS bridge [11] |
| **iMin built-in** | yes: iMin printer SDK (raw ESC/POS or bitmap; verify per model in NAT-00) | — | |
| **PAX built-in** | later: NeptuneLite SDK, released to approved developers per acquirer [13] | — | NAT-16 |
| **MFi printers (Star, Epson)** | — | via vendor SDK only if a customer needs it; default to LAN | Star says its Bluetooth receipt printers are MFi [33] |

- **Own plugin, not a community one** (Tauri D18 principle). `@ocopus/capacitor-print` with the community raw-bytes plugin (`@devlas/capacitor-thermal-printer`) and the Sunmi plugin as references [11][12]. The Sunmi Capacitor plugin's last release is a year or more old [11].
- **Bitmap fallback.** Built-in printers that mangle raw code pages (Indic scripts) get a rasterised bitmap from the same layout (`client-core/print/raster.ts`, canvas → ESC/POS `GS v 0`).
- **Printer settings UI** is the TAURI-05 screen (`/device/printers`), with mobile transports added. KOT station routing per device is unchanged.

### 4.6 Kiosk, wake and autostart

| Need | Android | iOS |
|---|---|---|
| Keep screen on | `FLAG_KEEP_SCREEN_ON` (plugin) | `isIdleTimerDisabled` |
| Lock to the app | **Lock task mode** when the app is device owner (factory-reset device, `adb shell dpm set-device-owner` or an MDM / provisioning QR) [19]; otherwise **screen pinning** (user can exit) | **Guided Access** (manual) or Single App Mode on supervised iPads via MDM (not re-verified; §13 gaps) |
| Start on boot | `BOOT_COMPLETED` receiver, or register as the HOME app on a dedicated terminal [19] | n/a |
| Exit | PIN-gated (MANAGER+), audited | Guided Access passcode |

- Default: **screen pinning + wake lock + boot start**, with a "Set up a dedicated device" guide for lock task. Device-owner provisioning is documented, not automated, until a customer asks for MDM (D-N11).
- **No full-screen intents** for order alerts: Android 14 restricts `USE_FULL_SCREEN_INTENT` to calling and alarm apps on Play [31]. KDS alerts are in-app sound + flash while foreground.

---

## 5. Distribution and compliance

### 5.1 Google Play

| Item | Requirement | Our plan |
|---|---|---|
| Account | $25 one-off [22]. **Organisation account** with a D-U-N-S number. New *personal* accounts must run a 12-tester, 14-day closed test before production; organisation accounts are exempt [26] | Organisation account. Org verification takes 2–4 weeks [26]: start pre-launch |
| Target SDK | New apps and updates must target **Android 16 (API 36)** from 31 Aug 2026; existing apps API 35 [21] | `targetSdk 36`, `compileSdk 36`; Capacitor 8 supports edge-to-edge (Android 16 removed the opt-out) [1] |
| Format and signing | AAB + **Play App Signing** (Tauri [19]) | Upload key in a secrets manager + offline escrow; the app-signing key stays with Google |
| Data safety form | Declares data collected/shared, encryption in transit, deletion [29] | §5.4 |
| Payments policy | Play billing required for in-app sales of digital goods, incl. "business productivity software"; no leading users to other payment methods in-app [23a]. **Consumption-only apps are allowed** "even if [they are] part of a paid service" [23b] | Consumption-only. No in-app plan purchase, no links to billing. India's user-choice billing (4 % fee reduction [23c]) isn't worth integrating Play Billing for |
| Permissions | Bluetooth (`BLUETOOTH_CONNECT/SCAN` on 12+), `POST_NOTIFICATIONS` on 13+ [31], camera (QR pairing), local network | Requested at the moment of use, with a rationale screen |
| Tracks | internal → closed → production, staged rollout % | Pilot on closed track |
| Review notes / demo | A demo business and accounts for each mode | Seeded "Demo Café" on production with no real data |

### 5.2 Apple App Store

| Item | Requirement | Our plan |
|---|---|---|
| Account | Apple Developer Program **$99/yr** (≈ ₹8–9.5k, billed in local currency) [27]; organisation enrollment needs a D-U-N-S number, legal authority, domain email, website [27] | Organisation account; same D-U-N-S as Play |
| Toolchain | From 28 Apr 2026: Xcode 26 + iOS 26 SDK; Xcode 26 needs macOS Tahoe [25] | A Mac (mini) or a macOS CI runner (§8) |
| Minimum functionality (4.2) | "elevate it beyond a repackaged website" [24] | Native value at first submission: push, LAN/BLE printing, Keychain, biometric Owner home, QR pairing with the camera, haptics. The review notes list them |
| Demo account (2.1) | Demo account info and live backend required [24] | Demo business per mode |
| Billing (3.1) | 3.1.1: unlocking features needs IAP. 3.1.3(c): apps sold only to organisations may let users access purchased subscriptions; consumer sales must use IAP. 3.1.3(f): a free companion to a paid web tool needs no IAP "provided there is no purchasing inside the app, or calls to action for purchase outside of the app". Outside the US storefront, no buttons/links steering to other purchase methods [24] | §5.3. **Legal — confirm** |
| Sign-up | App Review has rejected org-only apps where individuals could still sign up [24] | **iOS v1: sign-in and invitations only.** "Create a business" lives on the web |
| Account deletion (5.1.1(v)) | In-app deletion where accounts are created [24] | Existing web flow, reachable in-app |
| Privacy | Nutrition labels; privacy manifest with required-reason APIs and third-party SDK signatures [29] | §5.4 |
| Login (4.8) | Equivalent private login needed with third-party sign-in, **except** business apps needing an existing business account [24] | Exempt; say so in notes if Google sign-in ships |

### 5.3 What "no upgrade buttons" means in the UI

A store build sets `PUBLIC_DISTRIBUTION=play|appstore|sideload` at SPA build time.

| Surface | Web / PWA / Tauri | Play build | App Store build | Sideload build (Sunmi/iMin/APK) |
|---|---|---|---|---|
| Settings › Billing | Full (Razorpay checkout) | Read-only: plan name, renewal date. Text "Plans are managed by the account owner." No link | Read-only: plan name only | **Default: same as Play** (one behaviour; D-N8) |
| A feature not on the plan | "Upgrade to Pro" CTA | "Not included in this business's plan." No CTA, no price | Same | Same as Play |
| Trial / plan banners | Shown | Hidden | Hidden | Hidden |
| Onboarding "choose a plan" | Shown | Android: the Free plan only, no price list (D-N9) | Not reachable (no sign-up) | As Play |
| Emails, WhatsApp, the website | Free to mention prices and links (both stores allow communication **outside** the app [23b][24]) | | | |

The capability endpoint (TAURI-01) already returns `denied: { id: "plan" }` reasons; the store build renders them with the neutral copy above.

### 5.4 Privacy and DPDP (Legal)

- **DPDP Rules 2025** were notified on 13 Nov 2025; consent managers from 13 Nov 2026; notice, consent, security safeguards, breach intimation and data-principal rights from **13 May 2027** [28]. The apps must be compliant by the time most of them ship.
- **What the staff app processes:**
  - Staff accounts: name, email, phone, role, device ids, push tokens, IP. Purpose: providing the service.
  - **Customer PII entered or shown at the till** (the encrypted `Customer` domain): phone search, names on orders. The app is a processor for the restaurant (the fiduciary for its diners). No customer PII is stored on the device (Tauri §3.4 "No PII"; push payloads carry none, §6.4).
  - Crash and diagnostics: if a crash reporter is added (D-N18), scrub PII and request bodies.
- **Store forms:** Play Data safety and Apple nutrition labels must match the privacy policy. Both say: data encrypted in transit, deletion available, no tracking, no ads, no data sold. **Legal — confirm** the policy text and the processor/fiduciary split for diner data.
- **Privacy policy URL:** the marketing site's `/privacy`, with an "Apps" section (device ids, push tokens, Bluetooth/local-network use, camera for pairing).
- **No ATT prompt**: no tracking, no ad SDKs.

### 5.5 Terminals and sideloading

| Channel | How | Notes |
|---|---|---|
| **Sunmi App Store** | Partner Platform account → developer status → upload release-signed APK (V2/V3 signatures), icons, ≥ 3 screenshots, privacy policy URL; target models; ~2 business days review; OpenAPI for CI and staged ("gray") releases [15] | Sunmi re-signs; payment terminals install only verified apps [15] |
| **iMin App Store** | Partner market without review; iMin review publishes to other partners' markets too [14] | |
| **PAXSTORE** | Submitted and authorised by PAX; marketplace owners (acquirers) choose apps and negotiate fees; AppScan + signing; US expedited reviews are paid [16] | Later (NAT-16), usually through an acquirer partnership |
| **Direct APK** | Download page in Settings › Devices, signed with our key; in-app "update available" check against the API version feed | Developer verification goes global in 2027 [22]: register the package name on our verified account. Keep the same `applicationId` as Play so a device can move between channels only by reinstall (signatures differ) |
| **MDM** | Managed Google Play private app or an MDM APK push | When a chain asks |

### 5.6 Code signing summary

| Platform | Key | Custody |
|---|---|---|
| Android (Play) | Upload key (we hold), app-signing key (Google) | Secrets manager + offline escrow |
| Android (sideload) | Our release key (separate from upload key) | Same; **losing it strands sideloaded installs** (no upgrade path) |
| iOS | Distribution certificate + provisioning profiles (Apple account); APNs auth key (.p8) | App Store Connect API key in CI; .p8 in secrets |
| Windows / macOS | Tauri §4.5 (OV on cloud HSM) / Developer ID via the same Apple account | Tauri brief |
| FCM | Google service account JSON for FCM HTTP v1 [30] | Secrets; least-privilege role |

---

## 6. Push notifications (all channels)

### 6.1 Channels

| Client | Channel | Provider call | Token |
|---|---|---|---|
| Browser / PWA (incl. iOS Home Screen app) | **webpush** | `web-push` with VAPID (PWA §6.1) | endpoint + `p256dh` + `auth` |
| Android app (GMS devices) | **fcm** | **FCM HTTP v1** (`projects/<id>/messages:send`, OAuth2 service account) [30] | FCM registration token |
| iOS / iPadOS app | **apns** | **APNs direct**, token-based auth (.p8, HTTP/2) [30] | APNs device token |
| Windows / macOS Tauri app | **none** | The till runs continuously: the socket event triggers a **local** OS notification via `tauri-plugin-notification` (Tauri §4.3) | — |
| Android terminal without GMS | **none** | Foreground socket + local notification | — |

Why APNs direct rather than FCM for iOS: it keeps the Firebase iOS SDK out of the iOS app (fewer SDKs to declare in the privacy manifest [29]) and Capacitor's official plugin returns the APNs token on iOS natively [4]. FCM-for-iOS stays an option if APNs operations get painful.

### 6.2 Amending the PWA brief (build once)

| PWA item | Change |
|---|---|
| **D-B1** | "Standard Web Push; retire Firebase and `DeviceToken`" → "**One `push` module, channels `webpush | fcm | apns`**. Retire `FirebasePushProvider` (firebase-admin web path, unconfigured) and `DeviceToken`; FCM returns as a channel of the new table, via FCM HTTP v1." |
| **PUSH-01** migration | `push_subscriptions` gains `channel text NOT NULL` (`webpush`/`fcm`/`apns`), `token_ciphertext` (FCM/APNs token, `encryptField` like the endpoint, D-B12), `app_version`, `device_id` (FK to `devices`, nullable for browsers). `endpoint_hash` becomes `address_hash` (SHA-256 of endpoint or token), unique. `p256dh`/`auth` nullable (webpush only). |
| **PUSH-02** | `PUT /push/subscriptions` accepts a discriminated body by `channel`. The SSRF allow-list applies to `webpush` only; `fcm`/`apns` tokens are opaque and sent to fixed Google/Apple hosts. |
| **PUSH-04** | `webpush-send` becomes `push-send` with one sender per channel (`WebPushSender`, `FcmSender`, `ApnsSender`) behind one interface; status mapping per channel (FCM `UNREGISTERED`/`INVALID_ARGUMENT`, APNs 410 `Unregistered` / 400 `BadDeviceToken` → prune, like 404/410 on Web Push). |
| **PUSH-05** | `push-recipients.ts` and `push-payload.ts` unchanged; payload rendering per channel (§6.4). |
| **PUSH-10** | Still deletes `FirebasePushProvider`, `DeviceToken`, the old `push` queue and `sendPush`. `firebase-admin` may stay **only** for `messaging()` if we don't call FCM HTTP v1 with `google-auth-library` directly (NAT-02 decides). |

If PUSH-01 ships before this brief is accepted, NAT-02 adds the columns with its own migration instead. That's cheap, but doing it once is cheaper.

### 6.3 Events

The PWA catalogue (E1–E5) stays; native adds four. Recipients are always server-computed by the pure resolver (PWA §6.3: role, feature, shift rule, quiet hours, self-suppression, caps).

| ID | Event | Recipients | Default | Channel notes | Status |
|---|---|---|---|---|---|
| E1 | New QR order waiting | Those allowed to accept; STAFF only on shift | On | Android channel "Orders" (high importance, sound) | PWA brief |
| E2 | Order waiting for a manager / 3-min escalation | MANAGER+ | On | Same | PWA brief |
| E3 | Order ready (to its waiter/acceptor) | The waiter | On | Captain phones: the main reason waiters want the app | PWA brief |
| E4 | Stock count variance | Owners | On | — | PWA brief |
| E5 | Low stock | MANAGER+ with `inventory:read` | Off | Channel "Stock" (default importance) | PWA brief |
| **E6** | **Waiter call** (guest taps "Call waiter" on the QR page) | STAFF on shift assigned to that table/section, else all floor STAFF on shift | On | High importance; TTL 120 s | **Needs the feature first**: the QR brief keeps call-waiter out of scope (§3 there). BE-NAT-03, after a PRD |
| **E7** | **Daily summary ready** | OWNER, FRANCHISE_OWNER; MANAGER if they have finance read; **never STAFF or ACCOUNTANT by default** | On (owner) | Channel "Summaries" (low importance, no sound); TTL 12 h | NAT-09 |
| **E8** | **Approval requested** (till asks for a discount/void/refund approval) | MANAGER+ who opted in for remote approvals, on shift or owner | On for owners | High; actionable deep link to the approval screen (biometric before approving) | BE-NAT-01 |
| **E9** | **Device needs attention** (outbox `needs_review`/`failed`, printer offline for > 5 min, app below `minVersion`) | MANAGER+ of that business | On | Normal | NAT-12 (offline) / NAT-05 (printer) |

### 6.4 Payload and the money rule

- **No money on any lock screen, for any role.** Lock screens are public, and STAFF must never see totals. D-B7 (no names, phones, items, amounts) applies to every channel.
- **E7 lock-screen text:** "Yesterday's summary is ready · {Business}". Figures only inside the app after biometric unlock (Owner home §2.2). An owner may opt in to "Show net sales in the notification" on **their own** device (default off, D-N6). STAFF devices can't opt in: the resolver never sends E7 to STAFF.
- **Shape per channel:**
  - webpush: the Declarative Web Push JSON (PWA §6.6).
  - fcm: `message.notification` {title, body} + `android.notification.channel_id`, `tag`, `priority: HIGH` for E1/E2/E3/E6/E8; `data` {event, businessId, orderId, url}. **Notification messages, not data-only**, so Android shows them even if the app is killed [5].
  - apns: `aps.alert`, `thread-id` = tag, `interruption-level: time-sensitive` for E1/E2/E3/E6/E8 (needs the Time Sensitive capability), `apns-collapse-id` = topic, custom `url`.
- **Tap → deep link** to the same in-app URL the web uses. The app routes it after confirming the session and business membership.

### 6.5 Daily summary (E7) and WhatsApp

- **When:** a BullMQ repeatable job per business at **business-day close + 30 min** in the business timezone (opening hours from `business-hours.util.ts`; default 04:00 local if no hours are set, matching the kiosk reload).
- **What:** the Analytics "Today" definitions for the closed day: net sales, orders, average ticket, top 3 items, payment-method split, voids/discounts count, vs the same weekday last week. Server-computed once and stored as a `daily_summaries` row (`restaurantId`, `businessDate`, json, `version`), so push, in-app, email and WhatsApp show identical numbers.
- **Channels:** push E7 (no figures), in-app screen (figures), **email** via the existing `DailySummaryJobData` processor (it finally gets a producer), and **WhatsApp** (opt-in per owner) via a pre-approved Meta utility template through the existing Twilio provider. WhatsApp carries figures to the owner's own number only. **Legal — confirm** (owner opt-in is consent for their own data; no diner data in it). WhatsApp is billed per message (cost item §8).

### 6.6 Client registration (native)

- On sign-in (or mode change): request notification permission **at a useful moment** (Captain: when they first send a KOT; Owner: on the Owner home), never on first launch.
- `PushNotifications.register()` → token → `PUT /push/subscriptions` {channel, token, deviceId, appVersion} → `PUT /business/:id/push/subscriptions/:sid` with role defaults (PWA §6.7).
- On every start: compare the token; re-PUT if changed or daily.
- Sign-out / identity switch / device unregister: `DELETE /push/subscriptions/:id` first (PWA §6.9), then clear the token locally.
- Android notification channels created at first run: Orders (high), Approvals (high), Summaries (low), Stock (default), Device (default).
- Settings › Notifications in the app is the PUSH-08 screen (per-business toggles, quiet hours), rendered from the same API.

### 6.7 Delivery reliability

- **Push is a nudge, not the system of record** (PWA §6.10). Orders still surface by socket and poll.
- **Foreground terminals (KDS, counter) don't depend on push.** They keep the socket open, play in-app sounds and use the wake lock.
- **OEM battery killers** (Xiaomi, Oppo/Realme, Vivo, Samsung) [32]: a "Make alerts reliable on this phone" screen per OEM (battery optimisation off, autostart allowed), linked from the push settings row on Android.
- **No GMS:** the push row says "Alerts need Google Play services. This device shows alerts only while the app is open."
- **Observability:** per-channel counters (`push_sent{channel}`, `push_pruned{channel}`, `push_failed{channel,status}`), extending PWA §6.10.

---

## 7. Shared prerequisites and server work

### 7.1 Which Tauri/OFF/PUSH items mobile needs (build once)

| Item (owner brief) | Needed by mobile? | Mobile-specific delta (in the same item, so it's built once) |
|---|---|---|
| **TAURI-01** capability endpoint, `@ocopus/domain/browser`, manifest never in bundles | **Yes, unchanged** | none |
| **TAURI-02** universal loads + `KIT_TARGET=spa` | **Yes** | SPA build also emits `PUBLIC_DISTRIBUTION`; `paths.relative` if Capacitor needs it; CI artefact consumed by both shells |
| **TAURI-03** bearer + device registry + pairing + socket token + Settings › Devices | **Yes** | `devices.platform` enum gains `android`, `ios`; `kind: shared|personal`; Capacitor origins (§4.2); P-256 key algorithm allowed (Secure Enclave) |
| TAURI-04 Windows shell, updater, OV signing | No (desktop only) | Reuse: sign-in screens, device PIN, `/device/**` routes, `x-ocopus-client` header + `minVersion`/426 (Tauri §3.12) gets `android/x.y.z`, `ios/x.y.z` |
| **TAURI-05** printing | **Partly** | Reuse: the TS encoder in `client-core/print`, the printer settings UI, station routing. New: Capacitor transports (NAT-05) |
| TAURI-06 Android on Tauri | **Superseded** by NAT-03..07 | — |
| TAURI-07 Google OAuth deep link | Shared design | App Links / Universal Links callback |
| **OFF-01** `LocalStore` interface + IDB/memory adapters | **Yes** (phase N4) | Named-statement allow-list (§4.4) amends `ocopus-store` so both shells share SQL |
| **OFF-02** snapshot + changes + offline grant | Yes (N4) | none |
| **OFF-03/04** outbox, replayer, offline POS flows | Yes (N4) | none in logic; mobile E2E added |
| OFF-05/06 offline payments, device invoice series | **No at first** | Tauri D7 keeps them Tauri-only. A native Android terminal has SQLCipher storage (no eviction) and could qualify later (D-N14, **CA** if ever extended) |
| LAN-01/02 hub | Android KDS/captain as **hub clients** (NAT-13) | Native WebSocket with the pinned key in a plugin (Tauri §3.9 security); Android network-security config for the LAN host |
| **PUSH-01..08, 10** | **Yes** | §6.2 amendments |

### 7.2 New API work

| ID | Endpoint / change | Purpose | Guards |
|---|---|---|---|
| BE-NAT-01 | `GET /business/:id/manager-approvals/pending`, `POST …/:requestId/approve|reject` (with fresh re-auth: biometric-unlocked device signature + session younger than 5 min, or password) | Remote approval of till requests (E8) | MANAGER+; audited; same approval token semantics as today's PIN path |
| BE-NAT-02 | `daily_summaries` table + `DailySummaryService` + repeatable job per business; `GET /business/:id/daily-summaries?date=` | E7 and Owner home | OWNER, FRANCHISE_OWNER, MANAGER with finance read; tenant-scoped |
| BE-NAT-03 | Call-waiter service request (after its PRD) | E6 | public QR session → staff |
| BE-NAT-04 | `GET /apps/latest?platform=android-sideload` | Sideload update check | public, rate-limited |
| BE-NAT-05 | Push channels (§6.2) | FCM/APNs senders | — |

All new queries filter by `restaurantId`. Migrations hand-authored per CLAUDE.md, not applied to staging/prod in these PRs.

---

## 8. Costs

| Item | Cost | Type | Source / note |
|---|---|---|---|
| Google Play developer (organisation) | **$25** | one-off | [22] |
| Apple Developer Program (organisation) | **$99/yr** (≈ ₹8–9.5k) | yearly | [27] |
| D-U-N-S number | free | one-off, 2–4 weeks in India | [27] |
| Windows OV certificate + cloud signing | ~$129–400/yr + ~$15/mo | yearly | Tauri §4.5 (not new) |
| macOS signing/notarisation | included in Apple $99 | — | |
| Sunmi / iMin partner accounts | free to register (verify at sign-up) | — | [14][15] |
| PAXSTORE | via acquirer; US expedited review $150/request | per request | [16] |
| FCM, APNs, Web Push | free | — | |
| Mac for iOS builds | Mac mini ≈ ₹60–70k **or** a macOS CI runner (per-minute) | one-off / usage | estimate; Xcode 26 needs macOS Tahoe [25] |
| **Device lab** (estimates, unverified prices) | ₹10k-class Android tablet ×2 (~₹20k); budget Android phones ×2 (Xiaomi + Samsung, ~₹20k); Sunmi handheld with printer (~₹12–20k); Sunmi/iMin desktop terminal (~₹30–45k); iPad 10th gen (~₹35k); used iPhone on iOS 16/17 (~₹20k); BT 58 mm printer ×2 (~₹5k); LAN 80 mm printer (~₹10k); cash drawer (~₹4k) | **≈ ₹1.6–2.0 lakh** one-off | PAX terminal later, via an acquirer |
| OTA live updates (only if D-N12 says yes) | Capawesome from $9/mo, Capgo from ~$12/mo | monthly | vendor pricing [9] |
| WhatsApp daily summary | Meta per-message utility-template fee + Twilio fee, per owner per day | usage | check current Meta India rates before NAT-09 |
| Crash reporting (if chosen) | Sentry free tier / self-host | — | optional |
| Legal review (privacy policy apps section, store forms, billing interpretation, EULA) | lawyer fees | one-off | **Legal** |

No SDK licences are needed: Capacitor (MIT), SQLCipher community edition (BSD-style; Tauri D22), the Sunmi/iMin SDKs are free to registered developers. PAX's SDK is released per acquirer [13].

---

## 9. Phased plan

Effort: **S** ≈ 1–2 agent-days, **M** ≈ 3–5, **L** ≈ 6–10 (same scale as the Tauri brief). Store review, account verification and pilot time are not counted.

### Phase N0: long-lead items and the go/no-go spike

| ID | Item | Effort | Depends on | Exit criteria |
|---|---|---|---|---|
| **NAT-01** | Accounts and identifiers: D-U-N-S; Play organisation account; Apple organisation enrollment; Sunmi and iMin partner accounts; bundle ids/`applicationId` decided (immutable; blocked on the product name, D-N19); key custody plan. Mostly user actions; the agent writes the runbook. | S | product name | Accounts verified; ids recorded in `docs/` |
| **NAT-00** | **Spike** (throwaway, not shipped): Capacitor 8 shell loading the hosted staging app via `server.url`; measure on the device matrix (§10.1): cold start, POS menu scroll, 12 h KDS memory, WebView versions; print raw ESC/POS on Sunmi and iMin built-ins, BT SPP and LAN; FCM test push on Xiaomi/Samsung with the app killed. | M | NAT-01 (test devices) | A one-page result: device × metric table; go/no-go on the WebView floor (D-N13) and on Capacitor (D-N2) |
| **PUSH-01′** | Amend the PUSH-01 migration with `channel`/token columns (§6.2) before it's built. | S (inside PUSH-01) | PWA phase B | Migration authored with channels |

### Phase N1: shared foundations (built once, mostly the Tauri brief's phase 1)

| ID | Item | Effort | Depends on |
|---|---|---|---|
| TAURI-01 | Capability endpoint (Tauri brief) | L | — |
| TAURI-02 | Universal loads + SPA build (Tauri brief) + `PUBLIC_DISTRIBUTION` | L | TAURI-01 |
| TAURI-03 | Bearer + devices + pairing (Tauri brief) + §7.1 deltas | M | — |
| PUSH-02..08, 10 | Web push (PWA brief), with §6.2 amendments | per PWA brief | PUSH-01′ |
| **NAT-02** | Native push channels: `FcmSender` (HTTP v1), `ApnsSender` (token auth, HTTP/2), per-channel pruning, payload renderers, `client-core/push` native registration, channel creation, E9 skeleton | M | PUSH-04/05, TAURI-03 |

*Exit:* the SPA build runs in a browser with bearer auth against staging; a test push reaches an FCM and an APNs token.

### Phase N2: Android staff app, online

| ID | Item | Effort | Depends on |
|---|---|---|---|
| **NAT-03** | `apps/mobile`: Capacitor 8 Android project in the monorepo (pnpm/turbo tasks `mobile:sync`, `mobile:build`); embeds the SPA artefact; `@ocopus/capacitor-device` (Keystore token, device key, biometrics); pairing and sign-in; App Links; edge-to-edge/safe areas; hardware back button; WebView-version gate; `x-ocopus-client` + 426 handling; Settings › Devices shows phones | L | TAURI-02, TAURI-03 |
| **NAT-04** | Device modes: mode picker at pairing/sign-in; **Captain** entry (floor → table → menu → send, rounds, QR accept), Counter POS and KDS defaults, Owner home placeholder; mode-aware nav defaults; tests at 360/412 px | L | NAT-03 |
| **NAT-05** | `@ocopus/capacitor-print` (Kotlin): LAN 9100, BT SPP, BLE, USB OTG, Sunmi built-in, iMin built-in; drawer kick; status; bitmap fallback for Indic text; printer settings UI shared with TAURI-05 | L | TAURI-05 (encoder), NAT-03 |
| **NAT-06** | Kiosk and terminal behaviour: wake lock, screen pinning, lock task when device owner, boot start, PIN-gated exit, "dedicated device" guide | M | NAT-03 |
| **NAT-07** | Android release: Play listing, Data safety, content rating, target SDK 36, AAB + Play App Signing, closed-track pilot; Sunmi/iMin store uploads and sideload APK channel (BE-NAT-04); store-build billing copy (§5.3); OEM battery guide | M | NAT-03..06, NAT-02 |

*Exit:* a pilot restaurant runs **captain phones + a Sunmi or tablet counter + a KDS tablet** for a week online, with built-in/BT/LAN printing and E1/E3 push; 0 crashes per 100 sessions over 1 %; Play closed track approved.

### Phase N3: owner experience and iOS

| ID | Item | Effort | Depends on |
|---|---|---|---|
| **NAT-08** | Owner home: Today figures (server aggregates), approvals inbox, alerts list (7 days), biometric re-lock; BE-NAT-01 remote approvals with re-auth and audit (money-path review: approvals change prices) | L | NAT-04, TAURI-01 |
| **NAT-09** | Daily summary: BE-NAT-02 (table, service, repeatable job per business timezone), E7 push, in-app screen, email producer for the existing processor, optional WhatsApp template | M | NAT-02, NAT-08 |
| **NAT-10** | iOS/iPadOS: Xcode project (SPM), Keychain/Secure Enclave device key, APNs registration, Swift side of the print plugin (LAN, BLE), iPad layouts for POS/KDS, Guided Access guide, privacy manifest + nutrition labels, in-app account deletion path, review notes and demo business, App Store submission; sign-in only (no business sign-up) | L | NAT-02..08 |
| NAT-11 | macOS desktop (Tauri target): Developer ID signing and notarisation, universal binary, printer transports via CUPS raw | M | TAURI-04/05, Apple account |

*Exit:* the iOS app is approved on the App Store with no billing CTAs; owners receive E7 and approve a till discount from their phone end to end.

### Phase N4: offline on mobile (after the Tauri brief's phases 2–3)

| ID | Item | Effort | Depends on |
|---|---|---|---|
| **NAT-12** | `@ocopus/capacitor-store` (Kotlin + Swift, SQLCipher, named-statement allow-list shared with `ocopus-store`); `capacitor-sqlite` adapter; offline grant and device PIN on shared Android devices; outbox/replayer as on desktop; E9 device alerts; mobile offline E2E | L | OFF-01..04, NAT-03 |
| **NAT-13** | LAN hub client on Android (KDS and captains talk to the Windows hub): native WebSocket with pinned keys, mDNS discovery, failover banner | M | LAN-01/02, NAT-12 |

*Exit:* on Android, the Tauri brief's phase 3 drill (4 h outage, 0 lost, 0 duplicate orders) passes; with a hub, the kitchen tablet keeps receiving orders.

### Later

| ID | Item | Effort |
|---|---|---|
| NAT-14 | Separate owner listing (only if D-N3 says so) | M |
| NAT-15 | OTA web-layer updates (only if D-N12 says so) | M |
| NAT-16 | PAX built-in printer (needs the SDK via an acquirer) and PAXSTORE listing | M |
| NAT-17 | Payment-terminal and soundbox integrations on Android terminals | L |
| NAT-18 | MDM / managed Google Play, Single App Mode on supervised iPads | M |

### Totals

| Scope | Items | Serial agent time |
|---|---|---|
| N0 (NAT-00, NAT-01, PUSH-01′) | 3 | ~1–1.5 weeks + account verification (2–4 weeks, user-side) |
| N1 new work (NAT-02; TAURI-01..03 and PUSH-xx counted in their own briefs) | 1 | ~1 week |
| N2 Android | 5 | ~6–8 weeks |
| N3 Owner + iOS (+ macOS) | 4 | ~4–6 weeks |
| N4 offline on mobile | 2 | ~2–3 weeks (after desktop offline) |
| **NAT-00..13** | **14** | **~13–19 weeks serial**; about 60 % of that with two agents (NAT-05 ∥ NAT-04/06; NAT-08/09 ∥ NAT-10) |

---

## 10. Testing

### 10.1 Device matrix

| Class | Device (examples) | Why | Must pass |
|---|---|---|---|
| **₹10k Android tablet** | Redmi Pad SE or Galaxy Tab A9 (Android 14, 4 GB) | Baseline counter/KDS | POS scroll ≥ 50 fps on the menu grid; cold start < 3 s; 12 h KDS soak without memory growth > 30 % |
| **Budget phone, aggressive OEM** | Xiaomi/Redmi (HyperOS) | Battery killer, captain | Push E3 with the app killed after the battery guide; captain flow at 393 px |
| **Budget phone, Samsung** | Galaxy A-series | Market share | Same |
| **Sunmi terminal** (desktop T-series or handheld with printer) | current model in India; also record an older unit's WebView | Built-in printer, possibly no GMS | Built-in print < 1 s; WebView gate behaves; foreground alerts without GMS |
| **iMin terminal** | Swan or Falcon | Built-in printer | Same |
| PAX A920-family | later (NAT-16) | Acquirer devices | — |
| **iPad** | iPad 10th gen (iPadOS 26) | Premium café counter/KDS | LAN print; Guided Access; APNs |
| **Oldest iPhone/iOS** | an iOS 16.4–17 device | Floor of the build target | App launches, push works |
| Printers | BT 58 mm Classic, dual-mode BLE, LAN 80 mm (Epson TM-T82 / TVS RP3160), USB via OTG, drawer on RJ11 | Transports | Golden-byte KOT and receipt; drawer kick |
| Windows | per Tauri §6 | Desktop | Tauri brief |

### 10.2 Layers

| Layer | What | How |
|---|---|---|
| Unit (TS) | platform detection, distribution flags (no billing CTA in store builds), push registration state machine, print byte builders, statement allow-list generation | Vitest |
| Unit (native) | print transports with mock sockets, SPP fallback chain, chunking; store plugin rejects unknown statement ids; token storage | JUnit / Robolectric; XCTest |
| API | FCM/APNs senders (status → prune), resolver: **E7 never to STAFF/ACCOUNTANT**, no money in any payload (fixture scan), BE-NAT-01 re-auth and audit, daily summary per timezone and day boundary | Jest; money-path and PII reviewers |
| UI | Store-build screens (billing read-only, gated feature copy), captain flow, Owner home, device screens at 360/393/412/768/1024 light and dark | Playwright screens on the SPA build (Chromium mobile emulation) |
| Native E2E | pairing via QR, sign-in, push token registration, print to a TCP 9100 mock, deep link from a notification, back button, rotation | Maestro or Appium on an Android emulator (with Play services) and an iOS simulator in CI; nightly |
| Store compliance | a check that `PUBLIC_DISTRIBUTION=play|appstore` builds contain no Razorpay checkout chunk and no "Upgrade" strings | CI grep of the build output (like the Tauri manifest bundle check) |
| Manual | release checklist per device class; 8 h service soak on the ₹10k tablet KDS; OEM push after reboot | before each store release |
| Pilot | one restaurant, one week, Android (N2 exit) | N2, N3 |

---

## 11. Risks

| # | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| R-N1 | **Apple rejects under 4.2** ("repackaged website") | Medium | High | Native features in v1 (push, printing, Keychain, biometrics, camera pairing); detailed review notes; demo business; App Review consultation if rejected [24] |
| R-N2 | **Apple/Google billing rejection** (3.1.1 / Play Payments) | Medium | High | No purchase, prices or steering in store builds; iOS sign-in only; CI string check; **Legal** sign-off |
| R-N3 | **Old or slow WebViews on terminals** (Chrome < 111 floor [18]; Android 7.1 terminals [17]) | Medium | High | NAT-00 measures first; runtime gate; supported-device list; option to lower the SPA build target (D-N13) |
| R-N4 | WebView performance on ₹10k tablets isn't good enough for a busy KDS/POS | Low–Medium | High | NAT-00 numbers; virtualised lists; image sizes; last resort: a narrow native (Flutter/Kotlin) KDS app (out of plan) |
| R-N5 | **Printer SDK access and quality** (PAX gated per acquirer [13]; stale community plugins [11]) | Medium | Medium | Own plugin; Sunmi/iMin first; LAN as the recommended path; PAX later via partnership |
| R-N6 | **Two native shells** (Tauri + Capacitor) to maintain | High | Medium | Thin shells; all logic in `client-core`; shared SQL allow-list; revisit trigger for Tauri mobile (D-N2) |
| R-N7 | **Push unreliable on Chinese-OEM phones** [32] | High | Medium | Foreground socket for terminals; OEM battery guide; never rely on push for KDS; FCM high priority only for time-critical events |
| R-N8 | No GMS on terminals → no FCM | Medium | Low | Terminals run foreground; honest copy |
| R-N9 | **Store review delays** block urgent fixes | Medium | Medium | Staged rollouts; server-side feature kill-switches; OTA decision later (D-N12) |
| R-N10 | Developer verification (2027) affects sideloaded APKs [22] | Medium (2027) | Medium | Verified org account; register sideload package names |
| R-N11 | **Lost signing keys** (sideload release key, Play upload key, APNs .p8) | Low | Very high | Secrets manager + offline escrow; Play upload key reset path documented |
| R-N12 | Store privacy forms don't match reality; DPDP from May 2027 [28] | Medium | High | Legal review; forms generated from one data inventory in `docs/`; re-check per release |
| R-N13 | Remote approval (E8) becomes a fraud path (a phished owner approves voids) | Low | High | Re-auth + biometric, device signature, audit, per-day caps, notification to the owner for each remote approval |
| R-N14 | Scope creep into a customer app or white-label apps | Medium | Medium | §2.4 decision; separate PRD if ever |
| R-N15 | Account verification (D-U-N-S, Play org, Apple org) takes longer than expected | High | Low (if started early) | Start pre-launch (NAT-01) |

---

## 12. Decisions for the user (default — confirm)

Items marked **Legal** need legal input; **CA** needs the chartered accountant.

1. **D-N1:** App set: one staff app with device modes (Counter POS, Captain, Kitchen, Owner home); Android first, iOS/iPadOS second; Windows desktop per the Tauri brief; macOS optional after iOS.
2. **D-N2:** Mobile stack: **Capacitor 8** wrapping the shared SPA build; desktop stays **Tauri 2**. TAURI-06 (Tauri Android) is superseded. Revisit Tauri mobile when it has first-party remote push and a year of stable mobile releases.
3. **D-N3:** No separate owner listing at first; Owner home is a mode of the staff app. Revisit after the Android pilot.
4. **D-N4:** **No customer app.** QR web ordering covers diners; white-label apps would be a separate paid service with per-client store accounts (Apple 4.2.6).
5. **D-N5:** Push: one module, channels Web Push + FCM HTTP v1 (Android) + APNs direct (iOS); amend PWA D-B1, PUSH-01, PUSH-04 and PUSH-10 accordingly; desktop uses local notifications from the socket.
6. **D-N6:** No money on any lock screen. Daily summary figures only in-app after biometric unlock; an owner may opt in on their own device to show net sales in the notification (default off). STAFF and ACCOUNTANT never receive E7.
7. **D-N7 (Legal):** Store builds are consumption-only: no plan purchase, prices, trial banners or links to billing; plan status read-only with neutral copy. Confirm the reading of Google Play's Payments policy and Apple 3.1.3(c)/(f) for our model (organisations buy on the web; staff accounts are created by invitation).
8. **D-N8:** Sideload builds (Sunmi/iMin stores, direct APK) behave like the Play build (no billing in-app), for one behaviour everywhere.
9. **D-N9:** Business sign-up: allowed in the Android app (Free plan only, no price list); **not** in the iOS app v1 (sign-in and invitations only). Revisit after the first App Store approval.
10. **D-N10:** Printing: our own `@ocopus/capacitor-print` plugin; raw ESC/POS from the shared TS encoder; Sunmi and iMin built-ins first, PAX later; LAN printers recommended for kitchens and iPads.
11. **D-N11:** Kiosk: screen pinning + wake lock + boot start by default; lock task via documented device-owner provisioning; MDM only on request.
12. **D-N12:** No OTA web-layer updates in v1 (parity with Tauri D20); revisit at NAT-15.
13. **D-N13:** Minimum platforms: Android 8 (API 26) with WebView Chromium ≥ 111, iOS 16.4+. Lower the SPA build target only if NAT-00 shows many terminals below it.
14. **D-N14 (CA if changed):** Offline on mobile only after the desktop offline phases; offline payments and device invoice series stay Tauri-only (Tauri D7) until reviewed for Android terminals.
15. **D-N15:** Remote manager approval from the owner's phone (BE-NAT-01) with re-auth, biometric and audit; the PIN at the till stays.
16. **D-N16:** Daily summary at business-day close + 30 min, by push, in-app and email; WhatsApp optional per owner (**Legal**: confirm opt-in wording; per-message cost accepted).
17. **D-N17:** iOS push via APNs direct (no Firebase SDK in the iOS app).
18. **D-N18 (Legal):** Crash reporting vendor (Sentry or none) with PII scrubbing; disclose in the store forms.
19. **D-N19:** Bundle id / `applicationId` (immutable) and store listing name, blocked on the pending product name (`docs/MONOREPO-PLAN.md`). Decide before NAT-07.
20. **D-N20 (Legal):** App privacy policy section, Play Data safety and Apple nutrition labels, the processor/fiduciary split for diner PII shown in the app, staff-consent language for device PINs (Tauri D21), and an app EULA (Tauri D22) covering the mobile apps.
21. **D-N21:** Timing: post-launch; pre-launch only NAT-01 (accounts, D-U-N-S, ids) and PUSH-01′.

No new **CA** items arise unless D-N14 extends offline invoicing to Android terminals; Tauri D8–D12 still apply to desktop offline.

---

## 13. Pre- or post-launch?

**Post-launch, with three cheap things now.**

1. **Before launch (do now):**
   - **NAT-01:** D-U-N-S, organisation Play and Apple accounts, Sunmi/iMin partner accounts. Verification takes weeks [26][27] and costs $124 + $99/yr. Doing it now removes the critical path later.
   - **D-N19:** the bundle id, once the product name is settled.
   - **PUSH-01′:** if PWA phase B is built before launch, give the migration its `channel` columns so native push needs no rework.
2. **Why not before launch:**
   - The native apps depend on TAURI-01..03 (two L items and an M touching every staff route), which the Tauri brief already ranks post-launch.
   - The installed PWA (phase A, shipped) covers Android tablets and KDS online today; web push (phase B) covers alerts on Android and iOS Home Screen apps.
   - Store reviews, a pilot and legal review add calendar time a launch can't absorb.
3. **After launch, in order:**
   1. Tauri phase 1 + NAT-02 (shared foundations; Windows counters get native printing first);
   2. N2 Android staff app (captain phones and Sunmi/tablet counters are the biggest Indian ask);
   3. N3 Owner home, daily summary, iOS;
   4. desktop offline (Tauri phases 2–3), then N4 mobile offline.

---

## 14. Sources

Frameworks

- [1] Capacitor 8 announcement (SPM default on iOS, built-in edge-to-edge on Android). https://ionic.io/blog/announcing-capacitor-8 · Capawesome update guide (iOS 16 minimum). https://capawesome.io/blog/updating-to-capacitor-8/ · edge-to-edge guide. https://capawesome.io/blog/capacitor-edge-to-edge-and-safe-areas-guide/
- [1b] Capacitor config (`server.androidScheme`, `iosScheme`, `server.url`). https://capacitorjs.com/docs/config
- [2] Capacitor releases (8.5.3, 7 Oct 2026). https://github.com/ionic-team/capacitor/releases
- [3] SvelteKit + Capacitor guides (adapter-static, `fallback: index.html`, `ssr = false`). https://www.otakit.app/blog/sveltekit-to-ios-android-with-capacitor · https://capgo.app/blog/creating-mobile-apps-with-sveltekit-and-capacitor/ · https://bryanhogan.com/blog/web-to-app-sveltekit-capacitor
- [4] Capacitor Push Notifications plugin. https://capacitorjs.com/docs/apis/push-notifications
- [5] Tauri notification plugin (local only) and community push plugins. https://v2.tauri.app/plugin/notification/ · https://github.com/Choochmeque/tauri-plugin-notifications · https://crates.io/crates/tauri-plugin-notifications · https://github.com/yanqianglu/tauri-plugin-mobile-push · https://docs.rs/tauri-plugin-push-notifications/latest/tauri_plugin_push_notifications/
- [6] Tauri mobile maturity, 2026. https://www.mayhemcode.com/2026/07/build-mobile-and-desktop-apps-from-one.html · https://blog.codercops.com/blog/tauri-2-desktop-mobile-apps-rust-web-2026 · https://v2.tauri.app/blog/tauri-2-0-0-release-candidate/ · https://www.toolsku.com/en/blog/tauri2-desktop-app-2026/
- [7] React Native vs Flutter, 2026. https://tech-insider.org/react-native-vs-flutter-2026/ · https://www.applighter.com/blog/react-native-performance-benchmarks-expo-vs-bare-vs-flutter-vs-native-2026 · https://plus8soft.com/blog/react-native-vs-flutter/
- [8] Svelte 5 and native renderers. https://svelte.dev/docs/svelte/faq · https://mainmatter.com/blog/2025/05/22/native-apps-with-svelte/ · https://github.com/sveltejs/svelte/issues/15470
- [9] Appflow sunset and OTA vendors. https://ionic.zendesk.com/hc/en-us/articles/29907381079831-Native-Builds-and-Live-Updates · https://capawesome.io/blog/migrating-from-ionic-appflow-to-capawesome-cloud/ · https://capgo.app/blog/best-live-update-tools-for-capacitor-apps/
- [10] OTA store policy. https://bitrise.io/blog/post/what-app-stores-allow-with-ota-updates-apple-and-google-policy-explained · https://capawesome.io/blog/capacitor-live-updates-guide/ · Google Play Device and Network Abuse. https://support.google.com/googleplay/android-developer/answer/9888379

Printing and terminals

- [11] Sunmi built-in printer: Capacitor plugin and Sunmi's guide (print service, virtual Bluetooth, H5 JS bridge, raw data). https://github.com/kduma-autoid/capacitor-sunmi-printer · https://opensource.duma.sh/libraries/capacitor/sunmi-printer · https://www.scribd.com/document/713233452/SunmiPrinter-EN-0224
- [12] Capacitor/Expo/Flutter thermal printer plugins (SPP, BLE, USB, LAN; iOS MFi limit). https://github.com/devlas-cl/capacitor-thermal-printer · https://github.com/gzehua/CapacitorThermalPrinter · https://github.com/Ricka7x/expo-thermal-printer · https://github.com/elrizwiraswara/unified_esc_pos_printer
- [13] PAX: A920 Pro models and the gated SDK. https://www.paxtechnology.com/a920pro · https://www.mycodlabs.com/blog/pos-app-for-pax · https://pub.dev/packages/flutter_pax_printer_utility
- [14] iMin App Store. https://oss-sg.imin.sg/docs/en/AppStore.html
- [15] Sunmi App Store publishing. https://developer.sunmi.com/docs/en-US/cdixeghjk491/qaaeghjk480 · https://sunmi-1.atlassian.net/wiki/spaces/NARHOWTO/pages/1776844885/How+to+Upload+a+New+App+to+the+Sunmi+Store · https://docs.sunmi.com/en-US/cdixeghjk491/faceghjk502
- [16] PAXSTORE. https://www.paxtechnology.com/blog/understanding-paxstore-value · https://faqs.pax.us/wp-content/uploads/2021/05/PAXSTORE-Developer-Guide-V2.10-05-17-2021-2.pdf
- [17] Sunmi V2 Pro stuck on Android 7.1 (forum). https://xdaforums.com/t/sunmi-v2-pro-update.4658084/
- [18] Vite `build.target` default (Chrome 111, Safari 16.4). https://vite.dev/config/build-options
- [19] Android kiosk / lock task. https://www.npmjs.com/package/@gachlab/capacitor-kiosk · https://www.sisik.eu/blog/android/dev-admin/kiosk-browser · https://developer.android.com/work/dpc/dedicated-devices/lock-task-mode

Stores and policy

- [21] Google Play target API level (API 36 from 31 Aug 2026). https://support.google.com/googleplay/android-developer/answer/11926878
- [22] Android developer verification (global in 2027) and Play registration fee. https://developer.android.com/developer-verification · https://www.androidauthority.com/android-sideloading-changes-timeline-3679204/ · https://foresightmobile.com/blog/android-developer-verification-2026
- [23a] Google Play Payments policy. https://support.google.com/googleplay/android-developer/answer/9858738
- [23b] Google Play Payments policy FAQ (consumption-only apps; communicating outside the app). https://support.google.com/googleplay/android-developer/answer/10281818
- [23c] Google Play billing in India (user choice billing, 4 % reduction). https://support.google.com/googleplay/android-developer/answer/13306652
- [24] Apple App Review Guidelines (2.1, 2.3.1, 2.5.2, 3.1.1, 3.1.1(a), 3.1.3(a)(b)(c)(f), 4.2, 4.2.6, 4.8, 5.1.1(v)). https://developer.apple.com/app-store/review/guidelines/ · 3.1.3(c) rejection thread. https://developer.apple.com/forums/thread/773357
- [25] Apple SDK minimums (Xcode 26 / iOS 26 SDK from 28 Apr 2026). https://developer.apple.com/news/upcoming-requirements/
- [26] Play 12-tester closed testing; organisation accounts exempt. https://ontest.app/blog/personal-vs-organization-google-play-account-12-testers · https://code2native.com/blog/google-play-12-testers-closed-testing-guide
- [27] Apple Developer Program fee and organisation enrollment. https://developer.apple.com/programs/ · https://dev.to/preciousky_45d956626d31c3/what-it-actually-costs-to-publish-an-iphone-app-on-the-app-store-from-india-2026-numbers-1nmi · https://applefy.tech/blog/apple-developer-program-enrollment
- [28] DPDP Rules 2025 (notified 13 Nov 2025; 18-month phasing). https://www.pib.gov.in/PressReleasePage.aspx?PRID=2190014 · https://en.wikipedia.org/wiki/Digital_Personal_Data_Protection_Rules,_2025
- [29] Play Data safety; Apple privacy manifest and app privacy details. https://support.google.com/googleplay/android-developer/answer/10787469 · https://developer.apple.com/documentation/bundleresources/privacy-manifest-files · https://developer.apple.com/app-store/app-privacy-details/

Push

- [30] FCM HTTP v1; APNs token-based connection. https://firebase.google.com/docs/cloud-messaging/migrate-v1 · https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns
- [31] Android 13 notification permission; full-screen intent limits (Android 14). https://developer.android.com/develop/ui/views/notifications/notification-permission · https://source.android.com/docs/core/permissions/fsi-limits
- [32] OEM background-kill behaviour. https://dontkillmyapp.com/

Market

- [33] iPad receipt printing (Star MFi Bluetooth, WebPRNT/PassPRNT; Epson TM Print Assistant). https://starmicronics.com/bluetooth-receipt-printers-pos-thermal-impact-portable/ · https://starmicronics.com/passprnt-receipt-printer-app-ios-ipad-android-tablet-bluetooth-printing/ · https://apps.apple.com/us/app/epson-tm-print-assistant/id1324935555
- [34] Competitors. Petpooja Captain: https://www.petpooja.com/poss/captain-ordering-app · https://blog.petpooja.com/industry-business-guides/petpooja-captain-ordering-reduces-order-errors/ · https://appadvice.com/app/petpooja-captain-app/6470435905 · Petpooja Merchant app: https://play.google.com/store/apps/details?id=com.petpooja.billing · RestroIQ: https://restroiq.com/downloads · https://play.google.com/store/apps/details?id=com.restroiq.app

Gaps in the research:

- No first-hand production write-ups of Tauri apps on Android were found; the maturity view rests on 2026 blog posts [6].
- iMin's raw ESC/POS support and current Sunmi models' Android/WebView versions in India were not verified per model; NAT-00 measures them.
- Device prices in §8 are estimates, not quotes.
- Apple's Guided Access / Single App Mode support pages and the Meta WhatsApp India per-message rate were not re-read for this brief.
- Google's official 12-tester page wasn't found; [26] is third-party.
- The Google Play "consumption-only" leeway is from Google's FAQ [23b]; how reviewers treat a B2B POS app with a free plan sign-up in-app is untested (D-N7, D-N9).
