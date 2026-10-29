<script lang="ts" module>
  import type { RadarAxis as RadarAxisOf, RadarSeries as RadarSeriesOf } from './options/radar';

  export type RadarAxis = RadarAxisOf;
  export type RadarSeries = RadarSeriesOf;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError } from './ChartFrame.svelte';
  import EChart from './engine/EChart.svelte';
  import { chartParts } from './engine/chart-parts';
  import type { ChartSize, ChartTheme } from './engine/theme';
  import { chartToneVar } from './tones';
  import { MAX_PROFILES, radarOption } from './options/radar';

  /**
   * One to three profiles across 3 to 8 measures of a different kind
   * (VIZ-3): an outlet's scorecard (speed, rating, repeat guests, waste,
   * sales) against the chain's average, a staff member's month. Each axis
   * runs from 0 to its own top, so the shape compares profiles, not units
   * (said under the chart); `invert` axes (minutes, waste) are flipped so
   * out is always better. Every axis is named; each figure, in the caller's
   * words, is in the tooltip, the read-out and the table. Not for one
   * measure over time (`TrendChart`) or for more than 3 profiles (small
   * multiples or a table). ←/→ read each axis. Draws with `radial`.
   */
  interface Props {
    label: string;
    description?: string;
    axes: readonly RadarAxis[];
    series: readonly RadarSeries[];
    /** Row header of the table ("Measure"). */
    axisLabel?: string;
    loading?: boolean;
    error?: ChartError | null;
    emptyText?: string;
    class?: string;
  }

  let {
    label,
    description,
    axes,
    series,
    axisLabel,
    loading = false,
    error = null,
    emptyText,
    class: className,
  }: Props = $props();

  const parts = [chartParts.radial];
  const shown = $derived(series.slice(0, MAX_PROFILES));
  const legend = $derived(
    shown.map((s) => ({
      key: s.key,
      label: s.label,
      colour: chartToneVar(s.tone),
      mark: 'line' as const,
    })),
  );

  function readout(i: number): string {
    const a = axes[i];
    if (!a) return '';
    return [a.label, ...shown.map((s) => `${s.label} ${s.display[a.key] ?? '—'}`)].join(' · ');
  }

  function option(t: ChartTheme, size: ChartSize) {
    return radarOption(t, { axes, series: shown }, size);
  }
</script>

<ChartFrame
  {label}
  {description}
  height="h-72"
  {loading}
  {error}
  {emptyText}
  empty={axes.length < 3 || shown.length === 0}
  count={axes.length}
  {readout}
  {legend}
  note={m.ui_chart_radar_scale()}
  class={className}
>
  {#snippet chart()}
    <div class="mx-auto aspect-[6/5] w-full max-w-md">
      <EChart {parts} {option} class="aspect-[6/5] w-full" />
    </div>
  {/snippet}
  {#snippet table()}
    <table>
      <caption>{label}</caption>
      <thead>
        <tr>
          <th scope="col">{axisLabel ?? m.ui_chart_item()}</th>
          {#each shown as s (s.key)}<th scope="col">{s.label}</th>{/each}
        </tr>
      </thead>
      <tbody>
        {#each axes as a (a.key)}
          <tr>
            <th scope="row">{a.label}</th>
            {#each shown as s (s.key)}<td>{s.display[a.key] ?? '—'}</td>{/each}
          </tr>
        {/each}
      </tbody>
    </table>
  {/snippet}
</ChartFrame>
