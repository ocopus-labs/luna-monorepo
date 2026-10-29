<script lang="ts" module>
  import type { CandleDatum as CandleDatumOf } from './options/candlestick';

  export type CandleDatum = CandleDatumOf;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError, type ChartLegendItem } from './ChartFrame.svelte';
  import EChart from './engine/EChart.svelte';
  import { chartParts } from './engine/chart-parts';
  import type { ChartSize, ChartTheme } from './engine/theme';
  import { toneFill, type ChartAccent } from './engine/theme-kit';
  import { leftOutNote } from './legend';
  import { candleDirection, candleOption, candleValid } from './options/candlestick';
  import type { ValueScale } from './options/scale';

  /**
   * Open, high, low and close per period (VIZ-5): a raw material's purchase
   * price week by week, a fabric's cost per metre across the season, the
   * cash in the drawer through each day. Use it only when the movement
   * **inside** a period matters; for one figure per period use `TrendChart`,
   * for low-to-high without the direction `RangeChart`.
   *
   * A period that rose is a filled candle, one that fell an outline (never
   * colour alone); `riseLabel` / `fallLabel` name them in the legend, and
   * `riseTone` / `fallTone` say which direction is bad (a rising cost:
   * `riseTone="destructive"`). A period whose figures don't hold together is
   * a gap, named in the note. The table and the ←/→ read-out give all four
   * figures and the direction; a tap shows the tooltip. Draws with `stats`.
   */
  interface Props {
    label: string;
    description?: string;
    data: readonly CandleDatum[];
    scale?: ValueScale;
    riseLabel?: string;
    fallLabel?: string;
    riseTone?: ChartAccent;
    fallTone?: ChartAccent;
    categoryLabel?: string;
    loading?: boolean;
    error?: ChartError | null;
    emptyText?: string;
    height?: string;
    class?: string;
  }

  let {
    label,
    description,
    data,
    scale,
    riseLabel,
    fallLabel,
    riseTone = 3,
    fallTone = 'destructive',
    categoryLabel,
    loading = false,
    error = null,
    emptyText,
    height = 'h-64',
    class: className,
  }: Props = $props();

  const parts = [chartParts.stats];
  const words = $derived({
    open: m.ui_chart_open(),
    close: m.ui_chart_close(),
    low: m.ui_chart_box_min(),
    high: m.ui_chart_box_max(),
    rose: riseLabel ?? m.ui_chart_rose(),
    fell: fallLabel ?? m.ui_chart_fell(),
  });
  const bad = $derived(data.filter((d) => !candleValid(d)));
  const note = $derived(leftOutNote(bad.map((d) => ({ label: d.longLabel ?? d.label }))));
  const legend = $derived<ChartLegendItem[]>([
    { key: 'rose', label: words.rose, colour: toneFill(riseTone) },
    { key: 'fell', label: words.fell, colour: toneFill(fallTone), mark: 'outline' },
  ]);

  function readout(i: number): string {
    const d = data[i];
    if (!d) return '';
    const name = d.longLabel ?? d.label;
    if (!candleValid(d)) return `${name} · ${m.ui_chart_no_data()}`;
    return [
      name,
      candleDirection(d, words),
      `${words.open} ${d.display.open}`,
      `${words.high} ${d.display.high}`,
      `${words.low} ${d.display.low}`,
      `${words.close} ${d.display.close}`,
    ].join(' · ');
  }

  function option(t: ChartTheme, size: ChartSize) {
    return candleOption(t, { data, words, scale, riseTone, fallTone, width: size.width });
  }
</script>

<ChartFrame
  {label}
  {description}
  {height}
  {loading}
  {error}
  {emptyText}
  empty={data.every((d) => !candleValid(d))}
  count={data.length}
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
          <th scope="col">{categoryLabel ?? m.ui_chart_period()}</th>
          <th scope="col">{words.open}</th>
          <th scope="col">{words.high}</th>
          <th scope="col">{words.low}</th>
          <th scope="col">{words.close}</th>
          <th scope="col">{m.ui_chart_change()}</th>
        </tr>
      </thead>
      <tbody>
        {#each data as d (d.id)}
          <tr>
            <th scope="row">{d.longLabel ?? d.label}</th>
            {#if candleValid(d)}
              <td>{d.display.open}</td>
              <td>{d.display.high}</td>
              <td>{d.display.low}</td>
              <td>{d.display.close}</td>
              <td>{candleDirection(d, words)}</td>
            {:else}
              <td colspan="5">{m.ui_chart_no_data()}</td>
            {/if}
          </tr>
        {/each}
      </tbody>
    </table>
  {/snippet}
</ChartFrame>
