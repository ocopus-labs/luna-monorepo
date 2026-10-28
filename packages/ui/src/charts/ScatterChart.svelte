<script lang="ts" module>
  import type {
    ScatterGroup as ScatterGroupOf,
    ScatterPoint as ScatterPointOf,
  } from './options/scatter';

  export type ScatterPoint = ScatterPointOf;
  export type ScatterGroup = ScatterGroupOf;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError } from './ChartFrame.svelte';
  import EChart from './engine/EChart.svelte';
  import { partsFor } from './engine/chart-parts';
  import type { ChartTheme } from './engine/theme';
  import { scatterNeedsMarkers, scatterOption } from './options/scatter';
  import type { ChartMark } from './options/cartesian';
  import type { ValueScale } from './options/scale';
  import { chartToneVar } from './tones';

  /**
   * Two figures per item (VIZ-2): is there a relation, and which items
   * stand apart (dish price against units sold, bill size against minutes
   * at the table). With `size` on the points it is a bubble chart: the dot's
   * area follows the third figure. Groups are tones in a fixed order, never
   * cycled. Over 2,000 dots draw in one pass. Draws with the `scatter` part
   * only (no bar or line registered), + `markers` for average lines and
   * `zoom` for zoom. The arrow keys step through the items in the order
   * given.
   */
  interface Props {
    label: string;
    description?: string;
    points: readonly ScatterPoint[];
    groups: readonly ScatterGroup[];
    /** Axis and column names ("Price", "Sold"). */
    xLabel: string;
    yLabel: string;
    /** Name of the bubble size figure ("Revenue"). */
    sizeLabel?: string;
    xScale?: ValueScale;
    yScale?: ValueScale;
    marks?: readonly (ChartMark & { axis?: 'x' | 'y' })[];
    zoom?: boolean;
    /** Row header of the text equivalent ("Dish"). */
    itemLabel?: string;
    loading?: boolean;
    error?: ChartError | null;
    emptyText?: string;
    height?: string;
    class?: string;
  }

  let {
    label,
    description,
    points,
    groups,
    xLabel,
    yLabel,
    sizeLabel,
    xScale,
    yScale,
    marks,
    zoom = false,
    itemLabel,
    loading = false,
    error = null,
    emptyText,
    height = 'h-64',
    class: className,
  }: Props = $props();

  const parts = $derived(partsFor(['scatter'], { markers: scatterNeedsMarkers({ marks }), zoom }));
  const sized = $derived(!!sizeLabel && points.some((p) => p.size !== undefined));
  const legend = $derived(
    groups.map((g) => ({
      key: g.key,
      label: g.label,
      colour: chartToneVar(g.tone),
      mark: 'dot' as const,
    })),
  );
  const groupLabel = (key: string | undefined) =>
    groups.find((g) => g.key === (key ?? groups[0]?.key))?.label ?? '';

  function readout(i: number): string {
    const p = points[i];
    if (!p) return '';
    const out = [p.label, `${xLabel} ${p.display.x}`, `${yLabel} ${p.display.y}`];
    if (sized && p.display.size) out.push(`${sizeLabel} ${p.display.size}`);
    if (groups.length > 1) out.push(groupLabel(p.group));
    return out.join(' · ');
  }

  function option(t: ChartTheme) {
    return scatterOption(t, {
      points,
      groups,
      xLabel,
      yLabel,
      sizeLabel,
      xScale,
      yScale,
      marks,
      zoom,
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
  empty={points.length === 0 || groups.length === 0}
  count={points.length}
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
          <th scope="col">{itemLabel ?? m.ui_chart_item()}</th>
          {#if groups.length > 1}<th scope="col">{m.ui_chart_group()}</th>{/if}
          <th scope="col">{xLabel}</th>
          <th scope="col">{yLabel}</th>
          {#if sized}<th scope="col">{sizeLabel}</th>{/if}
        </tr>
      </thead>
      <tbody>
        {#each points as p (p.id)}
          <tr>
            <th scope="row">{p.label}</th>
            {#if groups.length > 1}<td>{groupLabel(p.group)}</td>{/if}
            <td>{p.display.x}</td>
            <td>{p.display.y}</td>
            {#if sized}<td>{p.display.size ?? ''}</td>{/if}
          </tr>
        {/each}
      </tbody>
    </table>
  {/snippet}
</ChartFrame>
