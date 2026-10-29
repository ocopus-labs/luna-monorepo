# Which chart

A short guide to picking a chart from `@ocopus/ui/charts`. VIZ-1 set out the
engine and the rules; VIZ-2 adds the cartesian catalog, VIZ-3 the part-of-whole,
radial and KPI charts, VIZ-4 the flows, relations and hierarchies, VIZ-5 the
time, multivariate and stats charts, VIZ-6 the maps (below), and VIZ-7
finishes the guide with a Storybook docs page.
Plan: `tmp-inv/charts-plan.md`. Visual rules: `docs/frontend/design/archetypes.md` §1.

## Start from the question

| The question                              | Use                                                        | Not                                                     |
| ----------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------- |
| How did one figure move over time?        | `TrendChart` (line + soft area; ghost = last period)       | a gauge, a pie                                          |
| How did a few figures move (outlets)?     | `LineChart` (one line per series, at most 4)               | 12 lines: rank them instead                             |
| What a total is made of, over time        | `AreaChart` (`stacked`; `percent` for the mix)             | overlapping fills for parts of a total                  |
| A figure against its average or target    | `ComboChart` (bars + line on one axis), or `marks`         | a second y-axis for a different measure                 |
| From one figure to another, step by step  | `WaterfallChart` (gross → net, opening → closing cash)     | a stacked bar                                           |
| How wide the spread is per period         | `RangeChart` (`band`, or `bars` per category)              | an average alone                                        |
| Is there a relation between two figures   | `ScatterChart` (bubbles with `size`)                       | two line charts side by side                            |
| Above or below zero (variance, ±)         | `BarChart diverging`                                       | red and green bars without a zero line                  |
| This period vs the last, per bucket       | `ComparisonBars` (ghost bar hatched beside today)          | two colours                                             |
| A few series per category (months)        | `BarChart` (`stacked` for parts of a total)                | a line for unordered categories                         |
| Ranking: which items, which staff         | `BarList` (markup)                                         | a pie with 12 slices                                    |
| Parts of one total, at most 6 parts       | `DonutChart` (total in the centre), `StackedBar` (markup)  | a pie with more than 6 slices: the rest go into "Other" |
| A share people can count (38 of 100)      | `WaffleChart` (a pending part hatched)                     | a pie of two slices                                     |
| Parts of a total in a Kpi tile            | `MiniDonut` (markup, 56 px), `MiniBar`                     | a full chart in a 240 px tile                           |
| Many parts (8 to 40) of one total         | `TreemapChart` (groups with `children`, tap to drill in)   | a donut of slivers                                      |
| Which group, and what inside it           | `SunburstChart` (two rings), or a grouped `TreemapChart`   | two pies                                                |
| Steps that narrow (views → paid)          | `FunnelChart` (conversion from the step before)            | a bar chart without the conversion                      |
| A figure around a cycle (hour of day)     | `RoseChart` (area-true petals, the peak in lime)           | a line chart that wraps midnight                        |
| One figure against a target               | `GaugeChart` (bands in words), `ProgressRing` (Kpi tiles)  | a gauge for a trend or a comparison                     |
| Many figures, each against its target     | `BulletChart` (one axis), `RadialBar` (at most 6)          | a row of gauges                                         |
| A profile across 3 to 8 measures          | `RadarChart` (1 to 3 profiles, each axis to its own top)   | 5 profiles on one radar: small multiples                |
| When in the week or day                   | `Heatmap` (markup, weekday × hour)                         | a 3-D anything                                          |
| Where it went (channel → payment mode)    | `SankeyChart` (12 nodes a column at most)                  | a pie per state                                         |
| What sits under what (menu, outlets)      | `TreeChart` (grows with the tree)                          | a treemap when size isn't the question                  |
| How a mix of 5–8 series shifts over time  | `StreamChart` (many periods; legend names each band)       | 8 overlapping lines, a stream of 2 series               |
| What goes with what (ordered together)    | `NetworkGraph` (only when a ranked list of pairs won't do) | a hairball of 100 nodes                                 |
| Two-way exchange between a few places     | `ChordChart`, rarely; usually a from × to `Heatmap`        | a chord of 15 places                                    |
| A figure per state, district or country   | `ChoroplethMap` (Survey of India boundaries, ranked list)  | a bar chart per state when location matters             |
| How much, where (outlets, customers)      | `PointMap` (area-true dots by city, clustered)             | a pin per customer (PII)                                |
| What moved from where to where            | `FlowMap` (DC → stores, HQ → outlets)                      | a sankey when the places' positions matter              |
| Distribution and spread                   | `BoxPlot` (bill size per outlet), `RangeChart`             | averages alone                                          |
| A figure per row × column (size × colour) | `MatrixHeatmap` (sell-through; diverging for variance)     | a table of 200 numbers, a rainbow                       |
| Which days were strong or quiet           | `CalendarHeatmap` (the outlet's own days)                  | a line of 365 points                                    |
| Who or what is busy when                  | `GanttChart` (shifts, chairs, alterations)                 | a table of start and end times                          |
| Who leads, and when that changed          | `TimelineChart` (top items, period by period)              | 12 lines tangled together                               |
| Many items across 3–7 measures            | `ParallelChart`; pair by pair `ScatterMatrix`              | a radar per item                                        |
| Open, high, low, close per period         | `Candlestick` (a raw material's price by week)             | a line that hides the swings                            |
| Small counts people count                 | `PictorialBar` (staff on the floor vs needed)              | symbols for money                                       |
| A trend inside a `Kpi` tile               | `SparkArea`, `SparkBar` (today hatched), `WinLoss`         | a full chart in a 240 px tile                           |

## Rules every chart keeps

- **Tokens only.** Series use `chart-1..8` or a status token (`chartToneVar`,
  `toneFill`). Ramps are one tone at stepped alpha (`sequential`) or
  `destructive` ↔ a tone (`diverging`). Never hex, never a rainbow.
- **Hatching means "not yet / comparison"**: pending money, the open hour,
  last week's ghost (`t.hatch`). Don't use it to decorate or for "Other"
  ("Other" is a quiet grey). Every hatched mark has a legend entry that says
  what it is.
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

## Part of a whole, radial and KPI (VIZ-3)

Stories: _Charts/Part of whole_ and _Charts/Radial and KPI_ (every component,
light and dark, with one slice, 20 slices, a zero total, figures below zero or
missing, long names, AED, and the states; all in the visual baselines). They
keep the VIZ-2 contract (preformatted strings, `scale` for the figures a chart
adds up itself, the states, `label` + `description`, the hidden table, the
arrow-key read-out, a tap for the tooltip) and add the part-of-whole rules:

- **Readable by construction** (the VIZ-2 waterfall lesson). Every slice,
  tile, step and ring is named: in a legend beside the chart (donut, pie,
  waffle, sunburst groups), inside its shape only when the shape is measured
  big enough (treemap tiles, sunburst outer slices), or beside it in markup
  (funnel steps, bullet rows, radial bar rings). Nothing is hidden by
  collision; long names wrap by words and are cut with "…" only past the room
  (the full name is in the tooltip and the table).
- **"Other"**: at most 6 slices (`max`), biggest first; the rest, and every
  slice under 3 % (`minShare`), go into one grey "Other" whose tooltip names
  its biggest items, whose legend says how many it holds, and whose items are
  each in the table ("Paneer, in Other"). A single leftover stays itself (the legend names it). The treemap folds by **measured size** instead: a tile too small for
  its name and figure at this box size joins "Other" and the map is laid out
  again (our own squarified layout, `options/treemap-layout.ts`).
- **Colour follows the item**: a part keeps the tone the caller gave it (or
  its place in the caller's list), never its rank, so a filter doesn't
  repaint the rest. Ordered steps (funnel) are one tone fading step by step.
- **Lime marks what matters**: the reached target (radial bar, bullet), the
  highlighted petal (rose), the gauge figure without bands. Status tones only
  for bands, always with their words in the legend and in the centre.
- **Invalid figures are said, not dropped**: a part below zero or without a
  figure is left out of the drawing and named in one visible line under the
  chart ("Not drawn (no figure, or below zero): Refunds"). A zero total is the
  empty state.
- **Shares add up to 100 %** (largest remainder); a sliver reads "<1%".

| Component       | Use it for                                                       | Not for                                                        | Key props                                                        | Parts                   |
| --------------- | ---------------------------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------- | ----------------------- |
| `DonutChart`    | parts of one total with the total in the centre (payment mix)    | close values, changes over time, more than 6 parts that matter | `data`, `max`, `minShare`, `scale`, `centerLabel`, `centerValue` | `radial`                |
| `PieChart`      | the same, when there is no total worth showing                   | anything a donut does better (most things)                     | as `DonutChart`                                                  | `radial`                |
| `WaffleChart`   | a share people can count (bills paid vs pending, 1 square = 1 %) | many parts; exact comparison                                   | as `DonutChart`, `pending` parts hatched, `unitText`             | `custom`                |
| `MiniDonut`     | a figure's parts in a `Kpi` tile (56 px ring + compact legend)   | a page-level chart                                             | `data`, `max` (4), `scale`                                       | none (SVG markup)       |
| `TreemapChart`  | many parts of one total (stock value by category → item)         | a few parts (donut), a ranking (`BarList`), negative figures   | `items` (+ `children`), `scale`, `tone`, `rootLabel`             | `custom`                |
| `SunburstChart` | which group and what inside it, at a glance                      | exact comparison (grouped treemap or a table)                  | `items` with `children`, `scale`                                 | `hierarchy`             |
| `FunnelChart`   | ordered steps that narrow, with the conversion between them      | unordered categories, steps that grow                          | `steps`, `tone`, `valueLabel`                                    | `radial`                |
| `RoseChart`     | a figure around a cycle (orders by hour, covers by weekday)      | exact comparison (`BarChart`), weekday × hour (`Heatmap`)      | `data`, `highlight` + `highlightLabel`, `tone`                   | `cartesian` + `radial`  |
| `GaugeChart`    | one KPI against its target, with bands in words                  | a trend (`TrendChart`), comparing outlets (`BulletChart`)      | `value`, `max`, `target`, `display`, `targetDisplay`, `bands`    | `radial`                |
| `ProgressRing`  | how far along one figure is; `size="kpi"` for a `Kpi` tile       | a figure with no target                                        | `value`, `max`, `display`, `maxDisplay`, `size`, `caption`       | none (SVG markup)       |
| `BulletChart`   | many figures against their targets on one axis (outlets)         | figures in different units (two charts)                        | `rows` (`value`, `target`, `bands`), `scale`, `bandLabels`       | `cartesian` + `scatter` |
| `RadialBar`     | at most 6 items against their own targets, as rings              | more than 6 items (`BulletChart`)                              | `items` (`value`, `target`), `tone`                              | `cartesian` + `radial`  |
| `RadarChart`    | 1 to 3 profiles across 3 to 8 measures (an outlet's scorecard)   | one measure over time; more than 3 profiles                    | `axes` (`max`, `invert`), `series`                               | `radial`                |

Rules specific to these:

- **The Kpi slot** (archetypes §3): `MiniDonut` and `ProgressRing size="kpi"`
  fit the narrowest 240 px tile, are plain SVG (no engine chunk, so a grid of
  tiles costs nothing extra) and are read as one figure ("Payment mix: UPI
  48%, Card 29%, …"). The compact legend keeps a name to two lines.
- **Gauges and rings say the share in words** ("77% of target", "Target
  ₹50,000", the band's label); past the target the arc is full and the share
  says how far ("116%"). A radial bar ring stops at 100 % so the open quarter
  keeps the names.
- **Radar axes are not comparable units**: each runs from 0 to its own top
  (`max`, else the highest figure), said under the chart. Name a
  lower-is-better axis so ("Ticket time (lower is better)") and pass `invert`:
  it is flipped so out is always better.
- **Drill-down** (grouped treemap): tap a group to see only its items; the
  way back is a real button above the chart, outside the `aria-hidden` box.
- **Funnel conversion** is from the step before; the table adds the share of
  the first step. After a step of zero no conversion is said.

Bundle (gzip, a production Vite build per component, script in the PR): each
component's own code on top of the frame every chart shares (`ChartFrame` +
`EChart`), and the part chunks it loads (shared by every chart of that family,
fetched once).

| Component                               | Own code        | Parts it loads                             |
| --------------------------------------- | --------------- | ------------------------------------------ |
| `DonutChart`, `PieChart`, `WaffleChart` | 5.9 KB          | `radial` 23.3 KB (waffle: `custom` 9.9 KB) |
| `TreemapChart`                          | 5.9 KB          | `custom` 9.9 KB                            |
| `SunburstChart`                         | 5.8 KB          | `hierarchy` 24.5 KB                        |
| `FunnelChart`                           | 2.9 KB          | `radial` 23.3 KB                           |
| `RoseChart`                             | 2.4 KB          | `radial` 23.3 KB + `cartesian` 0.2 KB      |
| `RadialBar`                             | 2.7 KB          | `radial` 23.3 KB + `cartesian` 0.2 KB      |
| `RadarChart`                            | 2.4 KB          | `radial` 23.3 KB                           |
| `GaugeChart`                            | 1.9 KB          | `radial` 23.3 KB                           |
| `BulletChart`                           | 3.9 KB          | `cartesian` 0.2 KB + `scatter` 3.6 KB      |
| `MiniDonut` · `ProgressRing`            | 2.8 KB · 1.1 KB | none (SVG markup)                          |

The core (`engine/runtime.ts`, 179.6 KB in the same build) is unchanged by
VIZ-3. For comparison `BarChart` is 4.6 KB of own code.

```svelte
<script lang="ts">
  import { DonutChart } from '@ocopus/ui/charts';
  import { cellMoneyText } from '@ocopus/ui';
  let { modes, currency } = $props(); // server rows + business.currency
  const data = $derived(
    modes.map((p) => ({
      id: p.mode,
      label: p.label,
      value: p.amount,
      display: cellMoneyText(p.amount, currency)?.short ?? '',
    })),
  );
</script>

<DonutChart
  label="Payment mix, today"
  {data}
  scale={{ kind: 'money', currency }}
  centerLabel="Collected"
  itemLabel="Payment mode"
/>
```

## Flows, relations and hierarchies (VIZ-4)

Stories: _Charts/Flow and hierarchy_ (every component, light and dark, with a
loop in the input, one node, 200 links, 40 children, long names, AED, and the
states; all in the visual baselines). They keep the VIZ-2/VIZ-3 contract
(preformatted strings, `scale` for the figures a chart adds up itself, the
states, `label` + `description`, the hidden table, the arrow-key read-out, a
tap for the tooltip) and add the flow rules:

- **Readable by construction.** Every node and band is named: beside it
  (sankey nodes, tree nodes, network nodes) or in a legend beside the chart
  (chord places, stream bands). A name goes on the canvas only where the
  builder has measured room for it, and nothing hides on collision:
  - **sankey**: ECharts scales every column by the same factor, so each
    node's drawn height is known first. A node too thin for a line of its
    name, and every node past 12 in a column (`maxPerColumn`), goes into that
    column's grey "Other", and the columns are measured again;
  - **tree**: the box **grows with the tree** (`treeHeight`: 22 px a leaf
    slot, cousins two slots apart, as ECharts spaces them), and a node with
    more than `maxChildren` (10) children shows the biggest and one grey
    "+N more"; a `radial` tree, which can't grow, folds further until every
    leaf has a line of arc;
  - **network**: our own deterministic spring layout (`force`, the same
    picture every time), then every name's box is pushed apart; if two still
    touch, the smallest node folds into "Other" and the graph is laid out
    again. `circular` folds until every node has a line of arc.
- **"Other"** is a quiet grey (hatching means "not yet"): its tooltip names
  what it holds and its label or legend says how many ("Other · 11 items").
  The table always lists every caller row, whatever the box size.
- **Invalid input is said, not dropped.** A link without a figure (or not
  above zero), to a node that isn't in the list, to itself, or one that
  would close a loop in a sankey (broken at its smallest link, so ECharts
  never meets a cycle) is left out and named in one line under the chart. A
  tree node without a figure is drawn without one, and named.
- **Colour follows the item.** Sankey flows take the colour of where they
  start (`linkColour="source"`, the first column's tones) or where they end
  (`"target"`); chord ribbons the place they leave; network dots their group
  (named in the legend); stream bands their series. Tree dots are a quiet
  grey so lime marks only `highlight` nodes, with `highlightLabel` in the
  legend.
- **Hatching** is a pending flow (stock in transit, UPI to verify), with
  its own legend entry (`pendingLabel`) and said in the table.

| Component      | Use it for                                                                               | Not for                                                                              | Key props                                                              | Parts       |
| -------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- | ----------- |
| `SankeyChart`  | where it went: sales channel → payment mode, HQ store → hubs → outlets                   | parts of one total (`DonutChart`), one flow over time (`AreaChart`), flows that loop | `nodes`, `links` (`pending`), `linkColour`, `maxPerColumn`, `scale`    | `flow`      |
| `TreeChart`    | what sits under what: menu → section → category → item, a chain's cities and outlets     | how big each part is (`TreemapChart`, `SunburstChart`)                               | `root`, `layout` (`horizontal` / `radial`), `maxChildren`, `highlight` | `hierarchy` |
| `StreamChart`  | how a mix of **5 to 8 series** shifts over **8+ periods** (category sales over a season) | exact figures (`AreaChart stacked`, `LineChart`), 2 to 4 series (`LineChart`)        | `data`, `series`, `max`, `minShare`, `scale`                           | `flow`      |
| `NetworkGraph` | what goes with what: dishes ordered in the same bill, items bought together              | flows with a direction (`SankeyChart`), a ranking of pairs (`BarList`)               | `nodes` (`value`, `group`), `links`, `groups`, `layout`, `max`         | `flow`      |
| `ChordChart`   | **rarely**: two-way exchange between a few places (stock moved between outlets)          | anything a from × to `Heatmap` or a table says better (most things)                  | `nodes`, `links`, `max` (8), `scale`                                   | `flow`      |

Rules specific to these:

- **Sankey**: at most ~12 nodes a column (the dataviz limit); a node's
  column is its longest path from a start and ends go last; first-column
  names sit left of the flow, the others' right, wrapped by words into the
  room the columns leave, with the figure on its own line when the node is
  tall enough. The table and read-out say each flow's share of where it
  started ("38% of Dine-in").
- **Stream**: only for many series over many periods; the canvas has no band
  labels (they collide where bands thin out), the legend names each band.
  Periods thin to a regular stride on the axis.
- **Network**: links are undirected (A–B and B–A add up); a dot is
  area-true to its figure (its own `value`, else what its links add up to),
  a link's width follows its figure; tapping a node lights it and its
  neighbours. Use it only when a real question needs it.
- **Chord**: 8 places at most (one tone each); the legend says what each sent
  and received, a ribbon's tooltip both directions. Prefer a `Heatmap`.

Bundle (gzip, the VIZ-3 method: a production Vite build per component, own
code on top of the `ChartFrame` + `EChart` frame every chart shares, and the
part chunks it loads with their static imports, fetched once per family):

| Component      | Own code | Parts it loads      |
| -------------- | -------- | ------------------- |
| `SankeyChart`  | 6.9 KB   | `flow` 30.5 KB      |
| `NetworkGraph` | 6.9 KB   | `flow` 30.5 KB      |
| `ChordChart`   | 5.7 KB   | `flow` 30.5 KB      |
| `StreamChart`  | 4.3 KB   | `flow` 30.5 KB      |
| `TreeChart`    | 4.0 KB   | `hierarchy` 24.5 KB |

The core (`engine/runtime.ts`, 179.6 KB) is unchanged by VIZ-4.

```svelte
<script lang="ts">
  import { SankeyChart, type FlowLink, type FlowNode } from '@ocopus/ui/charts';
  import { cellMoneyText } from '@ocopus/ui';
  let { rows, currency } = $props(); // server rows (channel, mode, amount) + business.currency
  const nodes: FlowNode[] = $derived([
    ...new Map(
      rows.flatMap((r) => [
        [r.channel, { id: r.channel, label: r.channelLabel }],
        [r.mode, { id: r.mode, label: r.modeLabel }],
      ]),
    ).values(),
  ]);
  const links: FlowLink[] = $derived(
    rows.map((r) => ({
      source: r.channel,
      target: r.mode,
      value: r.amount,
      display: cellMoneyText(r.amount, currency)?.short ?? '',
      pending: r.unverified, // UPI to verify: hatched
    })),
  );
</script>

<SankeyChart
  label="Sales by channel and payment mode, today"
  {nodes}
  {links}
  scale={{ kind: 'money', currency }}
  valueLabel="Collected"
  pendingLabel="To verify"
/>
```

## Time, multivariate and stats (VIZ-5)

Stories: _Charts/Time and stats_ (every component, light and dark, with empty
cells, a one-cell grid, a 20 × 30 grid, long names, AED and US$, IST beside
New York and a London DST week, and the states; all in the visual
baselines). They keep the VIZ-2 to VIZ-4 contract (preformatted strings,
`scale` for the figures a chart works out itself, the states, `label` +
`description`, the hidden table, the arrow-key read-out, a tap for the
tooltip) and add:

- **Measured before drawn.** The grids (`MatrixHeatmap`, `CalendarHeatmap`,
  `GanttChart`) lay out every cell, bar and name in px first
  (`options/scene.ts`, drawn with the `custom` series), so nothing is placed
  where ECharts would hide it, and **the box grows to fit**:
  - **matrix**: column names go on one line, else wrapped onto two lines
    when every word fits, else **turned 45°** with the band grown to hold
    them. Cells keep 28 px (a tap); a wider grid scrolls sideways in its own
    box while the colour scale stays put above it (sticky);
  - **calendar**: every weekday row is named (every other one, from Monday,
    only under 14 px cells: ordered rows may stride), every month is named,
    pushed right rather than dropped;
  - **Gantt**: a bar's name goes inside it, else just after it (before it at
    the right edge); a name that would touch the next bar moves to a new row
    and **the lane grows**, so overlaps (a double booking) show plainly.
- **Time is the outlet's** (`currency-and-time`). Calendars take day keys
  (`YYYY-MM-DD`, the server's `dateOnlyKeyInTz`) and the outlet's
  `timeZone`; "today" is the outlet's today and later days are hatched
  ("Not yet"). Gantt ticks fall on the outlet's whole hours (IST's :30
  included) or midnights (a DST day is still one tick) and every time is in
  its clock. All of it goes through `Intl` with an explicit zone
  (`options/time.ts`): **never the browser's**. A story draws one moment in
  Mumbai and New York side by side.
- **Heatmap colour**: one tone at stepped alpha (**sequential**), or
  `destructive` ↔ the tone around a real `midpoint` (**diverging**: variance
  against plan, never just "low vs high"). The scale over the chart shows the
  steps with the figures at each end (and the midpoint), and every state in
  words: **sold out** soft red (`destructive-soft`, as on the Product detail
  reference), **not sold in this size** hatched, **no data** the quiet grey,
  **closed** a dashed outline. A cell's exact figure is in its tooltip, the
  read-out and the table; it is written in the cell only when it fits.
- **Invalid input is named in the note**: a figure that isn't finite (or is
  below zero where it can't be), a day key that isn't a day, a bar without a
  start and end or in a lane that isn't listed, a candle whose low is above
  its high, a box group without a sample, an item missing a measure. A
  ranking over time says it shows the top `max` and the table has the rest.
- **Grids read in two directions**: `ChartFrame` takes a `stride`; ↑/↓ move a
  row (a week in a calendar) and ←/→ a cell.

| Component         | Use it for                                                                                          | Not for                                                                                       | Key props                                                                                                                    | Parts                |
| ----------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| `MatrixHeatmap`   | a figure per row × column: **size × colour sell-through**, outlet × month against plan, SKU × store | weekday × hour (the markup `Heatmap`), a ranking (`BarList`), exact comparison of a few cells | `rows`, `columns`, `cells` (`value`, `display`, `short`, `state`: `out`/`off`), `max`, `midpoint`, `selected`, `onCellClick` | `custom`             |
| `CalendarHeatmap` | **which days** were strong or quiet: sales by day across a year (`weeks`) or this month (`month`)   | the trend (`TrendChart`), weekday × hour (`Heatmap`)                                          | `days` (`date`, `value`, `display`, `short`, `closed`), `timeZone`, `from`/`to`, `layout`, `weekStart`                       | `custom`             |
| `GanttChart`      | who or what is busy when: **shifts**, salon chairs and **appointments**, tailors' **alterations**   | durations compared (`BarChart horizontal`), more than ~15 lanes (split by team)               | `lanes`, `tasks` (`start`/`end` instants, `kind`, `pending`, `detail`), `kinds`, `timeZone`, `range`, `now`                  | `custom`             |
| `TimelineChart`   | **who leads, and when that changed**: top dishes month by month, best styles week by week           | one figure over time (`TrendChart`), a mix over time (`StreamChart`)                          | `frames` (`items`), `max`, `highlight`, `start`                                                                              | `time` + `cartesian` |
| `ParallelChart`   | the **shape** of many items across 3–7 measures (outlets by sales, bill, covers, food cost, rating) | two measures (`ScatterChart`), one measure (rank them)                                        | `axes` (`scale`, `invert`), `items`, `groups`, `highlight`                                                                   | `multi`              |
| `ScatterMatrix`   | **which two measures move together**, before picking one pair for a `ScatterChart`                  | more than 5 measures; one pair (`ScatterChart`)                                               | as `ParallelChart`                                                                                                           | `scatter`            |
| `BoxPlot`         | **spread**, not just the average: **bill size** per outlet or weekday, ticket time per station      | low to high per period (`RangeChart`), a handful of samples (list them)                       | `groups` (`samples` or the server's `stats`), `scale`, `orientation`, `countLabel`                                           | `stats` + `scatter`  |
| `Candlestick`     | open, high, low and close per period: a **raw material's price** by week, the drawer through a day  | one figure per period (`TrendChart`), anything without a real open and close                  | `data`, `riseTone`/`fallTone` (which way is bad), `riseLabel`/`fallLabel`                                                    | `stats`              |
| `PictorialBar`    | small **counts people count**: staff on the floor against staff needed, covers by table size        | money, figures past ~40 symbols a row (`BarChart`)                                            | `data` (`value`, `target`), `unit`, `unitText`, `symbol`                                                                     | `stats`              |
| `SparkArea`       | the shape of a trend in a `Kpi` tile (covers, average bill)                                         | a chart with axes                                                                             | `values` (`null` = a gap), `label`                                                                                           | none (SVG)           |
| `SparkBar`        | micro bars in a `Kpi` tile, today so far **hatched** (`pending`)                                    | as `Sparkline`                                                                                | `values`, `pending`, `highlight`, `label`                                                                                    | none (markup)        |
| `WinLoss`         | above or below a mark, period by period, in a `Kpi` tile (days above target)                        | the size of the miss (`BarChart diverging`)                                                   | `values`, `mark`, `label` (read with the count)                                                                              | none (markup)        |

Rules specific to these:

- **Box plots run over the whiskers**, not the outliers (a ₹40,000 party bill
  would squash every box): outliers inside the axis are dots, those past an
  end are counted on one marker at that edge ("+3") and listed in the
  tooltip and table. The five figures are computed (interpolated quartiles,
  Tukey's 1.5 × the middle half) unless the server sends them.
- **Candlesticks never rest on colour**: a period that rose is filled, one
  that fell an outline, both named in the legend in the caller's words.
- **Hatching keeps its one meaning**: a day not here yet, a booking or shift
  not confirmed (`pending`), staff still needed, today so far, a size not
  sold. Each has its legend entry.
- **Lime marks only what matters**: `highlight` items (the tracked dish, this
  outlet), named in the legend. Heatmaps default to chart tone 3 so a
  sell-through grid isn't a wall of lime.
- **Playback** (`TimelineChart`) is never offered under reduced motion; the
  Previous / Next buttons are real buttons outside the chart.
- **Parallel and scatter matrix axes** each run over their own figures; a
  lower-is-better measure is flipped (`invert`) so up is better on every axis,
  and says so in its name.

Bundle (gzip, the VIZ-3 method: a production Vite build per component, own
code on top of the `ChartFrame` + `EChart` frame every chart shares, and the
part chunks it loads with their static imports, fetched once per family):

| Component                            | Own code              | Parts it loads                        |
| ------------------------------------ | --------------------- | ------------------------------------- |
| `MatrixHeatmap`                      | 6.7 KB                | `custom` 9.9 KB                       |
| `CalendarHeatmap`                    | 7.0 KB                | `custom` 9.9 KB                       |
| `GanttChart`                         | 6.0 KB                | `custom` 9.9 KB                       |
| `TimelineChart`                      | 3.0 KB                | `time` 15.4 KB + `cartesian` 0.2 KB   |
| `ParallelChart`                      | 3.7 KB                | `multi` 10.0 KB                       |
| `ScatterMatrix`                      | 4.1 KB                | `scatter` 3.6 KB                      |
| `BoxPlot`                            | 5.0 KB                | `stats` 9.0 KB + `scatter` 3.6 KB     |
| `Candlestick`                        | 4.1 KB                | `stats` 9.0 KB                        |
| `PictorialBar`                       | 3.3 KB                | `stats` 9.0 KB                        |
| `SparkArea` · `SparkBar` · `WinLoss` | 25.0 · 26.2 · 26.6 KB | none (markup; `Sparkline` is 25.4 KB) |

The spark figures are a whole entry with the Svelte runtime (no frame),
next to `Sparkline` measured the same way. The core (`engine/runtime.ts`,
179.6 KB) is unchanged by VIZ-5.

```svelte
<script lang="ts">
  import { MatrixHeatmap, type MatrixCell } from '@ocopus/ui/charts';
  let { sizes, colours, variants } = $props(); // the product's axes + per-variant sold/received
  const cells: MatrixCell[][] = $derived(
    sizes.map((s) =>
      colours.map((c) => {
        const v = variants.find((x) => x.size === s.id && x.colour === c.id);
        if (!v?.isAvailable) return { value: null, display: '', state: 'off' };
        const pct = Math.round((v.sold / v.received) * 100);
        return {
          value: pct,
          display: `${pct}% sold · ${v.sold} of ${v.received}`,
          short: `${pct}%`,
          ...(v.onHand === 0 ? { state: 'out' } : {}),
        };
      }),
    ),
  );
</script>

<MatrixHeatmap
  label="Sell-through by size and colour"
  rows={sizes}
  columns={colours}
  {cells}
  valueLabel="Sell-through"
  scale={{ kind: 'percent' }}
  max={100}
  offLabel="Not sold in this size"
  rowLabel="Size"
/>
```

## Maps (VIZ-6)

Stories: _Charts/Geo_ (every component, light and dark, with unknown places
and old spellings, every state at zero, one state, the small UTs at 360 px,
Maharashtra's districts, the world in AED, a diverging map, clusters, flows
in transit, and the states; all in the visual baselines). They keep the
VIZ-2 to VIZ-5 contract (preformatted strings, `scale` for the figures a map
works out itself, the states, `label` + `description`, the hidden table,
the arrow-key read-out, a tap for the tooltip) and add the map rules:

- **India's boundary is the Survey of India's**, on every map, the world
  map included (all of J&K and Ladakh, PoK, Gilgit-Baltistan, Shaksgam,
  Aksai Chin, Arunachal Pradesh). The law, the source, its licence and the
  checks are in `docs/legal/india-map-boundary.md`;
  `test/geo-boundary.test.ts` fails on an asset that loses territory. Every
  map says "Boundaries: Survey of India". Never draw India from
  OpenStreetMap, a Mapbox style or a default Natural Earth layer.
- **Statistical maps only.** No base map, no pan or zoom, no tiles: that is
  the MAP series (Mapbox). These are figures per place, drawn by ECharts.
- **Places are codes, not text.** States and UTs are ISO 3166-2:IN (the 2023
  set: `IN-OD`, `IN-CG`, `IN-TS`, `IN-UK`), districts LGD codes, countries
  ISO 3166-1 alpha-2. Old codes and common spellings are looked up
  (`geo/regions.ts`: "Orissa", `IN-TG`, "J&K", "Daman and Diu", "Gurgaon",
  "Raigad"; `indiaStateByGst('27')`, `indiaStateByLgd(37)`), and a place the
  map hasn't got is **named in the note** ("Not on the map (no such place):
  Online").
- **Readable by construction**, measured before drawn at the box's width:
  - a name goes inside its region only where its box fits inside the
    region's shape; a place too small to see at this size gets a
    **numbered dot** in its colour and a line in the **callout key** under
    the map (number, name, figure). The small union territories
    (Chandigarh, Delhi, Puducherry, Lakshadweep, DNH and DD, Andaman and
    Nicobar) always get one, with or without a figure; dots that would
    touch are nudged apart with a leader to their place;
  - the **ranked list** beside the map (under it on a narrow box) names
    every place with a figure, highest first; its rows are real buttons
    when the map selects (`onRegionClick`; `selected` rings the region);
  - point maps **cluster** dots that would overlap (same group only:
    "Mumbai +3", the tooltip lists them) and name a dot only where a side
    of it is free; flow maps name places, busiest first, the same way.
- **Colour**: one tone at stepped alpha (default chart tone 3; lime never
  fills a whole map), diverging only around a real `midpoint` (growth 0 %,
  target 100). **Zero is not "no data"**: zero is the faintest tone, a place
  without a row the quiet grey, both in the scale. The Survey of India's
  undetermined inter-state tracts are drawn in the land grey, never data.
- **Flows**: width is the figure (linear), an arrow where it arrives,
  curved so A → B and B → A don't overlap; a pending flow (in transit) is
  dashed with its own legend entry. A flow to a place that isn't listed,
  from a place to itself, or without a figure above zero is named in the
  note.
- **PII**: points are cities or outlets, aggregates only. Never put a
  customer's address on a map.
- **Assets are static files**, fetched when a map mounts (`geo/assets.ts`,
  Vite `?url`: hashed, precached by the web app's service worker, never in
  a JS chunk): `india-states.json` 265 KB (68 KB gz),
  `india-districts.json` 839 KB (224 KB gz), `world.json` 109 KB (32 KB
  gz). A failed fetch is the frame's error with Retry. Rebuild them only
  with `scripts/build-geo.mjs`.

| Component       | Use it for                                                                                                                       | Not for                                                      | Key props                                                                                                        | Parts |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- | ----- |
| `ChoroplethMap` | a figure per **state** (`india-states`), per **district** of one state (`india-districts` + `within`), per **country** (`world`) | exact comparison of a few places (the ranked list does that) | `map`, `within`, `data` (`place`, `value`, `display`, `short`), `scale`, `midpoint`, `selected`, `onRegionClick` | `geo` |
| `PointMap`      | outlets or customers **by city**, sized by a figure, coloured by `groups`                                                        | individual addresses (PII), more than ~200 places            | `points` (`lat`, `lon`, `value`, `display`, `group`), `groups`, `scale`, `onPointClick`                          | `geo` |
| `FlowMap`       | **stock transfers** DC → stores, HQ → outlets                                                                                    | flows without geography (`SankeyChart`)                      | `places` (`kind`), `flows` (`from`, `to`, `value`, `pending`), `kinds` (`hub`), `pendingLabel`                   | `geo` |

Bundle (gzip, the VIZ-3 method: a production Vite build per component, own
code on top of the `ChartFrame` + `EChart` frame every chart shares, and the
part chunks it loads with their static imports, fetched once per family).
All three load only the `geo` part; the map assets are separate files and
not counted here.

| Component       | Own code | Parts it loads |
| --------------- | -------- | -------------- |
| `ChoroplethMap` | 12.4 KB  | `geo` 29.4 KB  |
| `PointMap`      | 9.4 KB   | `geo` 29.4 KB  |
| `FlowMap`       | 9.6 KB   | `geo` 29.4 KB  |

Own code includes the shared map code (`geo-shape`, the place tables, the
ranked list), fetched once for every map on a page. The core
(`engine/runtime.ts`, 179.6 KB) is unchanged by VIZ-6 apart from re-exporting
`registerMap`.

```svelte
<script lang="ts">
  import { ChoroplethMap, indiaStateByGst } from '@ocopus/ui/charts';
  import { cellMoneyText, moneyText } from '@ocopus/ui';
  let { rows, currency } = $props(); // server rows: GST place-of-supply code + taxable value
  const data = $derived(
    rows.map((r) => ({
      place: indiaStateByGst(r.posCode) ?? r.posCode, // an unknown code lands in the note
      value: r.taxable,
      display: cellMoneyText(r.taxable, currency)?.short ?? '',
      short: moneyText(r.taxable, currency)?.short,
    })),
  );
</script>

<ChoroplethMap
  label="Taxable value by place of supply"
  {data}
  valueLabel="Taxable value"
  scale={{ kind: 'money', currency }}
  placeLabel="State"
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
| `custom`                      | the custom series (waffle, treemap, the VIZ-5 grids)        |
| `markers` · `legend` · `zoom` | markLine/Point/Area · the ECharts legend · dataZoom + brush |
| `breaks`                      | axis breaks (a cut value axis, the waterfall)               |
| `radial`                      | pie, donut, gauge, funnel, radar, polar (rose, radial bars) |
| `hierarchy`                   | sunburst, tree (and ECharts' own treemap)                   |
| `flow`                        | sankey, graph, chord, themeRiver                            |
| `time`                        | calendar, matrix, timeline                                  |
| `multi`                       | parallel                                                    |
| `geo`                         | geo, map, lines, scatter (the maps; GeoJSON fetched)        |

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
with assertions in `test/chart-options.test.ts` (VIZ-1),
`test/chart-options-cartesian.test.ts` (VIZ-2) and
`test/chart-options-parts.test.ts` (VIZ-3), `test/chart-options-flow.test.ts`
(VIZ-4), `test/chart-options-time.test.ts` (VIZ-5) and
`test/chart-options-geo.test.ts` (VIZ-6, with `test/geo-boundary.test.ts`);
the components' states, tables and read-outs are tested in
`test/charts-cartesian.test.ts`, `test/charts-parts.test.ts`,
`test/charts-flow.test.ts`, `test/charts-time.test.ts` and
`test/charts-geo.test.ts`. A catalog
component computes its parts with `partsFor(base, { markers, zoom })`, so the
opt-in parts load only when its props use them.
