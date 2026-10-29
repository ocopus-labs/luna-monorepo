<script lang="ts" module>
  import type {
    ParallelAxis as ParallelAxisOf,
    ParallelGroup as ParallelGroupOf,
    ParallelItem as ParallelItemOf,
  } from './options/parallel';

  export type ParallelAxis = ParallelAxisOf;
  export type ParallelGroup = ParallelGroupOf;
  export type ParallelItem = ParallelItemOf;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError, type ChartLegendItem } from './ChartFrame.svelte';
  import EChart from './engine/EChart.svelte';
  import { chartParts } from './engine/chart-parts';
  import type { ChartSize, ChartTheme } from './engine/theme';
  import { toneFill, type ChartAccent } from './engine/theme-kit';
  import { leftOutNote } from './legend';
  import { MAX_LINES, parallelOption, parallelRows } from './options/parallel';

  /**
   * Many items across 3 to 7 measures at once (VIZ-5): outlets by sales,
   * average bill, covers, food cost and rating; styles by price, margin,
   * sell-through and returns. Use it to find the **shape** of a group
   * (which outlets are high on sales but low on rating), and drag along an
   * axis to keep only the lines in that range. For two measures use
   * `ScatterChart`; for one figure per item, rank them (`BarChart`).
   *
   * Every axis is named and runs from its own low to high (`invert` flips a
   * lower-is-better one, so up is always better, said in its name); lines
   * are coloured by `groups` (in the legend), `highlight` items in lime. An
   * item missing a figure is named in the note. The table and the ←/→
   * read-out give every item's figures; a tap shows a line's tooltip. Draws
   * with `multi`.
   */
  interface Props {
    label: string;
    description?: string;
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
    height?: string;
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
    height = 'h-80',
    class: className,
  }: Props = $props();

  const parts = [chartParts.multi];
  const model = $derived(parallelRows(items, axes));
  const note = $derived(
    [
      leftOutNote(model.leftOut.map((label) => ({ label }))),
      model.rows.length > MAX_LINES ? m.ui_chart_too_many_lines({ max: String(MAX_LINES) }) : null,
    ]
      .filter(Boolean)
      .join(' · ') || null,
  );
  const legend = $derived<ChartLegendItem[]>([
    ...groups
      .filter((g) => model.rows.some((r) => r.group === g.key))
      .map((g) => ({
        key: g.key,
        label: g.label,
        colour: toneFill(g.tone),
        mark: 'line' as const,
      })),
    ...(highlight.length && highlightLabel
      ? [{ key: '__hl', label: highlightLabel, colour: 'var(--primary)', mark: 'line' as const }]
      : []),
  ]);

  function readout(i: number): string {
    const r = model.rows[i];
    if (!r) return '';
    return [r.label, ...axes.map((a) => `${a.label} ${r.display[a.key] ?? ''}`)].join(' · ');
  }

  function option(t: ChartTheme, size: ChartSize) {
    return parallelOption(t, {
      axes,
      rows: model.rows,
      groups,
      highlight,
      tone,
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
  empty={model.rows.length === 0 || axes.length < 2}
  count={model.rows.length}
  {readout}
  {legend}
  {note}
  class={className}
>
  {#snippet chart()}<EChart {parts} {option} class="{height} w-full" />{/snippet}
  {#snippet table()}
    <table>
      <caption>{label}</caption>
      <thead>
        <tr>
          <th scope="col">{itemLabel ?? m.ui_chart_item()}</th>
          {#each axes as a (a.key)}<th scope="col">{a.label}</th>{/each}
        </tr>
      </thead>
      <tbody>
        {#each model.rows as r (r.id)}
          <tr>
            <th scope="row">{r.label}</th>
            {#each axes as a (a.key)}<td>{r.display[a.key] ?? ''}</td>{/each}
          </tr>
        {/each}
      </tbody>
    </table>
  {/snippet}
</ChartFrame>
