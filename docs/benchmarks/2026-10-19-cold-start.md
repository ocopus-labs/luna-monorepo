# Cold start: native, bundle and shell (perf PR 5), 2026-10-19

Perf plan `tmp-inv/perf-plan.md` §4 "PR 5". Baseline is `origin/dev` at `72ae9a08`; "after" is branch `perf/cold-start`. Both were built the same way on the same machine and measured against the same local API (`pos_test`, development mode, port 3171), so the differences are the code's.

## Summary

| | Target | Before | After |
|---|---|---:|---:|
| Root JS before first render (web, gz) | ≤ 200 KB | 547 KB (63 files) | **176 KB** (39 files) |
| Guest QR menu JS before first render (gz) | | 588 KB | **277 KB** |
| Staff POS JS before first render (gz) | | 873 KB (194 files) | **788 KB** (277 files) |
| SW precache (raw / over the wire) | information only | 7.97 MB / 2.81 MB, 621 files | **7.91 MB / 2.83 MB**, 734 files |
| Native per-request overhead, tablet p50 | ≤ 15 ms | 71 ms (3 bridge calls) | **19 ms** signing (1 call), **4 ms** with a reused signature |
| APK cold start to POS menu, tablet, debug APK as installed (median of 7) | ≤ 2.5 s | 7.46 s | **7.21 s** |
| Same, after `cmd package compile -m speed` (what a store install with profiles gets) | ≤ 2.5 s | 5.81 s | **5.53 s** |
| Guest QR first load, Slow 4G (1.6 Mbps, 150 ms) + 4× CPU (median of 5) | ≤ 2 s | 2.98 s | **2.40 s** |
| Guest QR first load, 4G (9 Mbps, 170 ms) + 4× CPU | ≤ 2 s | 1.24 s | **1.24 s** |
| Orders entry, 6× CPU + 100 ms (cold / warm) | | 6 calls 632 ms / 5 calls 561–601 ms | **5 calls 492 ms / 4 calls 419–439 ms** |
| Tenant taps p50 / p95 (n = 18, same profile) | ≤ 400 / ≤ 700 ms | 510 / 692 ms | **461 / 708 ms** |
| KDS open: API calls | | 4 | **2** |

