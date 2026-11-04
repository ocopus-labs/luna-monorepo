# Dependencies

How the workspace's dependencies are kept current and free of known
vulnerabilities, and the exceptions to "latest everything". Measure with
`pnpm audit` and `pnpm audit --prod` from the repo root. This repo's
`pnpm-lock.yaml` is what counts; Dependabot alerts on `main` came from the
old npm lockfiles.

Last full upgrade: October 2026 (`chore/deps-upgrade`, including the `apps/web`, `packages/ui` and `packages/client-core` workspaces from `dev`). Result:
`pnpm audit` 0 critical, 1 high, 1 moderate (both without any patched
release, see below); `pnpm audit --prod` clean.

## Icons and fonts (attribution)

- **Icons: Solar** (`@iconify-json/solar` and `@iconify/utils`, devDependencies of `@ocopus/ui`). Licensed by 480 Design under CC BY 4.0, which requires attribution: see `THIRD_PARTY_NOTICES.md` and the `/credits` page.
  - `pnpm --filter @ocopus/ui icons:generate` compiles only the glyphs named in `packages/ui/src/icons/registry.ts` into `glyphs.generated.ts`. There is no runtime fetch.
  - Lucide was removed. The `ocopus-guards` lint fails on any Lucide import.
- **Charts: Apache ECharts** 6 (`echarts`, Apache-2.0, a dependency of `@ocopus/ui`) draws the charts on canvas, in the **EvilCharts SV** (MIT) visual language. Imports are tree-shaken (`echarts/core` + bar, line, grid, tooltip, canvas renderer, in `packages/ui/src/charts/engine/runtime.ts`) and that module is imported dynamically by `EChart.svelte`, so the engine is its own chunk, fetched only when a chart mounts. Replaced the vendored EvilCharts SV / `layerchart` 2.x / `d3-*` / `@humanspeak/svelte-motion` stack on 2026-10-16: on a budget Android tablet one LayerChart bar chart cost 2-3 s of main thread in Svelte proxy work. Notice: `packages/ui/src/charts/NOTICE.md`.
- **Maps: Mapbox GL JS** 3.34 (`mapbox-gl`, pinned exactly; proprietary Mapbox Web SDK ToS, not open source; a dependency of `@ocopus/ui`) draws the live maps through `packages/ui/src/maps` `MapView` (maps-plan MAP-1). Imported dynamically by `engine.ts` only when a map is about to draw, so it is its own chunk (`apps/web/scripts/check-lazy-vendors.mjs` fails the build if it reaches a first-render chunk). Pinned because GL JS releases can change map-load billing and the worldview behaviour we rely on for India's boundary; bump deliberately and re-check `docs/legal/india-map-boundary.md`. `leaflet` stays for the surfaces not moved yet and for builds without `PUBLIC_MAPBOX_TOKEN`.
- **Camera barcode scan: zxing-wasm** 3.1.6 (`zxing-wasm`, MIT; wraps zxing-cpp, Apache-2.0), a dependency of `apps/web`, pinned. The till's camera scan (RX-19) uses the browser's native `BarcodeDetector` when it reads EAN-13 and Code 128, and only otherwise imports `$lib/pos/scan/zxing-reader.ts`, which loads the reader build and its ~0.9 MB wasm from our own origin (`?url`; the library's jsDelivr default is never used). `scripts/check-lazy-vendors.mjs` fails the build if it reaches a first-render chunk. The Windows app's CSP has no `wasm-unsafe-eval`, so there the camera fallback can't start (a USB scanner is the norm on that till).
- **Font: Inter** (`@fontsource-variable/inter`, OFL 1.1), self-hosted.

## Product analytics (PostHog)

- **`posthog-node`** 5.56.2 (MIT; pulls `@posthog/core` and `@posthog/types`, both MIT), a dependency of `apps/api`, pinned exactly. Server only, never shipped to a device, so it needs no entry in `THIRD_PARTY_NOTICES.md`. Imported only under `apps/api/src/modules/product-analytics/**` (ESLint `no-restricted-imports`). Off unless `POSTHOG_KEY` is set (no client, no timers); see `apps/api/.env.example` and the PostHog plan PR 2. Its optional peers `rxjs` and `@opentelemetry/api` resolve to the copies already in the graph.
- When bumping it, re-check against the installed types that the options `ProductAnalyticsService` passes still exist (`flushAt`, `flushInterval`, `maxQueueSize`, `requestTimeout`, `fetchRetryCount`, `disableGeoip`, `secretKey`, `featureFlagsPollingInterval`, `strictLocalEvaluation`, `enableLocalEvaluation`) and that `getAllFlags` still fetches definitions when none are loaded (why the service checks `isLocalEvaluationReady()` first: a request must never wait on that fetch).

- **`posthog-js`** 1.438.13 (`(Apache-2.0 AND MIT)`: PostHog's own code Apache-2.0, derived from Mixpanel's; the prebundled `dist/module.slim.no-external.js` we load inlines `@posthog/core`, `@posthog/browser-common`, `@posthog/types` and `fflate`, all MIT), a dependency of `apps/web`, pinned exactly. It ships to devices, so it is in `THIRD_PARTY_NOTICES.md`. We import only `posthog-js/dist/module.slim.no-external` (the SDK core with no extensions and no CDN script loading, about 52 KB gz versus 110 KB for `module.no-external`), only from `apps/web/src/lib/analytics/posthog-client.ts`, only through a dynamic `import()` after consent (ESLint `no-restricted-imports`; `scripts/check-lazy-vendors.mjs` fails the web and SPA builds if a posthog-js or rrweb marker reaches a first-render chunk). The Android app never loads it unless the `replay_android` flag is on (the ~4 KB gz lite transport in `@ocopus/client-core/product-analytics` sends instead). Off while `PUBLIC_POSTHOG_KEY` is empty. Its optional `react` peer resolves to the copy already in the graph and is never imported.
- When bumping it, re-check against the installed `@posthog/types` `posthog-config.d.ts` that the options `posthog-client.ts` passes still exist (`advanced_disable_flags`, `disable_external_dependency_loading`, `autocapture`, `rageclick`, `capture_dead_clicks`, `enable_heatmaps`/`capture_heatmaps`, `capture_pageview`, `capture_pageleave`, `disable_surveys`, `disable_product_tours`, `disable_conversations`, `disable_web_experiments`, `capture_performance`, `capture_exceptions`, `disable_session_recording`, `mask_personal_data_properties`, `custom_personal_data_properties`, `before_send`, `bootstrap`, `person_profiles`, `persistence`, `save_referrer`, `save_campaign_params`), that `reset()` still clears the stored consent (so `optOut` resets first), and run `src/lib/analytics/posthog-client.test.ts`, which drives the real bundle in jsdom (no `/flags` or config request, nothing automatic, only sanitized catalog events).

## Security overrides

Pinned in `pnpm-workspace.yaml` under `overrides`. Each one exists only
because no direct upgrade fixes the advisory: the parent is already on its
latest version and still pulls the vulnerable release. Drop an override once
its parent ships the fix.

| Override | Pulled in by | Advisories |
|---|---|---|
| `@hey-api/json-schema-ref-parser>js-yaml` → 4.3.2 | `@hey-api/openapi-ts` 0.99 (packages/validation, dev) | GHSA-52cp-r559-cp3m, GHSA-5p4m-2wfm-xmqj, GHSA-2883-xcg3-v3hh (high, YAML CPU DoS) |
| `@prisma/config>deepmerge-ts` → 8.0.2 | `prisma` 7.10 | GHSA-ggr8-5vv4-36mx (high, stack exhaustion on recursive graphs) |
| `prisma>mysql2` → 3.24.5 | `prisma` 7.10 (exact pin 3.15.3; we use PostgreSQL) | GHSA-3f6p-5ww8-9rcr (high), GHSA-rgwj-5xj2-c3m3 (moderate) |
| `@prisma/generator-helper>cross-spawn` → 7.0.6 | `prisma-dbml-generator` 0.12 (dev, unmaintained) | GHSA-3xgq-45jj-v275 (high, ReDoS) |
| `@prisma/internals>tmp` → 0.2.7 | `prisma-dbml-generator` 0.12 | GHSA-ph9p-34f9-6g65 (high), GHSA-52f5-9888-hmc6 (low) |
| `uuid@<11.1.1` → 11.1.1 | `exceljs` 4.4 (uuid 8), `gaxios` 6 via `firebase-admin` 14 (uuid 9), `prisma-dbml-generator` (uuid 3/9) | GHSA-w5hq-g745-h8pq (moderate, v3/v5/v6 buffer bounds) |
| `@sveltejs/kit>cookie` → 0.7.2 | `@sveltejs/kit` 2.x (apps/web; also an optional peer of `better-auth`), which still ranges `cookie@^0.6` | GHSA-pxg6-pf52-xh8x (low, out-of-bounds characters in cookie name/path/domain) |
| `tsup>esbuild` → 0.28.2 | `tsup` 8.5 (packages, dev) | GHSA-g7r4-m6w7-qqqr (low, Windows dev-server file read) |

The other entries under `overrides` are not security fixes: the
`@nestjs/core`/`@nestjs/common` pins keep one Nest core in the graph, and
`socket.io` keeps the exact copy `@nestjs/platform-socket.io` pins in step
with the app's.

## Known advisories with no fix

| Package | Advisory | Path | Why it stays |
|---|---|---|---|
| `braces` 3.0.3 | GHSA-vfj7-8cjw-p6xm (high) | `prisma-dbml-generator` → `@prisma/internals` → globby → micromatch | No patched release exists. Dev-only (runs during `prisma generate`), never on untrusted input. |
| `sprintf-js` 1.0.3 | GHSA-hp3w-g68c-fv3c (moderate) | `jest` → babel-plugin-istanbul → js-yaml 3 → argparse | No patched release exists. Test-only. |

`prisma-dbml-generator` is unmaintained (last release February 2024, pinned
to Prisma 5 internals) but still generates `prisma/dbml/schema.dbml` on
Prisma 7. Removing it would clear the `braces` path; it was kept because the
DBML schema is used as documentation.

## Held back on purpose

| Package | On | Latest | Why |
|---|---|---|---|
| `typescript` | 6.0 | 7.0 | TypeScript 7 (native) ships no compiler API (`require('typescript')` only exposes the version). The Nest CLI type-checker and swagger plugin, tsup's declaration build, typescript-eslint (`<6.1`), ts-morph and `astro check` all need it. |
| `@swc/core` | 1.15 (`~1.15.47`) | 1.16 | 1.16's compressed native-addon carrier refuses to load when its cache directory's ACL grants other principals write access, the default on Windows data drives, and every Jest run fails with "Failed to load native binding". Revisit when SWC relaxes that check. |
| `@types/node` | 24 | 26 | Matches the Node 24 runtime (`.nvmrc`, `engines`), so newer-Node APIs don't type-check. |
| `graphql` | 16 | 17 | Only present for `@thallesp/nestjs-better-auth`, whose peer range is `graphql@^16`. |
| `@sveltejs/kit` / `@sveltejs/adapter-node` | 2.x / 5.x | 3.x / 6.x | Staying on SvelteKit 2 by decision for the web rebuild; adapter-node 6 targets Kit 3. |
| `@tanstack/table-core` | 8.21 | 9.x | `packages/ui` wraps it in a small runes `createTable` (the shadcn-svelte data-table approach), which is built on the v8 `createTable`/options API. v9 replaces it with per-feature composition (`constructTable`, `tableFeatures`); moving is a rewrite of the helper, not a version bump. |
| `prisma` (as `@prisma/prisma7`) | 7.10 | 8.0.0-rc | The `latest` tag on the CLI points at a release candidate. The CLI is installed as `@prisma/prisma7` (binary `prisma7`, config `prisma7.config.ts`), the official side-by-side alias, so a v8 install can never take over `prisma`. |

## Configuration that the upgrades required

- **Prisma 7** connects through `@prisma/adapter-pg`. Pool size and wait
  time are pg pool options (`src/lib/db/pg-pool.ts`, built into a `pg.Pool`
  that `PrismaService` hands the adapter), not URL parameters. pg validates TLS certificates: a `DATABASE_URL` with
  `sslmode=require` against a self-signed certificate fails where Prisma 6
  connected. Prisma no longer loads `.env`; the seed scripts call
  `dotenv.config()`. The generator is still `prisma-client-js`; moving to
  `prisma-client` (generated source in the repo) is a separate change.
- **Nest CLI 12** passes `tsconfig.build.json`'s `exclude` to SWC as its
  ignore list. That would drop `src/metadata.ts` (excluded from type-checking
  on purpose) from `dist` and break `openapi:export`, so `nest-cli.json`
  gives SWC its own ignore list (`builder.options.ignore`, spec files only).
- **TypeScript 6** changed defaults, so `apps/api/tsconfig.json` states what
  it relied on: `strict: false`, `types: ["node", "jest"]`,
  `moduleResolution: "node10"` (deprecated, hence `ignoreDeprecations: "6.0"`)
  and `paths` instead of `baseUrl`. `bundler`/`node16` resolution reads the
  ESM typings of dual packages and splits `dodopayments` and `keyv` into two
  incompatible types; fix those before moving off `node10` (TypeScript 7
  removes it). tsup's declaration build injects `baseUrl`, so the packages'
  tsup configs pass `ignoreDeprecations: "6.0"` to it.
- **@nestjs/terminus 12** reports unhealthy indicators by returning `down()`
  rather than throwing; see `modules/health`.
- **ioredis 6** speaks RESP3 by default (BullMQ, the Socket.IO Redis
  adapter, the locks and the throttler storage were smoke-tested on it).
