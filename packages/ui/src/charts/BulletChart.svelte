<script lang="ts" module>
  import type { BulletRow as BulletRowOf } from './options/bullet';

  export type BulletRow = BulletRowOf;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError, type ChartLegendItem } from './ChartFrame.svelte';
  import EChart from './engine/EChart.svelte';
  import { chartParts } from './engine/chart-parts';
  import type { ChartSize, ChartTheme } from './engine/theme';
  import { toneFill, type ChartAccent } from './engine/theme-kit';
  import type { ValueScale } from './options/scale';
  import { BULLET_ROW, bandAlpha, bulletOption, bulletRows } from './options/bullet';

  /**
   * Figures against their targets, row by row on one axis (VIZ-3, after
   * Stephen Few): sales to target by outlet, this month's spend against
   * budget by head, covers against capacity by service. Per row a thin bar
   * (lime once it reached the target), a dark tick at the target and
   * optional grey `bands` behind (their meaning in `bandLabels`, in the
   * legend). Each row is named with its share of the target. The compact
   * way to show many targets; for one big KPI use `GaugeChart`, in a Kpi
   * tile `ProgressRing`. All rows share the axis, so one unit (and one
   * currency) per chart. ←/→ read each row. Draws with `cartesian` +
   * `scatter`.
   */
  interface Props {
    label: string;
    description?: string;
    rows: readonly BulletRow[];
    scale?: ValueScale;
    tone?: ChartAccent;
    /** Words for the bands, lowest first ("Behind", "Close", "On track"). */
    bandLabels?: readonly string[];
    itemLabel?: string;
    loading?: boolean;
    error?: ChartError | null;
    emptyText?: string;
    class?: string;
  }

  let {
    label,
    description,
    rows,
    scale,
    tone = 3,
    bandLabels = [],
    itemLabel,
    loading = false,
    error = null,
    emptyText,
    class: className,
  }: Props = $props();

  const parts = [chartParts.cartesian, chartParts.scatter];
  const model = $derived(bulletRows(rows));
  const height = $derived(model.length * BULLET_ROW + 28);
  const status = (reached: boolean) =>
    reached ? m.ui_chart_reached_target() : m.ui_chart_below_target();
  const legend = $derived<ChartLegendItem[]>([
    { key: 'below', label: m.ui_chart_below_target(), colour: toneFill(tone) },
    { key: 'reached', label: m.ui_chart_reached_target(), colour: 'var(--primary)' },
    { key: 'target', label: m.ui_chart_target(), colour: 'var(--foreground)', mark: 'line' },
    ...bandLabels.slice(0, 3).map((b, i) => ({
      key: `band${i}`,
      label: b,
      colour: `color-mix(in oklab, var(--muted-foreground) ${Math.round(bandAlpha(i) * 100)}%, transparent)`,
    })),
  ]);

  function readout(i: number): string {
    const r = model[i];
    if (!r) return '';
    return [
      r.label,
      r.display,
      m.ui_chart_target_value({ value: r.targetDisplay }),
      m.ui_chart_of_target({ pct: r.ratioText }),
    ].join(' · ');
  }

  function option(t: ChartTheme, size: ChartSize) {
    return bulletOption(t, { rows: model, scale, tone }, size);
  }
</script>

<ChartFrame
  {label}
  {description}
  height="h-48"
  {loading}
  {error}
  {emptyText}
  empty={model.length === 0}
  count={model.length}
  {readout}
  {legend}
  class={className}
>
  {#snippet chart()}
    <div style:height="{height}px"><EChart {parts} {option} class="h-full w-full" /></div>
  {/snippet}
  {#snippet table()}
    <table>
      <caption>{label}</caption>
      <thead>
        <tr>
          <th scope="col">{itemLabel ?? m.ui_chart_item()}</th>
          <th scope="col">{m.ui_chart_actual()}</th>
          <th scope="col">{m.ui_chart_target()}</th>
          <th scope="col">{m.ui_chart_share()}</th>
          <th scope="col">{m.ui_chart_status()}</th>
        </tr>
      </thead>
      <tbody>
        {#each model as r (r.id)}
          <tr>
            <th scope="row">{r.label}</th>
            <td>{r.display}</td>
            <td>{r.targetDisplay}</td>
            <td>{r.ratioText}</td>
            <td>{status(r.reached)}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/snippet}
</ChartFrame>
