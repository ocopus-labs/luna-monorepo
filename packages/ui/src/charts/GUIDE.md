# Which chart (skeleton, VIZ-1)

A short guide to picking a chart from `@ocopus/ui/charts`. VIZ-1 sets out the
engine and the rules. Each later PR (VIZ-2 to VIZ-6) fills in its own rows and
links a Storybook story, and VIZ-7 finishes the guide with a Storybook docs page.
Plan: `tmp-inv/charts-plan.md`. Visual rules: `docs/frontend/design/archetypes.md` §1.

## Start from the question

| The question                             | Use                                                         | Not                                                     |
| ---------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------- |
| How did one figure move over time?       | `TrendChart` (line + soft area; ghost = last period)        | a gauge, a pie                                          |
| This period vs the last, per bucket      | `ComparisonBars` (ghost bar hatched beside today)           | two colours                                             |
| A few series per category (months)       | `BarChart` (`stacked` for parts of a total)                 | a line for unordered categories                         |
| Ranking: which items, which staff        | `BarList` (markup)                                          | a pie with 12 slices                                    |
| Parts of one total, at most 6 parts      | `StackedBar` (markup), or a donut (VIZ-3)                   | a pie with more than 6 slices: the rest go into "Other" |
| One figure against a target              | a gauge, progress ring or bullet (VIZ-3)                    | a gauge for a trend or a comparison                     |
| When in the week or day                  | `Heatmap` (markup, weekday × hour)                          | a 3-D anything                                          |
| Flows between states (channel → payment) | Sankey (VIZ-4)                                              | a pie per state                                         |
| A figure per place                       | Choropleth or point map (VIZ-6, Survey of India boundaries) | a bar chart per state when location matters             |
| Distribution and spread                  | box plot, scatter (VIZ-2/5)                                 | averages alone                                          |

_VIZ-2 to VIZ-6 fill in the remaining rows: area, combo, waterfall, range, funnel,
treemap, sunburst, waffle, radar, radial bar, network, chord, tree, stream,
calendar, Gantt, parallel, scatter matrix, candlestick, pictorial bar, the
spark variants._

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
with assertions in `test/chart-options.test.ts`.
