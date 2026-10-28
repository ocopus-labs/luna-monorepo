# Which chart

A short guide to picking a chart from `@ocopus/ui/charts`. VIZ-1 set out the
engine and the rules; VIZ-2 adds the cartesian catalog (below). Each later PR
(VIZ-3 to VIZ-6) fills in its own rows and links a Storybook story, and VIZ-7
finishes the guide with a Storybook docs page.
Plan: `tmp-inv/charts-plan.md`. Visual rules: `docs/frontend/design/archetypes.md` §1.

## Start from the question

| The question                             | Use                                                         | Not                                                     |
| ---------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------- |
| How did one figure move over time?       | `TrendChart` (line + soft area; ghost = last period)        | a gauge, a pie                                          |
| How did a few figures move (outlets)?    | `LineChart` (one line per series, at most 4)                | 12 lines: rank them instead                             |
| What a total is made of, over time       | `AreaChart` (`stacked`; `percent` for the mix)              | overlapping fills for parts of a total                  |
| A figure against its average or target   | `ComboChart` (bars + line on one axis), or `marks`          | a second y-axis for a different measure                 |
| From one figure to another, step by step | `WaterfallChart` (gross → net, opening → closing cash)      | a stacked bar                                           |
| How wide the spread is per period        | `RangeChart` (`band`, or `bars` per category)               | an average alone                                        |
| Is there a relation between two figures  | `ScatterChart` (bubbles with `size`)                        | two line charts side by side                            |
| Above or below zero (variance, ±)        | `BarChart diverging`                                        | red and green bars without a zero line                  |
| This period vs the last, per bucket      | `ComparisonBars` (ghost bar hatched beside today)           | two colours                                             |
| A few series per category (months)       | `BarChart` (`stacked` for parts of a total)                 | a line for unordered categories                         |
| Ranking: which items, which staff        | `BarList` (markup)                                          | a pie with 12 slices                                    |
| Parts of one total, at most 6 parts      | `StackedBar` (markup), or a donut (VIZ-3)                   | a pie with more than 6 slices: the rest go into "Other" |
| One figure against a target              | a gauge, progress ring or bullet (VIZ-3)                    | a gauge for a trend or a comparison                     |
| When in the week or day                  | `Heatmap` (markup, weekday × hour)                          | a 3-D anything                                          |
| Flows between states (channel → payment) | Sankey (VIZ-4)                                              | a pie per state                                         |
| A figure per place                       | Choropleth or point map (VIZ-6, Survey of India boundaries) | a bar chart per state when location matters             |
| Distribution and spread                  | `RangeChart`, `ScatterChart`, box plot (VIZ-5)              | averages alone                                          |

_VIZ-3 to VIZ-6 fill in the remaining rows: funnel, treemap, sunburst, waffle,
radar, radial bar, network, chord, tree, stream, calendar, Gantt, parallel,
scatter matrix, candlestick, pictorial bar, the spark variants._

## Rules every chart keeps

- **Tokens only.** Series use `chart-1..8` or a status token (`chartToneVar`,
  `toneFill`). Ramps are one tone at stepped alpha (`sequential`) or
  `destructive` ↔ a tone (`diverging`). Never hex, never a rainbow.
- **Hatching means "not yet / comparison"**: pending money, the open hour,
  last week's ghost (`t.hatch`). Don't use it to decorate or for "Other".
- **Lime marks only what matters.** Lime or warning _text_ on a canvas uses
  `toneText` (`primary-ink`, `warning-ink`).
- **Gaps, not borders**: adjacent slices, tiles and nodes are separated by 1 px
  of the page colour (`gapBorder`).
- **Every chart has a text equivalent** (a visually hidden table or list), an
  `aria-hidden` canvas box, and, for trends and comparisons, a keyboard read-out.
- **Callers pass preformatted strings** for the tooltip and the table. A chart
  never sums money across currencies.
- **Pies and donuts**: at most 6 slices, the rest bucketed into "Other". Gauges
  show one KPI against a target, never a change over time.
- **Motion**: a 400 ms grow-in, off under `prefers-reduced-motion`.

## The cartesian catalog (VIZ-2)

