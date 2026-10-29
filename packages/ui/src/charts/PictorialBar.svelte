<script lang="ts" module>
  import type {
    PictorialDatum as PictorialDatumOf,
    PictorialSymbol as PictorialSymbolOf,
  } from './options/pictorial';

  export type PictorialDatum = PictorialDatumOf;
  export type PictorialSymbol = PictorialSymbolOf;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError, type ChartLegendItem } from './ChartFrame.svelte';
  import EChart from './engine/EChart.svelte';
  import { chartParts } from './engine/chart-parts';
  import type { ChartSize, ChartTheme } from './engine/theme';
  import { toneFill, type ChartAccent } from './engine/theme-kit';
  import { leftOutNote } from './legend';
  import { MAX_SYMBOLS, pictorialOption, pictorialRows } from './options/pictorial';

  /**
   * Small counts as things people can count (VIZ-5): staff on the floor
   * against staff needed per hour, covers per table size, parcels packed
   * per rider. One symbol is one `unit` (said under the chart), and the gap
   * to a `target` is **hatched** symbols ("not yet": still needed). Use it
   * for counts up to a few dozen where the count itself is the point; for
   * bigger figures or money use `BarChart`.
   *
   * Every row is named on the left and carries its figure after the
   * symbols. A row without a figure is named in the note. The table and the
   * ←/→ read-out give every row; a tap shows its tooltip. Draws with
   * `stats`.
   */
  interface Props {
    label: string;
    description?: string;
    data: readonly PictorialDatum[];
    /** What one symbol stands for, in figures (1 person, 10 covers). */
    unit?: number;
    /** One sentence for the unit ("Each figure is one person"). */
    unitText?: string;
    symbol?: PictorialSymbol;
    tone?: ChartAccent;
    valueLabel?: string;
    /** Legend words for the hatched gap ("Still needed"). */
    targetLabel?: string;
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
    unit = 1,
    unitText,
    symbol = 'person',
    tone = 3,
    valueLabel,
    targetLabel,
    categoryLabel,
    loading = false,
    error = null,
    emptyText,
    class: className,
  }: Props = $props();

  const ROW = 36;
  const parts = [chartParts.stats];
  const model = $derived(pictorialRows(data));
  const valueWord = $derived(valueLabel ?? m.ui_chart_value());
  const targetWord = $derived(targetLabel ?? m.ui_chart_to_target());
  const tooMany = $derived(
    model.rows.some((d) => Math.max(d.value, d.target ?? 0) / unit > MAX_SYMBOLS),
  );
  const note = $derived(
    [
      leftOutNote(model.leftOut.map((d) => ({ label: d.longLabel ?? d.label }))),
      unitText,
      tooMany ? m.ui_chart_too_many_symbols({ max: String(MAX_SYMBOLS) }) : null,
    ]
      .filter(Boolean)
      .join(' · ') || null,
  );
  const legend = $derived<ChartLegendItem[]>(
    model.rows.some((d) => (d.target ?? 0) > d.value)
      ? [
          { key: 'value', label: valueWord, colour: toneFill(tone) },
          { key: 'target', label: targetWord, colour: toneFill(tone), mark: 'hatched' },
        ]
      : [],
  );
  const px = $derived(Math.max(1, model.rows.length) * ROW + 8);

  function readout(i: number): string {
    const d = model.rows[i];
    return d ? `${d.longLabel ?? d.label} · ${d.display}` : '';
  }

  function option(t: ChartTheme, size: ChartSize) {
    return pictorialOption(t, {
      rows: model.rows,
      unit,
      symbol,
      tone,
      valueLabel: valueWord,
      targetLabel: targetWord,
      width: size.width,
      rowHeight: ROW,
    });
  }
</script>

<ChartFrame
  {label}
  {description}
  height="h-40"
  {loading}
  {error}
  {emptyText}
  empty={model.rows.length === 0}
  count={model.rows.length}
  {readout}
  {legend}
  {note}
  class={className}
>
  {#snippet chart()}
    <div style:height="{px}px"><EChart {parts} {option} class="h-full w-full" /></div>
  {/snippet}
  {#snippet table()}
    <table>
      <caption>{label}</caption>
      <thead>
        <tr>
          <th scope="col">{categoryLabel ?? m.ui_chart_item()}</th>
          <th scope="col">{valueWord}</th>
        </tr>
      </thead>
      <tbody>
        {#each model.rows as d (d.id)}
          <tr>
            <th scope="row">{d.longLabel ?? d.label}</th>
            <td>{d.display}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/snippet}
</ChartFrame>
