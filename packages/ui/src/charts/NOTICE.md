# EvilCharts SV attribution and licence notice

EvilCharts SV is a Svelte 5 port of EvilCharts:
https://github.com/legions-developer/evilcharts.

The Svelte port was created by miel: https://github.com/mielsense.

The optional ordered-dither renderer is an independent implementation inspired by Dither Kit:
https://github.com/Boring-Software-Inc/dither-kit. No Dither Kit source is redistributed.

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

---

## Vendored source

`evilcharts/` holds the EvilCharts SV registry items, installed as source the
way the shadcn-svelte CLI would (`https://charts.miel.my/r/<item>.json`),
retrieved 2026-10-09: `layerchart-bar-chart` and its registry dependencies
`layerchart-chart`, `layerchart-tooltip`, `layerchart-legend`,
`layerchart-brush`, `layerchart-background`, `layerchart-dither` and
`evilcharts-notice` (kept as `evilcharts/UPSTREAM-NOTICE.md`). The registry
does not publish a commit; the retrieval date pins it. npm dependencies:
`layerchart` ^2.6, `@humanspeak/svelte-motion` ^0.9.4, `d3-shape` ^3.2.

Our edits (keep this list current when re-vendoring):

- Import paths: `$lib/components/evilcharts/…` → relative paths, `$lib/utils.js`
  → `src/utils`.
- Strict index access (`noUncheckedIndexedAccess` in `apps/web`): null-safe
  reads in `ui/layerchart-chart/ticks.ts`, `ui/layerchart-chart/colors.ts`,
  `ui/layerchart-dither/bayer.ts` and `ui/layerchart-dither/paint.ts`. No
  behaviour change.

Our wrappers (`BarChart`, `BarList`, `StackedBar`) feed it `var(--chart-n)` /
status tokens only, never hex, and give every chart a text equivalent.
