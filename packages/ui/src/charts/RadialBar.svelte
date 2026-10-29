<script lang="ts" module>
  import type { RadialBarItem as RadialBarItemOf } from './options/radial-bar';

  export type RadialBarItem = RadialBarItemOf;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError } from './ChartFrame.svelte';
  import EChart from './engine/EChart.svelte';
  import { chartParts } from './engine/chart-parts';
  import type { ChartSize, ChartTheme } from './engine/theme';
  import { toneFill, type ChartAccent } from './engine/theme-kit';
  import { radialBarOption, radialRows } from './options/radial-bar';

  /**
   * A few items, each against its own target (VIZ-3): outlets against
   * their sales targets this month, stations against their ticket goal.
   * Concentric rings, 270° = 100 % of the item's target (a ring past it
   * stays full; its share says how far). Rings that reached their target are lime, the rest one
   * tone; the legend says which is which, and every ring is named with its
   * share at its start. At most 6 rings: for more, `BulletChart`. ←/→ read
   * each item. Draws with `cartesian` + `radial`.
   */
  interface Props {
    label: string;
    description?: string;
    items: readonly RadialBarItem[];
    tone?: ChartAccent;
    itemLabel?: string;
    loading?: boolean;
    error?: ChartError | null;
    emptyText?: string;
    class?: string;
  }

  let {
    label,
    description,
    items,
    tone = 3,
    itemLabel,
    loading = false,
    error = null,
    emptyText,
    class: className,
  }: Props = $props();

  const parts = [chartParts.cartesian, chartParts.radial];
  const rows = $derived(radialRows(items));
  const legend = $derived([
    { key: 'below', label: m.ui_chart_below_target(), colour: toneFill(tone) },
    { key: 'reached', label: m.ui_chart_reached_target(), colour: 'var(--primary)' },
  ]);
  const status = (reached: boolean) =>
    reached ? m.ui_chart_reached_target() : m.ui_chart_below_target();

  function readout(i: number): string {
    const r = rows[i];
    if (!r) return '';
    return [r.label, r.display, m.ui_chart_of_target({ pct: r.ratioText }), status(r.reached)].join(
      ' · ',
    );
  }

  function option(t: ChartTheme, size: ChartSize) {
    return radialBarOption(t, { rows, tone }, size);
  }
</script>

<ChartFrame
  {label}
  {description}
  height="h-72"
  {loading}
  {error}
  {emptyText}
  empty={rows.length === 0}
  count={rows.length}
  {readout}
  {legend}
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
          <th scope="col">{itemLabel ?? m.ui_chart_item()}</th>
          <th scope="col">{m.ui_chart_actual()}</th>
          <th scope="col">{m.ui_chart_target()}</th>
          <th scope="col">{m.ui_chart_share()}</th>
          <th scope="col">{m.ui_chart_status()}</th>
        </tr>
      </thead>
      <tbody>
        {#each rows as r (r.id)}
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
