<script lang="ts" module>
  import type { BarDatum as BarDatumOf, BarSeries as BarSeriesOf } from './options/bar';

  export type BarDatum = BarDatumOf;
  export type BarSeries = BarSeriesOf;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError } from './ChartFrame.svelte';
  import SeriesTable from './SeriesTable.svelte';
  import EChart from './engine/EChart.svelte';
  import { partsFor } from './engine/chart-parts';
  import type { ChartSize, ChartTheme } from './engine/theme';
  import type { CategoryKind } from './options/labels';
  import { barNeedsMarkers, barOption } from './options/bar';
  import { seriesLegend, seriesReadout, type ChartMark } from './options/cartesian';
  import type { ValueScale } from './options/scale';
  import { forecastLegend } from './legend';

  /**
   * A category bar chart (finance-brief D13: the monthly trend), drawn by
   * ECharts in the EvilCharts style (see NOTICE.md). Colours are `chart-*` /
   * status tokens, pending series and forecast rows are hatched in their own
   * tone, bars grow in unless the OS asks for reduced motion.
   *
   * VIZ-2 variants (all opt-in; the plain chart is unchanged): `stacked`,
   * `percent` (100 %), `horizontal` (rankings, long names), `diverging`
   * (signed values, below zero in `destructive`), `marks` (dashed target /
   * average lines, + the `markers` part), `zoom` (+ the `zoom` part), and
   * `scale` (money in the outlet's currency, integer ticks for counts).
   *
   * The chart is a picture of the table under it: a visually hidden table
   * carries every value for assistive tech, the arrow keys read each
   * category, and no value is computed here.
   */
  interface Props {
    /** Accessible name ("Spend by month, last 90 days"). */
    label: string;
    description?: string;
    data: readonly BarDatum[];
    series: readonly BarSeries[];
    /** Stack the series in one bar per category (pending on top of settled). */
    stacked?: boolean;
    percent?: boolean;
    horizontal?: boolean;
    diverging?: boolean;
    marks?: readonly ChartMark[];
    zoom?: boolean;
    scale?: ValueScale;
    /** Value-axis tick label ("₹1.2L"); wins over the scale's labels. */
    formatTick?: (value: number) => string;
    /** `named` (every label shown, wrapped) or `ordered` (days, hours: a regular stride). */
    categories?: CategoryKind;
    categoryLabel?: string;
    loading?: boolean;
    error?: ChartError | null;
    emptyText?: string;
    height?: string;
    class?: string;
  }

  let {
    label,
    description,
    data,
    series,
    stacked = false,
    percent = false,
    horizontal = false,
    diverging = false,
    marks,
    zoom = false,
    scale,
    formatTick,
    categories = 'named',
    categoryLabel,
    loading = false,
    error = null,
    emptyText,
    height = 'h-56',
    class: className,
  }: Props = $props();

  const parts = $derived(partsFor(['cartesian'], { markers: barNeedsMarkers({ marks }), zoom }));
  const legend = $derived([...seriesLegend(series, 'swatch'), ...forecastLegend(data)]);

  function option(t: ChartTheme, size: ChartSize) {
    return barOption(t, {
      data,
      series,
      stacked,
      percent,
      horizontal,
      diverging,
      marks,
      zoom,
      scale,
      formatTick,
      categories,
      width: size.width,
    });
  }
</script>

<ChartFrame
  {label}
  {description}
  {height}
  {loading}
  {error}
  {emptyText}
  empty={data.length === 0 || series.length === 0}
  count={data.length}
  readout={(i) => seriesReadout(data[i], series, (l) => m.ui_chart_forecast({ label: l }))}
  {legend}
  class={className}
>
  {#snippet chart()}<EChart {parts} {option} class="{height} w-full" />{/snippet}
  {#snippet table()}<SeriesTable {label} {data} {series} {categoryLabel} />{/snippet}
</ChartFrame>
