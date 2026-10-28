<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError } from './ChartFrame.svelte';
  import SeriesTable from './SeriesTable.svelte';
  import EChart from './engine/EChart.svelte';
  import { partsFor } from './engine/chart-parts';
  import type { ChartSize, ChartTheme } from './engine/theme';
  import type { CategoryKind } from './options/labels';
  import { comboNeedsMarkers, comboOption } from './options/combo';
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
   * Bars and lines on one axis (VIZ-2): each period's figure as a bar, read
   * against a line in the same unit (a 7-day average, last year, a target
   * path). Never two y-axes: a second measure of a different scale is a
   * second chart (GUIDE.md). Draws with `cartesian` (+ `markers`, `zoom`).
   */
  interface Props {
    label: string;
    description?: string;
    data: readonly SeriesDatum[];
    bars: readonly ChartSeries[];
    lines: readonly ChartSeries[];
    stacked?: boolean;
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
    bars,
    lines,
    stacked = false,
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

  const all = $derived([...bars, ...lines]);
  const parts = $derived(partsFor(['cartesian'], { markers: comboNeedsMarkers({ marks }), zoom }));
  const legend = $derived([
    ...seriesLegend(bars, 'swatch'),
    ...seriesLegend(lines, 'line'),
    ...forecastLegend(data),
  ]);

  function option(t: ChartTheme, size: ChartSize) {
    return comboOption(t, {
      data,
      bars,
      lines,
      stacked,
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
  empty={data.length === 0 || all.length === 0}
  count={data.length}
  readout={(i) => seriesReadout(data[i], all, (l) => m.ui_chart_forecast({ label: l }))}
  {legend}
  class={className}
>
  {#snippet chart()}<EChart {parts} {option} class="{height} w-full" />{/snippet}
  {#snippet table()}<SeriesTable {label} {data} series={all} {categoryLabel} />{/snippet}
</ChartFrame>
