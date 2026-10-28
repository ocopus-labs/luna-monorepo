<script lang="ts" module>
  import type { RangeDatum as RangeDatumOf, RangeVariant as RangeVariantOf } from './options/range';

  export type RangeDatum = RangeDatumOf;
  export type RangeVariant = RangeVariantOf;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError } from './ChartFrame.svelte';
  import EChart from './engine/EChart.svelte';
  import { partsFor } from './engine/chart-parts';
  import type { ChartSize, ChartTheme } from './engine/theme';
  import type { CategoryKind } from './options/labels';
  import { rangeHasMid, rangeKnown, rangeNeedsMarkers, rangeOption } from './options/range';
  import type { ChartMark } from './options/cartesian';
  import type { ValueScale } from './options/scale';
  import { chartToneVar, type ChartTone } from './tones';

  /**
   * The spread per period, low to high (VIZ-2): the smallest and largest
   * bill each day, the fastest and slowest ticket time, with an optional
   * middle line (median or average). `band` for continuous periods, `bars`
   * for separate categories. Averages alone hide the spread; this shows it.
   * Draws with `cartesian` (+ `markers` for marks).
   */
  interface Props {
    label: string;
    description?: string;
    data: readonly RangeDatum[];
    lowLabel: string;
    highLabel: string;
    midLabel?: string;
    variant?: RangeVariant;
    tone?: ChartTone;
    scale?: ValueScale;
    marks?: readonly ChartMark[];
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
    lowLabel,
    highLabel,
    midLabel,
    variant = 'band',
    tone = 1,
    scale,
    marks,
    categories,
    categoryLabel,
    loading = false,
    error = null,
    emptyText,
    height = 'h-56',
    class: className,
  }: Props = $props();

  const mid = $derived(rangeHasMid({ data, midLabel }));
  const parts = $derived(partsFor(['cartesian'], { markers: rangeNeedsMarkers({ marks }) }));
  const legend = $derived([
    { key: 'range', label: `${lowLabel} – ${highLabel}`, colour: chartToneVar(tone) },
    ...(mid
      ? [{ key: 'mid', label: midLabel ?? '', colour: 'var(--foreground)', mark: 'line' as const }]
      : []),
  ]);
  const gap = (d: RangeDatum) => !rangeKnown(d);

  function readout(i: number): string {
    const d = data[i];
    if (!d) return '';
    const name = d.longLabel ?? d.label;
    if (gap(d)) return `${name} · ${m.ui_chart_no_data()}`;
    const out = [name, `${lowLabel} ${d.display.low}`, `${highLabel} ${d.display.high}`];
    if (mid && d.display.mid) out.push(`${midLabel} ${d.display.mid}`);
    return out.join(' · ');
  }

  function option(t: ChartTheme, size: ChartSize) {
    return rangeOption(t, {
      data,
      lowLabel,
      highLabel,
      midLabel,
      variant,
      tone,
      scale,
      marks,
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
  empty={data.every(gap)}
  count={data.length}
  {readout}
  {legend}
  class={className}
>
  {#snippet chart()}<EChart {parts} {option} class="{height} w-full" />{/snippet}
  {#snippet table()}
    <table>
      <caption>{label}</caption>
      <thead>
        <tr>
          <th scope="col">{categoryLabel ?? m.ui_chart_period()}</th>
          <th scope="col">{lowLabel}</th>
          {#if mid}<th scope="col">{midLabel}</th>{/if}
          <th scope="col">{highLabel}</th>
        </tr>
      </thead>
      <tbody>
        {#each data as d (d.id)}
          <tr>
            <th scope="row">{d.longLabel ?? d.label}</th>
            {#if gap(d)}
              <td colspan={mid ? 3 : 2}>{m.ui_chart_no_data()}</td>
            {:else}
              <td>{d.display.low}</td>
              {#if mid}<td>{d.display.mid ?? ''}</td>{/if}
              <td>{d.display.high}</td>
            {/if}
          </tr>
        {/each}
      </tbody>
    </table>
  {/snippet}
</ChartFrame>
