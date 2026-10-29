/**
 * The `Candlestick` option (VIZ-5): a figure's opening, closing, lowest and
 * highest per period, for figures that move inside a period: a raw
 * material's purchase price week by week (tomatoes, cotton fabric per
 * metre), the cash in the drawer through a day. Readable by construction:
 *
 * - a period that **rose** (closed above its open) is a filled candle, one
 *   that **fell** is an outline, so the direction never rests on colour;
 *   both are named in the legend in the caller's words ("Price rose",
 *   "Price fell"), and the caller picks which direction is the bad one
 *   (`riseTone` / `fallTone`, e.g. a rising cost in `destructive`);
 * - periods are ordered, so the axis thins to a regular stride; every period
 *   is in the tooltip (open, high, low, close), the read-out and the table;
 * - a period whose four figures don't hold together (low above high, a
 *   missing figure) is left as a gap and named in the note.
 *
 * Pure data (`test/chart-options-time.test.ts`); draws with `stats`.
 */
import { categoryAxis, gridBase, motion, tooltipHtml, type ChartTheme } from '../engine/theme';
import { toneFill, type ChartAccent } from '../engine/theme-kit';
import { touchTooltip } from './cartesian';
import { fitCategoryAxis } from './labels';
import { scaleAxis, type ValueScale } from './scale';
import { axisIndex, shadowPointer } from './shared';

export interface CandleDatum {
  id: string;
  label: string;
  longLabel?: string;
  open: number | null;
  close: number | null;
  low: number | null;
  high: number | null;
  display: { open: string; close: string; low: string; high: string };
}

export interface CandleWords {
  open: string;
  close: string;
  low: string;
  high: string;
  rose: string;
  fell: string;
}

/** The four figures hold together: all finite, low ≤ open/close ≤ high. */
export function candleValid(
  d: CandleDatum,
): d is CandleDatum & Record<'open' | 'close' | 'low' | 'high', number> {
  const v = [d.open, d.close, d.low, d.high];
  if (!v.every((x) => typeof x === 'number' && Number.isFinite(x))) return false;
  const [o, c, l, h] = v as number[];
  return (
    (l as number) <= Math.min(o as number, c as number) &&
    (h as number) >= Math.max(o as number, c as number)
  );
}

/** "Rose" or "Fell" (or unchanged, which reads as rose). */
export function candleDirection(d: CandleDatum, words: CandleWords): string {
  return (d.close ?? 0) < (d.open ?? 0) ? words.fell : words.rose;
}

export interface CandleOptionInput {
  data: readonly CandleDatum[];
  words: CandleWords;
  scale?: ValueScale;
  riseTone: ChartAccent;
  fallTone: ChartAccent;
  width: number;
}

export function candleOption(t: ChartTheme, input: CandleOptionInput) {
  const rise = t.color(toneFill(input.riseTone));
  const fall = t.color(toneFill(input.fallTone));
  const { data, words } = input;
  const axis = fitCategoryAxis(
    t,
    categoryAxis(
      t,
      data.map((d) => d.label),
    ),
    { width: input.width, kind: 'ordered' },
  );
  return {
    ...motion(t, data.length),
    textStyle: { fontFamily: t.font },
    grid: gridBase(),
    xAxis: axis,
    yAxis: { ...scaleAxis(t, input.scale), scale: true },
    tooltip: {
      ...touchTooltip(t),
      axisPointer: shadowPointer(t),
      formatter: (items: unknown) => {
        const d = data[axisIndex(items)];
        if (!d || !candleValid(d)) return '';
        const up = d.close >= d.open;
        const sw = up ? rise : fall;
        return tooltipHtml(`${d.longLabel ?? d.label} · ${candleDirection(d, words)}`, [
          { label: words.open, value: d.display.open, swatch: sw },
          { label: words.high, value: d.display.high, swatch: sw },
          { label: words.low, value: d.display.low, swatch: sw },
          { label: words.close, value: d.display.close, swatch: sw },
        ]);
      },
    },
    series: [
      {
        type: 'candlestick',
        barMaxWidth: 18,
        data: data.map((d) => (candleValid(d) ? [d.open, d.close, d.low, d.high] : '-')),
        // Rose: filled; fell: an outline on the page colour.
        itemStyle: {
          color: rise,
          borderColor: rise,
          color0: t.background,
          borderColor0: fall,
          borderWidth: 1.5,
        },
      },
    ],
  };
}
