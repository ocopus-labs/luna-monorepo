<script lang="ts" module>
  import type { TreemapItem as TreemapItemOf } from './options/treemap';

  export type TreemapItem = TreemapItemOf;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import Button from '../button/Button.svelte';
  import Icon from '../icons/Icon.svelte';
  import ChartFrame, { type ChartError } from './ChartFrame.svelte';
  import { leftOutNote } from './legend';
  import EChart from './engine/EChart.svelte';
  import { chartParts } from './engine/chart-parts';
  import type { ChartSize, ChartTheme } from './engine/theme';
  import type { ChartTone } from './tones';
  import type { ValueScale } from './options/scale';
  import { scaleText } from './options/parts';
  import { treemapLeftOut, treemapModel, treemapRows } from './options/treemap';
  import { treemapOption } from './options/treemap-layout';

  /**
   * A total cut into tiles by size (VIZ-3): stock value by category, sales
   * by dish, a category's dishes inside it. For many parts (8 to 40) where a
   * donut would be slivers; for a few parts use `DonutChart`, for a ranking
   * `BarList`.
   *
   * Flat (one tone, stronger for bigger tiles) or one level of groups
   * (`children`: a header strip and a tone per group). Tap a group to see
   * only its items; "Back to …" above the map goes back. The layout is our
   * own (squarified), so every tile is measured before it is drawn: a tile
   * too small for its name and figure at this size goes into a grey "Other"
   * (its items named in its tooltip), and the map is laid out again. Names
   * wrap by words. The table lists every item with its group and share.
   * Items without a figure or below zero are left out and said so. ←/→ read
   * each item. Draws with the `custom` part only.
   */
  interface Props {
    label: string;
    description?: string;
    items: readonly TreemapItem[];
    scale?: ValueScale;
    /** The one tone of a flat map (default chart-1). */
    tone?: ChartTone;
    /** Column name of the figure ("Stock value"). */
    valueLabel?: string;
    itemLabel?: string;
    /** Name of the whole map on the way back ("All stock"). */
    rootLabel?: string;
    loading?: boolean;
    error?: ChartError | null;
    emptyText?: string;
    height?: string;
    class?: string;
  }

  let {
    label,
    description,
    items,
    scale,
    tone,
    valueLabel,
    itemLabel,
    rootLabel,
    loading = false,
    error = null,
    emptyText,
    height = 'h-80',
    class: className,
  }: Props = $props();

  const parts = [chartParts.custom];
  const rows = $derived(treemapRows(items, scale));
  const grouped = $derived(items.some((d) => d.children?.length));
  const note = $derived(leftOutNote(treemapLeftOut(items)));
  // No share folding here: the layout folds by measured size.
  const model = $derived(
    treemapModel({ items, scale, tone, minShare: 0, maxGroups: 8, maxTiles: 40, maxChildren: 24 }),
  );
  let focus = $state<string | null>(null);
  const focused = $derived(focus ? model.nodes.find((n) => n.id === focus) : undefined);

  function onItemClick(data: unknown) {
    if (!grouped || focus) return;
    const id = String((data as { id?: string } | undefined)?.id ?? '').split('/')[0];
    if (model.nodes.some((n) => n.id === id && n.children?.length)) focus = id ?? null;
  }

  function readout(i: number): string {
    const r = rows[i];
    if (!r) return '';
    return [r.group ? `${r.group} › ${r.label}` : r.label, r.display, r.shareText].join(' · ');
  }

  function option(t: ChartTheme, size: ChartSize) {
    return treemapOption(
      t,
      { model, focus: focused?.id ?? null, format: scaleText(scale), valueLabel },
      size,
    );
  }
</script>

<ChartFrame
  {label}
  {description}
  {height}
  {loading}
  {error}
  {emptyText}
  empty={rows.length === 0}
  count={rows.length}
  {readout}
  {note}
  class={className}
>
  {#snippet toolbar()}
    {#if focused}
      <div class="flex min-h-10 items-center gap-1 text-sm">
        <Button variant="ghost" size="sm" class="-ml-2" onclick={() => (focus = null)}>
          <Icon name="chevron-left" size={16} />{rootLabel ?? m.ui_chart_all()}
        </Button>
        <span class="text-muted-foreground" aria-hidden="true">/</span>
        <span class="font-medium" aria-current="true">{focused.label} · {focused.display}</span>
      </div>
    {/if}
  {/snippet}
  {#snippet chart()}<EChart {parts} {option} {onItemClick} class="{height} w-full" />{/snippet}
  {#snippet table()}
    <table>
      <caption>{label}</caption>
      <thead>
        <tr>
          {#if grouped}<th scope="col">{m.ui_chart_group()}</th>{/if}
          <th scope="col">{itemLabel ?? m.ui_chart_item()}</th>
          <th scope="col">{valueLabel ?? m.ui_chart_value()}</th>
          <th scope="col">{m.ui_chart_share()}</th>
        </tr>
      </thead>
      <tbody>
        {#each rows as r (r.id)}
          <tr>
            {#if grouped}<td>{r.group ?? ''}</td>{/if}
            <th scope="row">{r.label}</th>
            <td>{r.display}</td>
            <td>{r.shareText}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/snippet}
</ChartFrame>