Stories: _Charts/Cartesian_ (every component, light and dark, in the visual
baselines). Every one of them:

- takes **preformatted strings** (`display`) for the tooltip, the read-out and
  the table, and the server figures only to draw;
- takes a **`scale`** for its value axis: `{ kind: 'money', currency }` in the
  outlet's own currency (never an assumed ₹; whole units below one lakh,
  compact from ₹1L: ₹1.5L, ₹2.4Cr; AED 150K), `{ kind: 'count' }` (whole
  ticks, `minInterval: 1`), `{ kind: 'percent' }` or
  `{ kind: 'number', format }`;
- has the page parts' **states**: `loading` (a skeleton the chart's height,
  `aria-busy`), `error` (`{ message, onRetry }`: `ErrorState` with Retry),
  and empty data (one quiet sentence, `emptyText`);
- is **accessible**: `label` (the name) and `description` (one sentence), the
  canvas `aria-hidden`, a visually hidden table, and a keyboard read-out (one
  tab stop; ←/→/Home/End read each category; nothing needs hover);
- works on a **tablet**: a tap shows the tooltip; `zoom` pans with a drag but
  never traps the page scroll (wheel zoom needs Ctrl);
- marks **"not yet"** by hatching: `pending` series and `forecast` rows (lines
  go dashed over a hatched fill, stacked areas get a hatched "Forecast" band,
  bars are hatched).

| Component        | Use it for                                                       | Key props                                                                              | Parts                                                     |
| ---------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `LineChart`      | a few figures over time (sales per outlet, covers per hour)      | `series`, `curve` (`smooth` / `linear` / `step`), `fill`, `marks`, `zoom`              | `cartesian` (+ `markers` with `marks`, `zoom` with zoom)  |
| `AreaChart`      | the parts of a total over time; the mix as 100 %                 | `stack` (`stacked` / `percent` / `none`), `curve`, `marks`, `zoom`                     | `cartesian` (+ `markers` for marks or a stacked forecast) |
| `BarChart`       | figures per category (extended; no breaking change)              | `stacked`, `percent`, `horizontal`, `diverging`, `marks`, `zoom`, `scale`              | `cartesian` (+ `markers`, `zoom`)                         |
| `ComboChart`     | bars read against a line in the **same unit** (7-day average)    | `bars`, `lines`, `stacked`, `marks`, `zoom`                                            | `cartesian` (+ `markers`, `zoom`)                         |
| `ScatterChart`   | two figures per item; `size` makes it a bubble chart (area-true) | `points`, `groups`, `xLabel`/`yLabel`/`sizeLabel`, `xScale`/`yScale`, `marks` per axis | `scatter` only (+ `markers`, `zoom`)                      |
| `WaterfallChart` | how one figure becomes another (gross → net, the cash drawer)    | `steps` (signed `value`, `total`, `pending`, `runningDisplay`), `tones`, `orientation` | `cartesian` + `breaks` (+ `markers`)                      |
| `RangeChart`     | low to high per period, with a median line                       | `variant` (`band` / `bars`), `lowLabel`/`highLabel`/`midLabel`, `tone`                 | `cartesian` (+ `markers`)                                 |

Rules specific to the catalog:

- **One value axis.** `ComboChart` never draws a second y-axis: two measures
  of a different scale (orders and sales) are two charts, side by side.
- **At most 4 lines**, tones in a fixed order (never cycled); more series are
  a ranking (`BarChart horizontal`, `BarList`) or small multiples.
- **Waterfall colours** are the two poles plus the answer: increases a chart
  tone, decreases `destructive`, totals lime. The table and read-out say
  "Increase", "Decrease" or "Total", so colour is never the only signal; a
  hatched (pending) step has its own "Pending" legend entry.
- **Waterfall: the steps set the scale, not the totals.** When every running
  figure sits in a band far above zero (the band is under 35 % of the top
  figure, `BREAK_RATIO`), the value axis is **cut** with a zigzag break from
  ₹0 to just under the band (the `breaks` part). The totals are drawn through
  the cut, so it is plain that the axis doesn't run from zero, and the steps
  get the height. A waterfall that crosses zero is never cut. Every step bar
  is at least 4 px tall (`MIN_BAR`) and carries its value label ("−₹62,400").
