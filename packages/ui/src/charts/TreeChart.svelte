<script lang="ts" module>
  import type { TreeDatum as TreeDatumOf, TreeLayout as TreeLayoutOf } from './options/tree';

  export type TreeDatum = TreeDatumOf;
  export type TreeLayout = TreeLayoutOf;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError, type ChartLegendItem } from './ChartFrame.svelte';
  import EChart from './engine/EChart.svelte';
  import { chartParts } from './engine/chart-parts';
  import type { ChartSize, ChartTheme } from './engine/theme';
  import { chartToneVar, type ChartTone } from './tones';
  import {
    MAX_CHILDREN,
    radialRoom,
    radialTreeModel,
    treeHeight,
    treeNoFigure,
    treeModel,
    treeOption,
    treeRows,
  } from './options/tree';

  /**
   * A hierarchy as a tree (VIZ-4): the menu's sections, categories and
   * items; a chain's regions and outlets; a chart of accounts. Use it for
   * "what sits under what"; for "how big is each part" use `TreemapChart`
   * or `SunburstChart`.
   *
   * `horizontal` (default) reads left to right and **grows with the tree**,
   * so no two names touch; `radial` fits a square and folds further. A node
   * with more than `maxChildren` (10) children shows the biggest (or the
   * first, without figures) and one grey "+N more" (named in its tooltip).
   * Every node is named beside its dot; leaves carry their figure. Lime
   * marks only the `highlight` nodes, with `highlightLabel` in the legend.
   * The table lists every node with the path above it; ←/→ read each node;
   * a tap shows its tooltip. Draws with the `hierarchy` part.
   */
  interface Props {
    label: string;
    description?: string;
    root: TreeDatum;
    layout?: TreeLayout;
    maxChildren?: number;
    /** The dots' tone (default a quiet grey, so lime `highlight` stands out). */
    tone?: ChartTone;
    /** Node ids drawn in lime (what matters: out of stock, best seller). */
    highlight?: readonly string[];
    /** Legend words for the lime nodes. */
    highlightLabel?: string;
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
    root,
    layout = 'horizontal',
    maxChildren = MAX_CHILDREN,
    tone = 'muted',
    highlight = [],
    highlightLabel,
    valueLabel,
    itemLabel,
    loading = false,
    error = null,
    emptyText,
    class: className,
  }: Props = $props();

  const parts = [chartParts.hierarchy];
  const rows = $derived(treeRows(root));
  const missing = $derived(treeNoFigure(root));
  const note = $derived(
    missing.length ? m.ui_chart_no_figure({ names: missing.map((d) => d.label).join(', ') }) : null,
  );
  const model = $derived(treeModel({ root, maxChildren, highlight }));
  // Horizontal: the box grows with the leaves. Radial: a square, folded to fit.
  const px = $derived(layout === 'radial' ? undefined : treeHeight(model));
  const legend = $derived<ChartLegendItem[]>(
    highlight.length && highlightLabel
      ? [
          {
            key: 'node',
            label: itemLabel ?? m.ui_chart_item(),
            colour: chartToneVar(tone),
            mark: 'dot',
          },
          { key: 'hl', label: highlightLabel, colour: 'var(--primary)', mark: 'dot' },
        ]
      : [],
  );

  function readout(i: number): string {
    const r = rows[i];
    if (!r) return '';
    return [r.under ? `${r.under} › ${r.label}` : r.label, r.display].filter(Boolean).join(' · ');
  }

  function option(t: ChartTheme, size: ChartSize) {
    const input = { root, maxChildren, highlight };
    const drawn =
      layout === 'radial'
        ? radialTreeModel(input, size, radialRoom(t, treeModel(input), size).right)
        : model;
    return treeOption(t, { model: drawn, layout, tone, valueLabel }, size);
  }
</script>

<ChartFrame
  {label}
  {description}
  height={layout === 'radial' ? 'h-96' : 'h-56'}
  {loading}
  {error}
  {emptyText}
  empty={rows.length === 0}
  count={rows.length}
  {readout}
  {legend}
  {note}
  class={className}
>
  {#snippet chart()}
    {#if layout === 'radial'}
      <div class="mx-auto aspect-square w-full max-w-xl">
        <EChart {parts} {option} class="h-full w-full" />
      </div>
    {:else}
      <div style:height="{px}px"><EChart {parts} {option} class="h-full w-full" /></div>
    {/if}
  {/snippet}
  {#snippet table()}
    <table>
      <caption>{label}</caption>
      <thead>
        <tr>
          <th scope="col">{m.ui_chart_under()}</th>
          <th scope="col">{itemLabel ?? m.ui_chart_item()}</th>
          <th scope="col">{valueLabel ?? m.ui_chart_value()}</th>
        </tr>
      </thead>
      <tbody>
        {#each rows as r (r.id)}
          <tr>
            <td>{r.under}</td>
            <th scope="row">{r.label}</th>
            <td>{r.display}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/snippet}
</ChartFrame>
