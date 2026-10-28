<script lang="ts" module>
  import type { LineCurve as LineCurveOf } from './options/line';

  export type LineCurve = LineCurveOf;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError } from './ChartFrame.svelte';
  import SeriesTable from './SeriesTable.svelte';
  import EChart from './engine/EChart.svelte';
  import { partsFor } from './engine/chart-parts';
  import type { ChartSize, ChartTheme } from './engine/theme';
  import type { CategoryKind } from './options/labels';
  import { lineNeedsMarkers, lineOption } from './options/line';
  import {
    seriesLegend,
    seriesReadout,
    type ChartMark,
    type ChartSeries,
    type SeriesDatum,
  } from './options/cartesian';
  import type { ValueScale } from './options/scale';
  import { forecastLegend } from './legend';

  /**
   * Lines over time, one per series (VIZ-2): sales per outlet by day, covers
   * per shift by week. For one figure with last period's ghost use
   * `TrendChart`; for parts of a total use `AreaChart`. Smooth, straight or
   * stepped; `fill` adds the soft EvilCharts fade under each line. Forecast
   * rows go dashed over a hatched fill ("not yet"), `marks` draw dashed
   * target or average lines, `zoom` adds the slim brush slider. Draws with
   * `cartesian` (+ `markers` for marks, `zoom` for zoom).
   */
  interface Props {
    /** Accessible name ("Net sales by outlet, last 30 days"). */
    label: string;
    description?: string;
    data: readonly SeriesDatum[];
    series: readonly ChartSeries[];
    curve?: LineCurve;
    /** The soft fade under each line. */
    fill?: boolean;
    /** What the value axis measures; money is in the outlet's own currency. */
    scale?: ValueScale;
    marks?: readonly ChartMark[];
    zoom?: boolean;
    /** `named` (every label shown, wrapped) or `ordered` (days, hours: a regular stride). */
    categories?: CategoryKind;
    categoryLabel?: string;
    loading?: boolean;
    error?: ChartError | null;
    emptyText?: string;
    /** Sizing of the chart (`h-56`). */
    height?: string;
    class?: string;
  }

  let {
    label,
    description,
    data,
    series,
    curve = 'smooth',
    fill = false,
    scale,
    marks,
    zoom = false,
    categories = 'ordered',
    categoryLabel,
    loading = false,
    error = null,
    emptyText,
    height = 'h-56',
    class: className,
  }: Props = $props();

  const parts = $derived(
    partsFor(['cartesian'], { markers: lineNeedsMarkers({ marks, data }), zoom }),
  );
  const legend = $derived([...seriesLegend(series, 'line'), ...forecastLegend(data)]);

  function option(t: ChartTheme, size: ChartSize) {
    return lineOption(t, {
      data,
      series,
      curve,
      area: fill ? 'overlap' : 'none',
      scale,
      marks,
      zoom,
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
