# APK cold start, follow-up to perf PR 5 (2026-10-20)

Perf PR 5 (#226, `2026-10-19-cold-start.md`) took the APK from 7.46 s to 7.21 s, cold start to an interactive POS menu on the TB-X306X. The target is ≤ 2.5 s. i18n PR 5 (#232) landed after #226 and added about 6,500 message keys, so the baseline was measured again first. Baseline: `origin/dev` at `d49d937e`. After: branch `perf/apk-cold-start`.

## Summary

| Cold start → POS menu, TB-X306X, median of 7 | Target | Before (`d49d937e`) | After |
|---|---|---:|---:|
| Debug APK, as installed | ≤ 2.5 s | 7.30 s | **6.05 s** |
| Debug APK after `cmd package compile -m speed` | ≤ 2.5 s | 5.42 s | **4.56 s** |
| **Release build** (`benchmark` type: release, debug key), as installed | ≤ 2.5 s | n/a (no such build) | **3.70 s** |
| Release build after `compile -m speed-profile` (baseline profile applied) | ≤ 2.5 s | n/a | **3.65 s** |
| Release build after `compile -m speed` | | n/a | 3.67 s |

| Same runs, split (ms) | Before, debug | After, debug | After, release |
|---|---:|---:|---:|
| `am start -W` TotalTime | 2,855 | 2,756 | 810 |
| Process start → WebView navigation | 2,566 | 2,460 | 630 |
| Navigation → POS menu | 4,749 | 3,592 | 3,073 |
| Last first-render JS file loaded (after navigation) | 2,337 | 1,621 | 1,335 |

| Staff POS JS before first render | Before | After |
|---|---:|---:|
| App build (`build:spa`), gz / raw / files | 812 KB / 2,599 KB / 304 | **740 KB / 2,296 KB / 306** |
| Web build (`build`), gz | 812 KB | **763 KB** |
| App root (every route), gz | 177 KB | **159 KB** |

**Not met: ≤ 2.5 s.** The build that ships (a release build) now opens the till in 3.65–3.70 s. The debug APK, which #226 measured, went from 7.30 s to 6.05 s. "Where the time goes now" below says what is left.

The release figure has no "before" because the repo had no installable release APK: `mobile:build --release` only makes an unsigned AAB. Most of the 6.05 → 3.70 s step is the release build itself rather than this PR's code: no `-Xcheck:jni`, dexopt at install (a debug APK installed over adb stays `run-from-apk` on this Android 10 build), and the app's own Java (Capacitor's local asset server answers every SPA file) compiled instead of interpreted. Debug against debug, this PR's code saves 1.25 s as installed and 0.86 s after `compile -m speed`.

## How it was measured

- Tablet: Lenovo TB-X306X (Helio P22T, Android 10 / SDK 29 on this unit, WebView 144), over adb.
- Test APKs with `--app-id-suffix=.perf` (`com.ocopuslabs.luna.perf`) and `GOOGLE_SERVICES_JSON=off`, so push is off in both builds (the Firebase project has no `.perf` app). Installed beside `com.ocopuslabs.luna.spike`, which was not touched, and **uninstalled at the end**.
- `PUBLIC_API_BASE=http://localhost:3181` through `adb reverse`, to a local API in production mode on `pos_test` (Redis DB 11, mail off). One seeded owner (`posOwner` + `seedPosMenu` + `seedTables`: 6 items, 2 categories, tables), signed in once, device mode Counter POS, so a cold start opens the till. Same as #226.
- Per run: `am force-stop`, a 2.5 s pause, then on the device `date +%s%N; am start -W …`. Then over the WebView DevTools socket, the `pos_menu_visible` performance mark (`markBoot('boot.pos_menu_visible_ms')` in `PosRegister`, set after the menu grid's DOM update). **Cold start → POS = `performance.timeOrigin + mark − start`**, all on the device clock. Seven runs per row, median.
- Release build: the new `benchmark` build type (`mobile.mjs build --benchmark`). It is `initWith release`, signed with the debug key so it installs over adb, and turns on WebView debugging (only in that build type) so the mark can be read. Never distributed.
- Where-the-time-goes figures come from CDP traces (`devtools.timeline`, `v8`, CPU profiler) and `atrace` (`am wm view webview dalvik res`) of single cold starts. Tracing slows the page, so those traces were only used to attribute time, never for the table figures.
- Steps in between (5 runs each, debug as installed): `@ocopus/validation` from source 7.12 → 6.61 s; no modulepreload links 6.42 s; WorkManager off the main thread 6.29 s (release 3.78 s); boot preload, read reuse and the parked shell 6.04 s (release 3.69 s).

## What changed

**Web (both builds unless noted)**
- **`@ocopus/validation` from source** (`vite-plugins/barrel-imports.ts`). The till imported a discount cap and three field rules from the package's tsup bundle. That is one 361 KB module that builds every generated zod schema when it is evaluated: about 0.5 s of main thread on the tablet (zod accounted for ~0.8 s of the CPU profile). In the build, `@ocopus/validation` now resolves to its TS source and named imports go to the defining module, like `@ocopus/domain/browser` since #226. So `refinements/pos.ts` loads on its own, and `generated/zod.gen.ts` loads only where a page uses a generated schema (the catalog editor). The API and Node consumers keep `dist/`. Saved 0.51 s.
- **No modulepreload links in the app build** (`vite.config.ts`, `KIT_TARGET=spa` only). For each lazily loaded route, Vite's preload helper created one `<link rel=modulepreload>` per dependency on the main thread (about 300 for the till; with `appendChild` ~0.6 s in the profiled trace). Those files are local in the app anyway, and the module loader still fetches every import. CSS for lazy routes is still loaded first. The web build keeps preloading, because its files come over the network. Saved 0.2 s.
- **The likely first screen's code loads at launch** (`$lib/perf/boot.ts`, app builds only). The app opens at `/`, then goes to `/start`, which reads the session and the business before choosing a screen, and only then did the router start on the till's ~300 files. `/` and `/start` now call `preloadCode` on the screen this device's saved profile points at (a shared device's business in its mode, else the personal profile's last business), while `/start` asks the server. A wrong guess only loads code; `/start` still decides.
- **`/start`'s reads are reused once** (`holdForBoot` / `takeFromBoot`, app builds only, 5 s, single use). The redirect made the session layout read session, consent, profile and maintenance twice, and the tenant layout read the business context `/start` had just read. The next load now takes them. On the device the cold start now makes one `get-session` and one `context` request instead of two of each.
- **The parked shell mounts after the till** (`TenantShell.svelte`). Since #226 the shell (nav, switcher, clock, notices) stays mounted under the till. On a cold start straight into the till it was built before the till's first frame (232 of 629 DOM nodes). It now mounts at the next idle moment after the till paints, and then stays mounted as before. The parked shell's maintenance watch starts that much later (≤ 2 s).
- The last three together: debug 6.29 → 6.04 s, release 3.78 → 3.69 s. That is smaller than hoped, because the till's own mount (below) dominates once the code is in.

**Native (`apps/mobile`)**
- **WorkManager initialises off the main thread.** androidx.startup ran `WorkManagerInitializer` on the main thread before the first frame (265 ms in the debug atrace). The manifest removes that initializer, `LunaApplication` is the `Configuration.Provider`, and `onCreate` starts `WorkManager.getInstance` on a background thread once the drain is wired. On-demand initialisation still covers a worker the system starts. Process start → navigation: debug 2,566 → 2,460 ms.
- **Baseline profile** (`app/src/main/baseline-prof.txt` + `androidx.profileinstaller`). Wildcard rules for Capacitor, our plugins and SQLCipher's binding. AndroidX and Kotlin ship their own profiles, which AGP merges. Play installs compile these ahead of time; a sideloaded install gets the profile from profileinstaller on first launch and compiles it at the next background dexopt. On this tablet the effect is small (3.70 → 3.65 s) because Android 10 already dexopts a release APK at install. It matters more on devices where it doesn't.
- **`benchmark` build type** and `mobile.mjs build --benchmark` (measurement only, see above).
- Not changed: the local store's open (2.6.11) is already lazy (#226). Push channels: their creation isn't awaited (#226), and with WorkManager moved, `Application.onCreate` does nothing measurable on the main thread. Moving the channels to Kotlin would duplicate the channel table for no measured gain.

**Tried and not kept**
- **Fewer, larger chunks for the app build** (Rolldown `codeSplitting`, client environment only). `entriesAware` groups with 8 / 40 / 100 KB merge thresholds took the till from 304 files to 130–193, but its first-render JS grew from 2.6 MB to 3.1–4.3 MB raw, and the root closure from 0.57 MB to 4 MB. A merged chunk evaluates every module in it, so more top-level code runs at start. The 100 KB variant also broke the SSR analyse step. `tags: ['$initial']` makes a single 7.8 MB chunk, because SvelteKit makes every route node an entry. `experimentalInlineCommonChunks` needs `preserveEntrySignatures: false`, which SvelteKit can't use. With the preload links gone, the remaining per-file cost didn't justify the extra evaluation.

**i18n messages (Paraglide)**
Paraglide compiles with `outputStructure: 'message-modules'`: one module per message, and Rolldown places each message with the routes that call it. No chunk holds all messages. The account node, for example, carries the account strings, and the till's first render loads only the till's and the shell's. Each message module inlines all three locales (en/hi/mr), so the inactive two are bytes the till parses but never runs. That is a small cost next to the mount. Per-locale builds (`experimentalStaticLocale`) would mean three app builds, or a reload on language change, so they were not done.

## Where the time goes now (release build, ~3.65 s)

- **~0.63 s** before WebView navigation: process start, the WebView provider (~350 ms to inflate `CapacitorWebView`), Capacitor bridge and plugin registration.
- **Navigation → ~1.3 s:** the root and `/start` code plus the till's ~300 files arrive through Capacitor's asset server (preloaded from launch now). `/start`'s reads finish at ~1.0 s.
- **~1.3 → 3.07 s: mounting the till is the critical path.** In the profiled traces it is one long task of 1.5–2.2 s inside the router's navigation, under these frames:
  - Svelte's runtime ~1.0 s self time: first-run code on the Helio P22T's A53 cores, for ~400 DOM nodes plus effects and queries;
  - `tailwind-merge` + `tailwind-variants` ~0.15–0.2 s (class building on every `Button`/`cn` call; `tailwind-merge` builds its lookup on first use);
  - the till node's own code ~0.1 s, and the forced style/layout of the router's focus reset ~0.1 s (layout that the first paint needs anyway).
- **What would move it next:**
  - Split `PosRegister` (now a 2,984-line component, 352 KB node) so the first frame renders the rail, tabs, grid and empty ticket only. Payment, offline, modifier and dialog panels would come from chunks loaded right after (all local, so offline is unaffected).
  - Cut `cn()` / `tv()` work in the till's tile and button paths: precomputed class strings for the fixed variants.
  - A store install gets Play's cloud profile on top of the baseline profile.
  - Measure on the production tunnel too: every request that is still serial costs a real RTT there.

## Tests run for this PR

See the PR description.
