# Chart engine and style notices

Our charts (`BarChart`, `ComparisonBars`, `TrendChart`, and any bespoke chart
through the public `EChart`) are drawn by **Apache ECharts** through one host,
`engine/EChart.svelte`, in the visual language of **EvilCharts SV**.
`Sparkline`, `StackedBar`, `BarList` and `Heatmap` are plain markup in the
same style, with no engine. Every ECharts type may be used, pies, donuts and
gauges included (charts v2, 2026-10-26), within the rules in GUIDE.md.

## Apache ECharts

https://echarts.apache.org, npm `echarts` ^6.1 (and its renderer `zrender`,
BSD-3-Clause), an unmodified dependency of `@ocopus/ui`.

Copyright 2017-2025 The Apache Software Foundation.

Licensed under the Apache License, Version 2.0:
http://www.apache.org/licenses/LICENSE-2.0. The package carries its own
`LICENSE` and `NOTICE` files, which apply to it unchanged.

How we use it: `echarts/core` tree-shaking, split into lazily imported
chunks. `engine/runtime.ts` registers the core (the canvas renderer, the
grid, the tooltip with its axis pointer, aria); each family of series and
components is a part under `engine/parts/` (`cartesian`: bar and line;
`radial`, `hierarchy`, `flow`, `geo`, … see `engine/chart-parts.ts`), and
`EChart.svelte` imports the core and the parts a chart names, so a route
downloads only the engine pieces it draws, and nothing without a chart.

## EvilCharts SV (style)

EvilCharts SV is a Svelte 5 port of EvilCharts:
https://github.com/legions-developer/evilcharts.

The Svelte port was created by miel: https://github.com/mielsense.

Its registry items (`layerchart-bar-chart`, `layerchart-area-chart` and their
dependencies, LayerChart provider) were vendored here as `evilcharts/` from
2026-10-09 (retrieved from `https://charts.miel.my/r/<item>.json`) until
2026-10-16, when ECharts replaced them as the engine: on a budget Android
tablet one LayerChart bar chart cost 2-3 s of main thread. No EvilCharts
source ships now. What is derived from it, in `engine/theme.ts` and the chart
components, is the visual language: series in `chart-*` / status tokens, the
ghost and pending series hatched in their own tone (5 px stripes at −45° on a
30 % fill for bars; the area chart's faint 20° bands), 3-4 px bar radius, the
dashed `border`-at-50 % value grid, axes with no rule or tick marks and
`text-xs` muted labels, the line's 10 %-to-transparent area fade, and the
tooltip card (label, swatch rows, monospace values).

Copyright (c) 2026 Gurbinder
Copyright (c) 2026 miel and EvilCharts Svelte contributors

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction,
including without limitation the rights to use, copy, modify, merge, publish, distribute,
sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or
substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT
OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Our rules

Every chart is fed `var(--chart-n)` / status tokens only, never hex (the
engine resolves them from computed CSS, and again when the theme changes),
draws inside an `aria-hidden` box, and has a text equivalent (a visually
hidden table or list) plus, for the trend and comparison charts, a keyboard
read-out. Tooltips show the caller's preformatted values, never raw floats.
Animation is a 400 ms grow-in, off under `prefers-reduced-motion`.

## Map data (VIZ-6)

The maps' boundaries (`geo/data/*.json`) are not code and are not bundled in
any chunk: they are static assets fetched when a map mounts.

- **India** (states, union territories, districts, and India in the world
  map): the Survey of India's administrative boundaries, republished with
  LGD codes by the DataMeet community (ramSeraph/indian_admin_boundaries,
  `SOI_States` / `SOI_Districts`, 2023-12-11), CC0 1.0, credit requested to
  DataMeet and the Survey of India.
- **Other countries**: Natural Earth 1:10m Admin 0, India's point of view
  (v5.1.1), public domain.

Every map shows "Boundaries: Survey of India". Sources, licences and the
boundary checks: `docs/legal/india-map-boundary.md`; the build:
`scripts/build-geo.mjs`; the guard test: `test/geo-boundary.test.ts`.
