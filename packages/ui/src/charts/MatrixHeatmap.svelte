<script lang="ts" module>
  import type {
    MatrixAxisItem as MatrixAxisItemOf,
    MatrixCell as MatrixCellOf,
    MatrixState as MatrixStateOf,
  } from './options/matrix';

  export type MatrixAxisItem = MatrixAxisItemOf;
  export type MatrixCell = MatrixCellOf;
  export type MatrixState = MatrixStateOf;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError } from './ChartFrame.svelte';
  import ScaleLegend, { type ScaleLegendState } from './ScaleLegend.svelte';
  import EChart from './engine/EChart.svelte';
  import { chartParts } from './engine/chart-parts';
  import type { ChartTheme } from './engine/theme';
  import type { ChartAccent } from './engine/theme-kit';
  import { pageTextWidth } from './engine/text-measure';
  import { leftOutNote } from './legend';
  import { matrixCellText, matrixModel, rampSteps } from './options/matrix';
  import { scaleText } from './options/parts';
  import type { ValueScale } from './options/scale';
  import { sceneOption } from './options/scene';

  /**
   * A figure for every row × column, on the chart engine (VIZ-5): size ×
   * colour sell-through on a product, outlet × weekday sales, category ×
   * month. The markup `Heatmap` stays for weekday × hour.
   *
   * Readable by construction (`options/matrix.ts`): every row and column is
   * named (column names wrap or turn 45°, never hidden), cells keep 28 px
   * and a wide grid scrolls sideways in its own box while the colour scale
   * stays in view above it. Colour is one tone at stepped alpha, or
   * diverging around a real `midpoint`; `out` (sold out) is soft red, `off`
   * (not sold in this size) hatched, no figure the quiet grey: each named in
   * the scale. A cell's figure is written in it when it fits, and always in
   * the tooltip (hover or tap), the read-out (arrow keys, ↑/↓ a row) and the
   * table. Draws with the `custom` part.
   */
  interface Props {
    label: string;
    description?: string;
    rows: readonly MatrixAxisItem[];
    columns: readonly MatrixAxisItem[];
    /** `cells[row][column]`. */
    cells: readonly (readonly (MatrixCell | null | undefined)[])[];
    /** What a cell's figure is ("Sell-through"), in the scale and tooltip. */
    valueLabel?: string;
    /** How the scale's end figures read (the cells use the caller's `display`). */
    scale?: ValueScale;
    min?: number;
    max?: number;
    /** A real midpoint (variance 0, target 100): the ramp diverges around it. */
    midpoint?: number;
    tone?: ChartAccent;
    outLabel?: string;
    offLabel?: string;
    noneLabel?: string;
    /** Ring this cell (ids). */
    selected?: { row: string; column: string } | null;
    /** A tap on a cell (also reachable from the table's row and column names on the page). */
    onCellClick?: (row: string, column: string) => void;
    /** Header of the rows' column in the table ("Size"). */
    rowLabel?: string;
    loading?: boolean;
    error?: ChartError | null;
    emptyText?: string;
    class?: string;
  }

  let {
    label,
    description,
    rows,
    columns,
    cells,
    valueLabel,
    scale,
    min,
    max,
    midpoint,
    tone = 3,
    outLabel,
    offLabel,
    noneLabel,
    selected = null,
    onCellClick,
    rowLabel,
    loading = false,
    error = null,
    emptyText,
    class: className,
  }: Props = $props();

  const parts = [chartParts.custom];
  const states = $derived({
    out: outLabel ?? m.ui_chart_sold_out(),
    off: offLabel ?? m.ui_chart_not_sold(),
    none: noneLabel ?? m.ui_chart_no_data(),
  });
  const valueWord = $derived(valueLabel ?? m.ui_chart_value());
  let width = $state(0);
  const model = $derived(
    matrixModel(
      { rows, columns, cells, tone, states, selected, min, max, midpoint },
      width || 640,
      pageTextWidth(),
      valueWord,
    ),
  );
  const fmt = $derived(scaleText(scale));
  const steps = $derived(rampSteps(model.scale, tone).map((s) => s.fill));
  const legendStates = $derived<ScaleLegendState[]>([
    ...(model.shows.out
      ? [{ key: 'out', label: states.out, fill: { kind: 'soft', status: 'destructive' } } as const]
      : []),
    ...(model.shows.off
      ? [{ key: 'off', label: states.off, fill: { kind: 'hatch', tone: 'border' } } as const]
      : []),
    ...(model.shows.none
      ? [{ key: 'none', label: states.none, fill: { kind: 'muted' } } as const]
      : []),
  ]);
  const note = $derived(leftOutNote(model.leftOut.map((label) => ({ label }))));
  const empty = $derived(rows.length === 0 || columns.length === 0);
  const nameOf = (a: MatrixAxisItem) => a.longLabel ?? a.label;

  function readout(i: number): string {
    const at = model.order[i];
    if (!at) return '';
    const row = rows[at.r];
    const col = columns[at.c];
    if (!row || !col) return '';
    return `${nameOf(row)} · ${nameOf(col)} · ${matrixCellText(cells[at.r]?.[at.c], states)}`;
  }

  function option(t: ChartTheme) {
    return sceneOption(t, model.scene);
  }

  function onItemClick(d: unknown) {
    const id = (d as { id?: string } | undefined)?.id;
    if (!id || !onCellClick) return;
    const [r, c] = id.split('|');
    if (r && c) onCellClick(r, c);
  }
</script>

<ChartFrame
  {label}
  {description}
  height="h-56"
  {loading}
  {error}
  {emptyText}
  {empty}
  count={model.order.length}
  stride={columns.length}
  {readout}
  {note}
  class={className}
>
  {#snippet colourScale()}
    <ScaleLegend
      title={valueWord}
      {steps}
      low={fmt(model.scale.min)}
      high={fmt(model.scale.max)}
      mid={model.scale.midpoint === null ? null : fmt(model.scale.midpoint)}
      states={legendStates}
    />
  {/snippet}
  {#snippet chart()}
    <div class="w-full overflow-x-auto" bind:clientWidth={width} data-matrix-scroll>
      <div style:width="{model.scene.width}px" style:height="{model.scene.height}px">
        <EChart {parts} {option} {onItemClick} class="h-full w-full" />
      </div>
    </div>
  {/snippet}
  {#snippet table()}
    <table>
      <caption>{label}</caption>
      <thead>
        <tr>
          <th scope="col">{rowLabel ?? m.ui_chart_item()}</th>
          {#each columns as col (col.id)}<th scope="col">{nameOf(col)}</th>{/each}
        </tr>
      </thead>
      <tbody>
        {#each rows as row, r (row.id)}
          <tr>
            <th scope="row">{nameOf(row)}</th>
            {#each columns as col, c (col.id)}
              <td>{matrixCellText(cells[r]?.[c], states)}</td>
            {/each}
          </tr>
        {/each}
      </tbody>
    </table>
  {/snippet}
</ChartFrame>