**Not met:** APK cold start (≤ 2.5 s) and the slow-4G guest load (≤ 2 s). Per-request native overhead meets the target when a signature is reused (4 ms) but not on a fresh signature (19 ms, which is the TEE's ECDSA time). The section "Where the cold start goes" explains each.

## How it was measured

### Bundle
`apps/web/scripts/bundle-report.mjs` (new, runs after every `build` and `build:spa`) adds up the static import closure of SvelteKit's entry, `app.js` and each route's nodes from the client manifest, gzipped. It is information only and always exits 0. The precache line comes from the existing `scripts/precache-report.mjs`, which now subtracts the files the worker leaves out (see below). The "before" numbers come from the same script run against a build of `72ae9a08`.

### Tablet (Lenovo TB-X306X, Helio P22T, Android 11, WebView 144)
- Two debug APKs with `--app-id-suffix=.perf` (`com.ocopuslabs.luna.perf`), installed beside the real app `com.ocopuslabs.luna.spike` (not touched) and **uninstalled afterwards**. `GOOGLE_SERVICES_JSON=off`.
- Both pinned to `PUBLIC_API_BASE=http://localhost:3171` through `adb reverse`, so they talk to the local `pos_test` API (no writes anywhere else). One seeded owner with a 6-item menu and tables, signed in once, device mode Counter POS, so a cold start opens the till.
- Per run: `am force-stop`, then on the device `date +%s%N; am start -W …` (wall-clock start and `TotalTime`), then over the WebView's DevTools socket the existing `pos_menu_visible` performance mark (`markBoot('boot.pos_menu_visible_ms')` in `PosRegister`): **cold start to POS = `performance.timeOrigin + mark − start`**. Seven runs per build, median reported.
- Native per-request cost: 20 calls each from the page through the Capacitor bridge, p50 / p90. "3 bridge calls" is the old path (`getDeviceId` + `sign` + `getSessionToken`), "1 call" is the new `signRequest`, "reused" is `getSessionToken` alone (what a request whose signature is reused costs).

| Per run (debug APK, ms, median of 7) | Before | After |
|---|---:|---:|
| `am start -W` TotalTime | 2,873 | 2,853 |
| Process start → WebView navigation | 2,583 | 2,567 |
| Navigation → POS menu | 4,889 | 4,650 |
| **Cold start → POS menu** | **7,461** | **7,213** |

| Per run (after `compile -m speed`, ms, median of 7) | Before | After |
|---|---:|---:|
| `am start -W` TotalTime | 1,237 | 1,227 |
| Process start → WebView navigation | 981 | 960 |
| Navigation → POS menu | 4,839 | 4,545 |
| **Cold start → POS menu** | **5,811** | **5,531** |

| Native, p50 / p90 (ms) | Before | After |
|---|---:|---:|
| Old path, 3 bridge calls | 71.4 / 86.3 | 28.5 / 34.5 (cached handles) |
| `sign` alone | 27.0 / 28.3 | 19.2 / 21.3 |
| `getSessionToken` alone | 39.1 / 42.5 | 4.0 / 4.4 |
| `signRequest` (sign + token, 1 call) | n/a | 19.0 / 24.7 |

### Chrome (this PC, Playwright Chromium)
- Guest QR menu: a fresh context per run, CDP network emulation (Lighthouse "Slow 4G": 150 ms RTT, 1.6 Mbps down; and 9 Mbps / 170 ms), 4× CPU, from navigation to the first "Add …" button with the document complete. Production builds served by `vite preview`, five runs each.
- Orders entry and taps: `apps/web/tests/e2e/perf-calm-client.spec.ts` (perf PR 4's spec) with `PERF_CPU=6 PERF_LATENCY=100 PERF_BASELINE=1`, run once against each build. The API was in development mode here (PR 4 used production mode), so absolute numbers are higher than PR 4's.

## Where the cold start goes (and why 2.5 s isn't reached)

From a CPU profile and resource timings of a POS load on the tablet (after build):
- **~1 s before the WebView starts** with an AOT-compiled app, **~2.6 s** for a debug APK as installed (`-Xcheck:jni`, JIT only: 1.2 s passes before the first content provider even runs). A release build with a baseline profile should land near the AOT row.
- **Navigation → POS ~4.5 s** is the web side, and it is mostly JavaScript, not the API (every request is under 100 ms locally):
  - the POS route loads ~270–340 JS files through Capacitor's local server; they are requested at 0.25–1 s and the median one takes ~460 ms to arrive (queueing), the last static one at ~1.4 s;
  - parse/compile/evaluate then holds the first API request until ~2.4 s;
  - first contentful paint ~3.1 s, menu ~3.4–4.5 s (the menu itself comes from the device read cache);
  - DOM building for `PosRegister` (~400 ms of `appendChild`).
- What would move it next: split `PosRegister` (the 352 KB POS page node) so the till paints its grid before the payment, offline and dialog code; fewer, larger chunks for the app build only (local files have no network cost, but each costs a trip through the asset loader); a release build with a baseline profile; and starting the shell's queries before the page's code has loaded.

## What changed

**Bundle (plan §2.6.1–2.6.4)**
- `vite-plugins/barrel-imports.ts`: in the build, `import { x } from '@ocopus/client-core' | '@ocopus/client-core/svelte' | '@ocopus/ui' | '@ocopus/domain/browser'` is rewritten to the module that defines `x`. Rolldown assigns modules to chunks by graph reachability and counts a barrel's `export *` as an edge, so the root layout's `createQueryClient` import had made the AI SDK, socket.io, the ESC/POS encoder, the outbox and every client-core area part of every route's first JS. `@ocopus/domain/browser` resolves to its TypeScript source in the web build so it splits per module too (the tsup bundle was one 286 KB module). The API and Node consumers keep `dist/`.
- `DeviceLock` (with an error state if its chunk can't load) and `installApiDownloads`: lazy, app builds only.
- Sign-out closes sockets and the assistant store through a small registry (`realtime/session-disposers.ts`) instead of importing them.
- `env-schema.ts` on `zod/mini`.
- Icons: `glyphs-linear` / `glyphs-duotone` files; the duotone half (70 KB gz) loads on first use in the browser. SSR renders duotone directly (`#server-duotone`, a package `imports` condition), and hydration keeps the server's markup.
- Not done: `advancedChunks` vendor groups. With the barrels fixed, socket.io, the AI SDK, `uqr`, ECharts and Leaflet are no longer in the root closure; grouping client-core per area was tried and made the root heavier.

**Service worker**
- No size gate was added and nothing an offline screen needs was dropped. The PWA renders no route offline (navigations are network only, `offline.html` on failure); the APK has no worker.
- The 28 files that only guest and public pages load (168 KB) are left to the worker's runtime `/_app/immutable/` branch, since the worker never serves those pages (`GUEST_PREFIXES`). `src/lib/pwa/precache-scope.ts` (unit-tested) picks them from the client manifest; `vite-plugins/precache-scope.ts` hands the list to the worker build.
- The 8 MB fail line in `precache-report.mjs` is unchanged (see the PR).

**Native (plan §2.6.5–2.6.8, 2.6.11–2.6.12)**
- `DeviceKeys`: the loaded `KeyStore` and the `PrivateKey` handle are kept per process.
- `TokenVault`: the decrypted token is cached, keyed on the ciphertext, dropped on clear, lock and pause. Release is still gated by `checkTokenRelease`.
- `SealedPrefs`: opened values are cached, keyed on the sealed text.
- New `signRequest` returns the signature and the token in one call, on the plugin's own 2-thread executor; `sign` uses that executor too. It rejects `LOCKED` / `OTHER_USER` like `getSessionToken`, and `GATE` when the biometric gate must prompt (the page then falls back to the two calls).
- `load()` checks for ciphertext instead of decrypting on the main thread.
- client-core: the device id is cached in JS, and a signature is reused per device, method and path for 60 s (no body, query or nonce in the payload; the API accepts ±5 min).
- Push: the four listeners are added together and the channels are created without waiting; the shell no longer awaits push setup. Not done: creating the channels natively in `Application.onCreate` (it would duplicate the channel table in Kotlin, and nothing waits on them now).
- Not done: deferring the read cache open (2.6.11). It already opens lazily on first use in the current code path, and the store plugin's calls no longer queue behind signing.

**Client (plan §2.1.5–2.1.7)**
- `GET business/slug/:slug/context?include=capabilities` returns the evaluated capability set: the same cached membership and access state as `BusinessAccessGuard`, and omitted for a shared device paired elsewhere. The tenant layout and `/start` make one request instead of two in a row, falling back to the old endpoint when the set isn't there (an older API).
- The till's and "Take payment"'s tenders are a TanStack query on Settings' key (`settingsKeys.business`, 5 min stale) instead of a route load, so the Orders and POS loads wait for nothing. A save in Settings › Payment methods updates the cache.
- The tenant shell stays mounted (hidden) under the till instead of unmounting.

## Tests run for this PR
See the PR description.
