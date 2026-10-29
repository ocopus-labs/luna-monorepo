<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError, type ChartLegendItem } from './ChartFrame.svelte';
  import EChart from './engine/EChart.svelte';
  import { chartParts } from './engine/chart-parts';
  import type { ChartSize, ChartTheme } from './engine/theme';
  import { toneFill, type ChartAccent } from './engine/theme-kit';
  import { leftOutNote } from './legend';
  import type { ParallelAxis, ParallelGroup, ParallelItem } from './options/parallel';
  import { MAX_MEASURES, matrixMissing, scatterMatrixOption } from './options/scatter-matrix';

  /**
   * Every pair of 3 to 5 measures as its own small scatter (VIZ-5): styles
   * by price, margin and sell-through; outlets by covers, average bill and
   * food cost. Use it to look for **which two measures move together**
   * before picking one pair for a full `ScatterChart`. Each pair is drawn
   * once (the lower triangle).
   *
   * Measures are named along the bottom and the left, never hidden; dots are
   * coloured by `groups` (in the legend), `highlight` items in lime. An item
   * missing a figure is named in the note (its other pairs still draw).
   * Past 5 measures the panels are too small: the rest are named in the
   * note. The table and the ←/→ read-out give every item's figures; a tap
   * shows a dot's tooltip. Draws with `scatter`.
   */
  interface Props {
    label: string;
    description?: string;
    /** The measures (3 to 5; the same shape as `ParallelChart`'s axes). */
    axes: readonly ParallelAxis[];
    items: readonly ParallelItem[];
    groups?: readonly ParallelGroup[];
    highlight?: readonly string[];
    highlightLabel?: string;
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
    axes,
    items,
    groups = [],
    highlight = [],
    highlightLabel,
    tone = 3,
    itemLabel,
    loading = false,
    error = null,
    emptyText,
    class: className,
  }: Props = $props();

  const parts = [chartParts.scatter];
  const drawn = $derived(axes.slice(0, MAX_MEASURES));
  const missing = $derived(matrixMissing(items, drawn));
  const note = $derived(
    [
      leftOutNote(missing.map((label) => ({ label }))),
      axes.length > MAX_MEASURES
        ? m.ui_chart_measures_left_out({
            names: axes
              .slice(MAX_MEASURES)
              .map((a) => a.label)
              .join(', '),
          })
        : null,
    ]
      .filter(Boolean)
      .join(' · ') || null,
  );
  const legend = $derived<ChartLegendItem[]>([
    ...groups
      .filter((g) => items.some((r) => r.group === g.key))
      .map((g) => ({ key: g.key, label: g.label, colour: toneFill(g.tone), mark: 'dot' as const })),
    ...(highlight.length && highlightLabel
      ? [{ key: '__hl', label: highlightLabel, colour: 'var(--primary)', mark: 'dot' as const }]
      : []),
  ]);

  function readout(i: number): string {
    const r = items[i];
    if (!r) return '';
    return [r.label, ...drawn.map((a) => `${a.label} ${r.display[a.key] ?? ''}`)].join(' · ');
  }

  function option(t: ChartTheme, size: ChartSize) {
    return scatterMatrixOption(t, { axes: drawn, items, groups, highlight, tone }, size);
  }
</script>

<ChartFrame
  {label}
  {description}
  height="h-96"
  {loading}
  {error}
  {emptyText}
  empty={items.length === 0 || drawn.length < 2}
  count={items.length}
  {readout}
  {legend}
  {note}
  class={className}
>
  {#snippet chart()}
    <div class="mx-auto aspect-[6/5] max-h-[36rem] w-full max-w-2xl">
      <EChart {parts} {option} class="h-full w-full" />
    </div>
  {/snippet}
  {#snippet table()}
    <table>
      <caption>{label}</caption>
      <thead>
        <tr>
          <th scope="col">{itemLabel ?? m.ui_chart_item()}</th>
          {#each drawn as a (a.key)}<th scope="col">{a.label}</th>{/each}
        </tr>
      </thead>
      <tbody>
        {#each items as r (r.id)}
          <tr>
            <th scope="row">{r.label}</th>
            {#each drawn as a (a.key)}<td>{r.display[a.key] ?? ''}</td>{/each}
          </tr>
        {/each}
      </tbody>
    </table>
  {/snippet}
</ChartFrame>
