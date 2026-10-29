<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError } from './ChartFrame.svelte';
  import { leftOutNote } from './legend';
  import PartLegend from './PartLegend.svelte';
  import EChart from './engine/EChart.svelte';
  import { chartParts } from './engine/chart-parts';
  import type { ChartSize, ChartTheme } from './engine/theme';
  import type { ValueScale } from './options/scale';
  import { minSliceShare, sunburstOption } from './options/sunburst';
  import { treemapLeftOut, treemapModel, treemapRows, type TreemapItem } from './options/treemap';

  /**
   * Two rings of one total (VIZ-3): categories inside, their items outside
   * (sales by category → dish, expenses by head → vendor). For "which group,
   * and what inside it" at a glance; for exact comparison use a grouped
   * `TreemapChart` or a table.
   *
   * The inner ring is the groups in full tone (at most 6, then a grey
   * "Other"), named in the legend beside the chart with figure and share;
   * the outer ring is each group's items in tints of its tone, each named
   * along its slice. Items too thin for a line of text at the box's size go
   * into their group's grey "Other" (named in its tooltip); the table lists
   * every item. ←/→ read each item. Draws with the `hierarchy` part.
   */
  interface Props {
    label: string;
    description?: string;
    /** Groups with `children` (one level). */
    items: readonly TreemapItem[];
    scale?: ValueScale;
    valueLabel?: string;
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
    scale,
    valueLabel,
    itemLabel,
    loading = false,
    error = null,
    emptyText,
    class: className,
  }: Props = $props();

  const parts = [chartParts.hierarchy];
  const rows = $derived(treemapRows(items, scale));
  // Groups fold into "Other" at a fixed 3 %, so the legend never depends on the box.
  const GROUP_SHARE = 0.03;
  const legend = $derived(
    treemapModel({ items, scale, minShare: GROUP_SHARE, groupMinShare: GROUP_SHARE }).nodes,
  );
  const note = $derived(leftOutNote(treemapLeftOut(items)));

  function readout(i: number): string {
    const r = rows[i];
    if (!r) return '';
    return [r.group ? `${r.group} › ${r.label}` : r.label, r.display, r.shareText].join(' · ');
  }

  function option(t: ChartTheme, size: ChartSize) {
    const model = treemapModel({
      items,
      scale,
      minShare: minSliceShare(size),
      groupMinShare: GROUP_SHARE,
    });
    return sunburstOption(t, { model, valueLabel }, size);
  }
</script>

<ChartFrame
  {label}
  {description}
  height="h-64"
  {loading}
  {error}
  {emptyText}
  empty={rows.length === 0}
  count={rows.length}
  {readout}
  {note}
  class={className}
>
  {#snippet chart()}
    <div class="@container">
      <div class="flex flex-col items-center gap-5 @lg:flex-row @lg:gap-8">
        <div class="aspect-square w-full max-w-80 shrink-0 @lg:w-80">
          <EChart {parts} {option} class="aspect-square w-full" />
        </div>
        <PartLegend slices={legend} class="w-full max-w-xs @lg:flex-1" />
      </div>
    </div>
  {/snippet}
  {#snippet table()}
    <table>
      <caption>{label}</caption>
      <thead>
        <tr>
          <th scope="col">{m.ui_chart_group()}</th>
          <th scope="col">{itemLabel ?? m.ui_chart_item()}</th>
          <th scope="col">{valueLabel ?? m.ui_chart_value()}</th>
          <th scope="col">{m.ui_chart_share()}</th>
        </tr>
      </thead>
      <tbody>
        {#each rows as r (r.id)}
          <tr>
            <td>{r.group ?? ''}</td>
            <th scope="row">{r.label}</th>
            <td>{r.display}</td>
            <td>{r.shareText}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/snippet}
</ChartFrame>
