/**
 * The `BarChart` option (finance-brief D13): category bars, one per series,
 * grouped or stacked (to 100 % with `percent`), vertical or `horizontal`,
 * pending series and forecast rows hatched in their own tone. `diverging`
 * draws signed values from a zero line, below-zero bars in `destructive`.
 * Pure: no Svelte, no ECharts runtime, so it is unit-tested as data
 * (`test/chart-options.test.ts`). Draws with the `cartesian` part, plus
 * `markers` for target lines and `zoom` for zoom.
 */
import type { ChartTone } from '../tones';
import { chartToneVar } from '../tones';
import {
  categoryAxis,
  gridBase,
  motion,
  tooltipBase,
  tooltipHtml,
  type ChartTheme,
} from '../engine/theme';
import { axisIndex, shadowPointer } from './shared';
import { gridBottom, markLines, zoomOption, type ChartMark } from './cartesian';
import { percentShares } from './line';
import { scaleAxis, type ValueScale } from './scale';
import { fitCategoryAxis, rowLabels, type CategoryKind } from './labels';

export interface BarSeries {
  /** Data key on each row. */
  key: string;
  label: string;
  tone: ChartTone;
  /** Pending data: drawn hatched (R16) and said "pending" in the text equivalent. */
  pending?: boolean;
}

export interface BarDatum {
  /** Stable row id ("2026-10"). */
  id: string;
  /** Axis label ("Oct"). */
  label: string;
  /** Long label for the text equivalent ("October 2026"). */
  longLabel?: string;
  /** Series values (server figures; never summed here). `null` = none. */
  values: Record<string, number | null>;
  /** Preformatted values for the text equivalent ("₹6,420.00"). */
  display: Record<string, string>;
  /** A projected period: its bars are hatched ("not yet"). */
  forecast?: boolean;
}

export interface BarOptionInput {
  data: readonly BarDatum[];
  series: readonly BarSeries[];
  /** Stack the series in one bar per category (pending on top of settled). */
  stacked?: boolean;
  /** Value-axis tick label ("₹1.2L"); wins over the scale's labels. */
  formatTick?: (value: number) => string;
  /** What the value axis measures (money in the outlet's currency, counts, …). */
  scale?: ValueScale;
  /** Bars run left to right, categories down the side (long names, rankings). */
  horizontal?: boolean;
  /** Stacked to 100 % of each category (implies `stacked`). */
  percent?: boolean;
  /** Signed values: bars below zero are drawn in `destructive`. */
  diverging?: boolean;
  /** Dashed target / average lines. */
  marks?: readonly ChartMark[];
  zoom?: boolean;
  /** The chart box width in px (from `EChart`): fits the category labels. */
  width?: number;
  /** `named` (outlets, steps: every label shown, wrapped) or `ordered` (days: a regular stride). */
  categories?: CategoryKind;
}

/** Whether the option draws mark lines (the `markers` part). */
export function barNeedsMarkers(input: Pick<BarOptionInput, 'marks'>) {
  return !!input.marks?.length;
}

/** Rounded at the bar's far end only when it is a stack's outer segment. */
function radius(horizontal: boolean, negative: boolean): number | number[] {
  if (!horizontal) return negative ? [0, 0, 4, 4] : 4;
  return negative ? [4, 0, 0, 4] : [0, 4, 4, 0];
}

export function barOption(t: ChartTheme, input: BarOptionInput) {
  const { percent = false, horizontal = false, diverging = false, zoom = false } = input;
  const stacked = input.stacked || percent;
  const keys = input.series.map((s) => s.key);
  const base = input.data.map((d) => ({
    id: d.id,
    label: d.label,
    title: d.longLabel ?? d.label,
    values: { ...d.values },
    display: { ...d.display },
    forecast: d.forecast,
  }));
  const rows = percent ? percentShares(base, keys) : base;
  const list = input.series.map((s) => {
    const c = t.color(chartToneVar(s.tone));
    return { ...s, c, fill: s.pending ? t.hatch(c) : c };
  });
  const negative = t.color(chartToneVar('destructive'));
  const scale = percent ? ({ kind: 'percent' } as const) : input.scale;
  const axis = categoryAxis(
    t,
    rows.map((d) => d.label),
  );
  // Every category keeps its label: rows on a horizontal chart, fitted otherwise.
  const labels = horizontal
    ? { ...axis, axisLabel: { ...axis.axisLabel, ...rowLabels() } }
    : fitCategoryAxis(t, axis, { width: input.width ?? 0, kind: input.categories ?? 'named' });
  // Diverging bars grow from a visible zero line.
  const categories = diverging
    ? { ...labels, axisLine: { show: true, onZero: true, lineStyle: { color: t.border } } }
    : labels;
  const values = scaleAxis(t, scale, percent ? undefined : input.formatTick);
  const extended = horizontal || diverging || rows.some((d) => d.forecast);
  // Per bar only where a bar differs from its series (forecast, below zero,
  // horizontal ends); the plain chart stays a plain number array.
  const datum = (s: (typeof list)[number], d: (typeof rows)[number]) => {
    const v = d.values[s.key] ?? 0;
    if (!extended) return v;
    const below = diverging && v < 0;
    const c = below ? negative : s.c;
    const color = d.forecast || s.pending ? t.hatch(c) : c;
    return { value: v, itemStyle: { color, borderRadius: radius(horizontal, below) } };
  };
  const share = (d: (typeof rows)[number], k: string) =>
    percent ? ` · ${Math.round(d.values[k] ?? 0)}%` : '';
  return {
    ...motion(t, rows.length),
    textStyle: { fontFamily: t.font },
    grid: zoom ? { ...gridBase(), bottom: gridBottom(true) } : gridBase(),
    xAxis: horizontal ? values : categories,
    yAxis: horizontal ? { ...categories, inverse: true } : values,
    tooltip: {
      ...tooltipBase(t),
      axisPointer: shadowPointer(t),
      formatter: (items: unknown) => {
        const d = rows[axisIndex(items)];
        if (!d) return '';
        return tooltipHtml(
          d.title,
          list.map((s) => ({
            label: s.label,
            value: (d.display[s.key] ?? '') + share(d, s.key),
            swatch: s.c,
            hatched: s.pending || d.forecast,
          })),
        );
      },
    },
    ...zoomOption(t, zoom),
    series: list.map((s, i) => ({
      type: 'bar',
      name: s.label,
      data: rows.map((d) => datum(s, d)),
      ...(stacked ? { stack: 'all' } : {}),
      barGap: '12%',
      barCategoryGap: '20%',
      // Stacked segments sit apart by a hairline of the page colour, as in EvilCharts.
      itemStyle: stacked
        ? { color: s.fill, borderRadius: 4, borderColor: t.background, borderWidth: 1.5 }
        : { color: s.fill, borderRadius: horizontal ? radius(true, false) : 4 },
      emphasis: { disabled: true },
      ...(i === 0 ? markLines(t, input.marks, horizontal ? 'xAxis' : 'yAxis') : {}),
    })),
  };
}
