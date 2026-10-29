<script lang="ts" module>
  import type { RoseDatum as RoseDatumOf } from './options/rose';

  export type RoseDatum = RoseDatumOf;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError } from './ChartFrame.svelte';
  import { leftOutNote } from './legend';
  import EChart from './engine/EChart.svelte';
  import { chartParts } from './engine/chart-parts';
  import type { ChartSize, ChartTheme } from './engine/theme';
  import { toneFill, type ChartAccent } from './engine/theme-kit';
  import { validPart } from './options/parts';
  import { roseOption } from './options/rose';

  /**
   * A figure around a cycle (VIZ-3): orders by hour of the day, covers by
   * weekday, the shape of a day at a glance. Petals in the caller's order,
   * area-true (a petal's area follows the figure), one tone with the
   * caller's `highlight` (the peak) in lime and named in the legend. Every
   * category is named around the rim (a regular stride when they don't fit).
   * For exact comparison use `BarChart`; for when in the week × hour, the
   * `Heatmap`. ←/→ read each category. Draws with `cartesian` + `radial`.
   */
  interface Props {
    label: string;
    description?: string;
    data: readonly RoseDatum[];
    tone?: ChartAccent;
    /** Ids drawn in lime (the peak hour). */
    highlight?: readonly string[];
    /** Legend words for the lime petals ("Busiest hour"). */
    highlightLabel?: string;
    valueLabel?: string;
    /** Row header of the table ("Hour"). */
    categoryLabel?: string;
    loading?: boolean;
    error?: ChartError | null;
    emptyText?: string;
    class?: string;
  }

  let {
    label,
    description,
    data,
    tone = 3,
    highlight = [],
    highlightLabel,
    valueLabel,
    categoryLabel,
    loading = false,
    error = null,
    emptyText,
    class: className,
  }: Props = $props();

  const parts = [chartParts.cartesian, chartParts.radial];
  const note = $derived(leftOutNote(data.filter((d) => !validPart(d.value))));
  const legend = $derived(
    highlight.length && highlightLabel
      ? [
          { key: 'all', label: valueLabel ?? m.ui_chart_value(), colour: toneFill(tone) },
          { key: 'hl', label: highlightLabel, colour: 'var(--primary)' },
        ]
      : [],
  );

  function readout(i: number): string {
    const d = data[i];
    if (!d) return '';
    const out = [d.longLabel ?? d.label, d.display];
    if (highlightLabel && highlight.includes(d.id)) out.push(highlightLabel);
    return out.join(' · ');
  }

  function option(t: ChartTheme, size: ChartSize) {
    return roseOption(t, { data, tone, highlight, valueLabel }, size);
  }
</script>

<ChartFrame
  {label}
  {description}
  height="h-72"
  {loading}
  {error}
  {emptyText}
  empty={!data.some((d) => validPart(d.value) && d.value > 0)}
  count={data.length}
  {readout}
  {legend}
  {note}
  class={className}
>
  {#snippet chart()}
    <div class="mx-auto aspect-square w-full max-w-80">
      <EChart {parts} {option} class="aspect-square w-full" />
    </div>
  {/snippet}
  {#snippet table()}
    <table>
      <caption>{label}</caption>
      <thead>
        <tr>
          <th scope="col">{categoryLabel ?? m.ui_chart_period()}</th>
          <th scope="col">{valueLabel ?? m.ui_chart_value()}</th>
        </tr>
      </thead>
      <tbody>
        {#each data as d (d.id)}
          <tr>
            <th scope="row">{d.longLabel ?? d.label}</th>
            <td>{d.display}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/snippet}
</ChartFrame>
