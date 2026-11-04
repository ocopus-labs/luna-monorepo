# Third-party notices

Assets bundled into the apps that carry attribution requirements.

## Solar icon set

- **What:** the icons in the web app (`packages/ui/src/icons`, generated from `@iconify-json/solar`), and four of the same glyphs copied into the marketing site (`apps/marketing/src/content/icons.json`).
- **Author:** 480 Design ([Solar on Figma Community](https://www.figma.com/community/file/1166831539721848736)), packaged by [Iconify](https://iconify.design/).
- **License:** [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/). Commercial use is allowed with attribution. The icons are used as published, apart from colour (`currentColor`) and size.
- **Where we credit it:** this file, `docs/DEPENDENCIES.md`, the in-app credits page (`/credits`) and the marketing site footer.

## Inter typeface

- **What:** the UI font (`@fontsource-variable/inter`), and the marketing site font: a Latin + ₹ subset of the variable `Inter[opsz,wght].ttf` from google/fonts, self-hosted in `apps/marketing/public/fonts` (`apps/marketing/scripts/subset-fonts.mjs`).
- **Author:** Rasmus Andersson.
- **License:** [SIL Open Font License 1.1](https://openfontlicense.org/).

## Noto Sans Devanagari typeface

- **What:** the Hindi and Marathi UI font: the variable weight axis, devanagari subset only, from `@fontsource-variable/noto-sans-devanagari` (`apps/web/src/lib/i18n/devanagari.css`).
- **Author:** the Noto Project Authors (Google).
- **License:** [SIL Open Font License 1.1](https://openfontlicense.org/).

## Guest page heading fonts: Fraunces, Nunito, Outfit

- **What:** the three optional heading fonts a business can pick for its guest pages (guest-customization-plan §4.6): the Latin variable weight axis only, from `@fontsource-variable/fraunces`, `@fontsource-variable/nunito` and `@fontsource-variable/outfit` (`apps/web/src/lib/store/guest-fonts.css`). Each downloads only on the guest pages of a business that picked it.
- **Authors:** Fraunces: Undercase Type (Phaedra Charles, Flavia Zimbardi); Nunito: Vernon Adams, Jacques Le Bailly, Manvel Shmavonyan; Outfit: Rodrigo Fuenzalida.
- **License:** [SIL Open Font License 1.1](https://openfontlicense.org/).

## Simple Icons (brand marks)

- **What:** the monochrome Instagram, Facebook, WhatsApp, Google, X and YouTube marks next to a business's social links on its guest pages (`packages/ui/src/icons/brand-icons.svg`, generated from `@iconify-json/simple-icons`).
- **License:** [CC0 1.0](https://github.com/simple-icons/simple-icons/blob/develop/LICENSE.md). The marks themselves are trademarks of their owners; they are used only to label links to those services, in one colour, as their brand guidelines allow.

## Comfortaa typeface (the Luna wordmark)

- **What:** the Luna wordmark (`packages/brand/assets/wordmark.svg` and the lockups) is "luna" set in Comfortaa Bold and converted to outlines by `packages/brand/scripts/build-assets.mjs`; no font ships at runtime. The source font is `packages/brand/assets/fonts/comfortaa-latin-700-normal.woff` (from `@fontsource/comfortaa`).
- **Author:** Johan Aakerlund and the Comfortaa Project Authors.
- **License:** [SIL Open Font License 1.1](https://openfontlicense.org/), full text in `packages/brand/assets/fonts/OFL.txt`.
- **Where we credit it:** this file and the in-app credits page (`/credits`).

## Apache ECharts (chart engine)

- **What:** [Apache ECharts](https://echarts.apache.org) 6 and its renderer [ZRender](https://github.com/ecomfe/zrender), the npm dependency `echarts` of `@ocopus/ui`. It draws the charts in `packages/ui/src/charts` (bar, trend and comparison charts) on canvas, tree-shaken to the bar and line charts, the grid, the tooltip and the canvas renderer (`packages/ui/src/charts/engine/runtime.ts`), and loaded as its own chunk only where a chart is drawn.
- **Author:** The Apache Software Foundation.
- **License:** [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0). The licence and `NOTICE` ship in the package (`node_modules/echarts/LICENSE`, `NOTICE`); ZRender is BSD-3-Clause. Neither is modified.
- **Where we credit it:** this file, `packages/ui/src/charts/NOTICE.md`, `docs/DEPENDENCIES.md`, and the in-app credits page (`/credits`).

## EvilCharts SV (chart style)

- **What:** the look of our charts (token colours, the hatched ghost and pending series, rounded bars, dashed half-strength grid, rule-less axes, the tooltip card) is derived from the Svelte 5 port of [EvilCharts](https://github.com/legions-developer/evilcharts) by [miel](https://github.com/mielsense) ([evilcharts-sv](https://github.com/mielsense/evilcharts-sv)). Its components were vendored into `packages/ui/src/charts/evilcharts` from 2026-10-09 to 2026-10-16; they were replaced by the ECharts engine above and no EvilCharts source ships now. The style derived from it lives in `packages/ui/src/charts/engine/theme.ts`.
- **License:** MIT. The full notice is `packages/ui/src/charts/NOTICE.md`.
- **Where we credit it:** this file, `docs/DEPENDENCIES.md`, and the in-app credits page (`/credits`).

## Map data: Survey of India boundaries (via DataMeet) and Natural Earth

- **What:** the boundary assets of the VIZ-6 maps, `packages/ui/src/charts/geo/data/` (`india-states.json`, `india-districts.json`, `world.json`), simplified by `packages/ui/scripts/build-geo.mjs`:
  - India's states, union territories and districts, and India's outline everywhere (the world map included), are the **Survey of India**'s administrative boundary data (Online Maps Portal, onlinemaps.surveyofindia.gov.in, Digital Products), as republished with LGD codes by the **DataMeet** community in [ramSeraph/indian_admin_boundaries](https://github.com/ramSeraph/indian_admin_boundaries) (releases `states` and `districts`, `SOI_States`, `SOI_Districts`, 2023-12-11);
  - the other countries of the world map are **Natural Earth** 1:10m Admin 0 Countries, India's point of view (`ne_10m_admin_0_countries_ind`, v5.1.1), cut back to the Survey of India outline.
- **Licences:** DataMeet's republication is **CC0 1.0** ([DATA_LICENSE](https://github.com/ramSeraph/indianopenmaps/blob/main/DATA_LICENSE.md)), with a request to credit DataMeet and the government source; the Survey of India's own terms for its political-boundary data are set by the 2021 Guidelines on geospatial data, para xiii (SoI boundary data "shall be made easily downloadable for free and their digital display and printing shall be permissible"). Natural Earth is **public domain** ([terms](https://www.naturalearthdata.com/about/terms-of-use/)).
- **Attribution:** "Boundaries: Survey of India" under every map (and "Natural Earth (other countries)" on the world map). Data collated by the DataMeet community (https://datameet.org). Made with Natural Earth.
- **Where we credit it:** this file, `packages/ui/src/charts/NOTICE.md`, every map's source line, and the in-app credits page (`/credits`). Sources and how the boundary was checked: `docs/legal/india-map-boundary.md`.

## Mapbox GL JS and Mapbox maps (MAP-1)

- **What:** [Mapbox GL JS](https://github.com/mapbox/mapbox-gl-js) 3.34 (`mapbox-gl`, a dependency of `@ocopus/ui`), loaded as its own lazy chunk by `packages/ui/src/maps` only when a map is about to draw, and the Mapbox services it calls (styles and vector tiles, Static Images for previews, raster tiles for the maps still on Leaflet) when `PUBLIC_MAPBOX_TOKEN` is set. Every live map uses the `IN` worldview (`docs/legal/india-map-boundary.md`).
- **Author:** Mapbox, Inc.
- **License:** **proprietary, not open source**: GL JS v2+ is under the [Mapbox Web SDK Terms of Service](https://www.mapbox.com/legal/tos) (`node_modules/mapbox-gl/LICENSE.txt`), usable only with a Mapbox account and token; bundled third-party code inside it is listed in that file. Map data © Mapbox © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL). The Mapbox logo and attribution control stay visible on every map, as the terms require.
- **Where we credit it:** this file, `docs/DEPENDENCIES.md`, the attribution on every map, and the in-app credits page (`/credits`). Mapbox is also a sub-processor (`SUBPROCESSORS` in `@ocopus/domain`, the `/subprocessors` page).

## Sunmi printer library (Android app)

- **What:** `com.sunmi:printerlibrary` 1.0.24, the AIDL client the Android staff app uses to reach the printer built into Sunmi terminals (`packages/capacitor-print`, NAT-05). Linked into the APK; only bound on a device that has Sunmi's print service.
- **Author:** SUNMI.
- **License:** [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).

## PostHog JavaScript SDK (posthog-js)

- **What:** the product analytics SDK in the staff web app, PWA and Windows app (`posthog-js/dist/module.slim.no-external`, loaded only after the person's analytics consent; the Android app loads it only when the `replay_android` flag is on). The bundle inlines `@posthog/core`, `@posthog/browser-common`, `@posthog/types` (PostHog, MIT) and `fflate` (Arjun Barrett, MIT).
- **Author:** PostHog Inc. (Hiberly, Inc.); portions derived from Mixpanel, Inc.'s library.
- **License:** Apache License 2.0 for PostHog's code (with Mixpanel's copyright notice kept in its `LICENSE`), MIT for the bundled packages: [posthog-js LICENSE](https://github.com/PostHog/posthog-js/blob/main/LICENSE).

## zxing-wasm and zxing-cpp (camera barcode scanning)

- **What:** the camera scan on the till (RX-19) decodes barcodes and QR codes with [zxing-wasm](https://github.com/Sec-ant/zxing-wasm) (the npm dependency `zxing-wasm` of `apps/web`), a WebAssembly build of [zxing-cpp](https://github.com/zxing-cpp/zxing-cpp). It loads only when a cashier taps the camera button on a browser without a native barcode detector, as its own chunk and wasm file served from our origin. Frames are decoded on the device; nothing is sent anywhere.
- **Authors:** Ze-Zheng Wu (zxing-wasm); Axel Waggershauser and the zxing-cpp contributors (zxing-cpp, a C++ port of ZXing by the ZXing authors).
- **License:** zxing-wasm: MIT. zxing-cpp: [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0). Neither is modified.
- **Where we credit it:** this file, `docs/DEPENDENCIES.md` and the in-app credits page (`/credits`).

## Open Food Facts, Open Beauty Facts, Open Products Facts (product details on scan)

- **What:** when a new product is started from a scanned barcode, the API asks these public databases for its name, brand, size, category and photo (`apps/api/src/modules/product-suggestion`). Only the barcode is sent. Nothing is bundled; a photo the person keeps is copied into our storage and its credit saved on the item (`catalog_items.image_credit`).
- **Author:** the Open Food Facts contributors (Open Food Facts, a French non-profit).
- **License:** the database under the [Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/), product photos under [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/).
- **Where we credit it:** this file, the in-app credits page (`/credits`), "Suggested from Open Food Facts" in the item editor and "Photo: Open Food Facts contributors, CC BY-SA" under a copied photo.
