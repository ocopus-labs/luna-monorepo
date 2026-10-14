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

## Comfortaa typeface (the Luna wordmark)

- **What:** the Luna wordmark (`packages/brand/assets/wordmark.svg` and the lockups) is "luna" set in Comfortaa Bold and converted to outlines by `packages/brand/scripts/build-assets.mjs`; no font ships at runtime. The source font is `packages/brand/assets/fonts/comfortaa-latin-700-normal.woff` (from `@fontsource/comfortaa`).
- **Author:** Johan Aakerlund and the Comfortaa Project Authors.
- **License:** [SIL Open Font License 1.1](https://openfontlicense.org/), full text in `packages/brand/assets/fonts/OFL.txt`.
- **Where we credit it:** this file and the in-app credits page (`/credits`).

## EvilCharts SV (charts)

- **What:** the bar-chart components vendored into `packages/ui/src/charts/evilcharts` (bar chart, chart container, tooltip, legend, brush, background, dither), the Svelte 5 port of [EvilCharts](https://github.com/legions-developer/evilcharts) by [miel](https://github.com/mielsense) ([evilcharts-sv](https://github.com/mielsense/evilcharts-sv)). Drawn with [LayerChart](https://github.com/techniq/layerchart) (MIT), an npm dependency of `@ocopus/ui`.
- **License:** MIT. The full notice is `packages/ui/src/charts/NOTICE.md` (and the upstream copy `packages/ui/src/charts/evilcharts/UPSTREAM-NOTICE.md`).
- **Where we credit it:** this file, `docs/DEPENDENCIES.md`, and the in-app credits page (`/credits`).

## Sunmi printer library (Android app)

- **What:** `com.sunmi:printerlibrary` 1.0.24, the AIDL client the Android staff app uses to reach the printer built into Sunmi terminals (`packages/capacitor-print`, NAT-05). Linked into the APK; only bound on a device that has Sunmi's print service.
- **Author:** SUNMI.
- **License:** [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).
