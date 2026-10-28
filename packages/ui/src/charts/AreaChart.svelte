<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError } from './ChartFrame.svelte';
  import SeriesTable from './SeriesTable.svelte';
  import EChart from './engine/EChart.svelte';
  import { partsFor } from './engine/chart-parts';
  import type { ChartSize, ChartTheme } from './engine/theme';
  import type { CategoryKind } from './options/labels';
  import { lineNeedsMarkers, lineOption, type LineCurve } from './options/line';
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
   * Filled areas over time (VIZ-2): how a total is made up and how it moves
   * (sales by channel by day, covers by section by week). `stack`:
   * `stacked` piles the series into their total, `percent` shows each as a
   * share of 100 % (computed per period from the caller's figures, one
   * currency only), `none` overlaps soft fills. Pending series are hatched;
   * forecast rows get a hatched band ("Forecast") when stacked. Draws with
   * `cartesian` (+ `markers` for marks or a stacked forecast, `zoom`).
   */
  interface Props {
    label: string;
    description?: string;
    data: readonly SeriesDatum[];
    series: readonly ChartSeries[];
    stack?: 'none' | 'stacked' | 'percent';
    curve?: LineCurve;
    scale?: ValueScale;
    marks?: readonly ChartMark[];
    zoom?: boolean;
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
    stack = 'stacked',
    curve = 'smooth',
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

  const area = $derived(stack === 'none' ? 'overlap' : stack);
  const parts = $derived(
    partsFor(['cartesian'], { markers: lineNeedsMarkers({ marks, data, area }), zoom }),
  );
  const legend = $derived([...seriesLegend(series, 'swatch'), ...forecastLegend(data)]);

  function option(t: ChartTheme, size: ChartSize) {
    return lineOption(t, {
      data,
      series,
      curve,
      area,
      scale,
      marks,
      zoom,
      forecastLabel: m.ui_chart_forecast_legend(),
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
