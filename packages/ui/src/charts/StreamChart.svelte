<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError, type ChartLegendItem } from './ChartFrame.svelte';
  import SeriesTable from './SeriesTable.svelte';
  import EChart from './engine/EChart.svelte';
  import { chartParts } from './engine/chart-parts';
  import type { ChartSize, ChartTheme } from './engine/theme';
  import { leftOutNote } from './legend';
  import { chartToneVar } from './tones';
  import type { ChartSeries, SeriesDatum } from './options/cartesian';
  import type { ValueScale } from './options/scale';
  import { bandName, MAX_BANDS, streamModel, streamOption } from './options/stream';

  /**
   * Many series over time as one flowing stack (VIZ-4, ECharts' theme
   * river): how a mix shifts across a season (sales by category, week by
   * week; orders by channel across the festive month). Use it only for
   * **many series (5 to 8) over many periods (8+)** where the shape of the
   * shift is the point; for exact figures use `AreaChart stacked` or
   * `LineChart`, for a few series `LineChart`.
   *
   * Every band is named in the legend (the canvas has no band labels to
   * collide); past `max` (8) bands, and under `minShare` (2 %) of the
   * whole, series are one grey "Other". Colour follows the series. A
   * missing or negative figure is drawn as nothing and named under the
   * chart. The table has every series and period; ←/→ read each period; a
   * tap shows the period's tooltip. Draws with the `flow` part.
   */
  interface Props {
    label: string;
    description?: string;
    data: readonly SeriesDatum[];
    series: readonly ChartSeries[];
    scale?: ValueScale;
    max?: number;
    minShare?: number;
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
    scale,
    max = MAX_BANDS,
    minShare = 0.02,
    categoryLabel,
    loading = false,
    error = null,
    emptyText,
    height = 'h-72',
    class: className,
  }: Props = $props();

  const parts = [chartParts.stream];
  const model = $derived(streamModel({ data, series, scale, max, minShare }));
  const note = $derived(leftOutNote(model.leftOut.map((label) => ({ label }))));
  const legend = $derived<ChartLegendItem[]>(
    model.bands.map((b) => ({
      key: b.key,
      label: bandName(b),
      colour: b.members
        ? 'color-mix(in oklab, var(--muted-foreground) 40%, transparent)'
        : chartToneVar(b.tone),
    })),
  );
  const empty = $derived(data.length < 2 || model.bands.length === 0);

  function readout(i: number): string {
    const d = data[i];
    if (!d) return '';
    const parts = model.bands.map((b, j) => `${bandName(b)} ${model.displays[j]?.[i] ?? ''}`);
    return [d.longLabel ?? d.label, ...parts].join(' · ');
  }

  function option(t: ChartTheme, size: ChartSize) {
    return streamOption(t, { model, data }, size);
  }
</script>

<ChartFrame
  {label}
  {description}
  {height}
  {loading}
  {error}
  emptyText={emptyText ?? m.ui_chart_empty()}
  {empty}
  count={data.length}
  {readout}
  {legend}
  {note}
  class={className}
>
  {#snippet chart()}<EChart {parts} {option} class="{height} w-full" />{/snippet}
  {#snippet table()}<SeriesTable {label} {data} {series} {categoryLabel} />{/snippet}
</ChartFrame>