- **Every category is named.** No label is hidden because it collides
  (`hideOverlap` is off; `options/labels.ts`). Named categories (steps,
  outlets, stations) all show, wrapped by words onto two lines and cut with
  "…" only past that; the full name is in the tooltip and the table. A
  waterfall with too many steps for the width (under 44 px a step) turns
  horizontal (`orientation="auto"`). Ordered categories (days, hours) thin to
  a regular stride (every 2nd, 3rd …) so the axis can still be counted.
  `BarChart` treats its categories as `named` by default (pass
  `categories="ordered"` for dates); Line, Area and Combo default to
  `ordered`; `RangeChart` bars are named, its band ordered.
- **Diverging bars** grow from a drawn zero line; below zero is `destructive`.
- **Percent stacking** turns the caller's figures into shares per category
  (one currency only); the tooltip shows the caller's value and the share.
- **Counts never get fractional ticks**: pass `{ kind: 'count' }`. This also
  works on `ComparisonBars` (the store dashboard's hour chart uses it).
- **Large data**: lines over 500 points are sampled (`lttb`); a scatter over
  2,000 dots draws in one pass (`large`).

```svelte
<script lang="ts">
  import { ComboChart } from '@ocopus/ui/charts';
  import { cellMoneyText } from '@ocopus/ui';
  let { days, currency } = $props(); // server rows + business.currency
  const money = (v: number) => cellMoneyText(v, currency)?.short ?? '';
  const data = $derived(
    days.map((d) => ({
      id: d.date,
      label: d.short,
      longLabel: d.long,
      values: { net: d.net, avg: d.avg7 },
      display: { net: money(d.net), avg: money(d.avg7) },
    })),
  );
</script>

<ComboChart
  label="Net sales by day with the 7-day average"
  {data}
  bars={[{ key: 'net', label: 'Net sales', tone: 1 }]}
  lines={[{ key: 'avg', label: '7-day average', tone: 3 }]}
  scale={{ kind: 'money', currency }}
/>
```

## Pay only for what you draw (engine parts)

`EChart` loads the core (canvas, grid, tooltip, axis pointer, aria) plus the
`parts` you name. Every part is its own lazy chunk:

| Part                          | Draws                                                       |
| ----------------------------- | ----------------------------------------------------------- |
| `cartesian`                   | bar, line                                                   |
| `scatter`                     | scatter, effectScatter                                      |
| `stats`                       | boxplot, candlestick, pictorialBar                          |
| `heatmap` · `visualMap`       | engine heatmap + visual map · the visual map alone          |
| `custom`                      | the custom series (waffle, Gantt)                           |
| `markers` · `legend` · `zoom` | markLine/Point/Area · the ECharts legend · dataZoom + brush |
| `breaks`                      | axis breaks (a cut value axis, the waterfall)               |
| `radial`                      | pie, donut, rose, gauge, funnel, radar, polar               |
| `hierarchy`                   | treemap, sunburst, tree                                     |
| `flow`                        | sankey, graph, chord, themeRiver                            |
| `time`                        | calendar, matrix, timeline                                  |
| `multi`                       | parallel                                                    |
| `geo`                         | geo, map, lines (GeoJSON fetched, never bundled)            |

A bespoke chart (the escape hatch):

```svelte
<script lang="ts">
  import { EChart, chartParts, markLineStyle, type ChartTheme } from '@ocopus/ui/charts';
  const parts = [chartParts.cartesian, chartParts.markers];
  function option(t: ChartTheme) {
    /* build from the theme helpers; see engine/EChart.stories.svelte */
  }
</script>

<div aria-hidden="true"><EChart {parts} {option} class="h-56 w-full" /></div>
<!-- plus the text equivalent -->
```

Option builders for the catalog components are pure functions in `options/`,
with assertions in `test/chart-options.test.ts` (VIZ-1) and
`test/chart-options-cartesian.test.ts` (VIZ-2); the components' states, tables
and read-outs are tested in `test/charts-cartesian.test.ts`. A catalog
component computes its parts with `partsFor(base, { markers, zoom })`, so the
opt-in parts load only when its props use them.
