/**
 * The `BarChart` option (finance-brief D13): category bars, one per series,
 * optionally stacked, pending series hatched in their own tone. Pure: no
 * Svelte, no ECharts runtime, so it is unit-tested as data
 * (`test/chart-options.test.ts`). Draws with the `cartesian` part.
 */
import type { ChartTone } from '../tones';
import { chartToneVar } from '../tones';
import {
  categoryAxis,
  gridBase,
  motion,
  tooltipBase,
  tooltipHtml,
  valueAxis,
  type ChartTheme,
} from '../engine/theme';
import { axisIndex, shadowPointer } from './shared';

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
  /** Series values (server figures; never summed here). */
  values: Record<string, number>;
  /** Preformatted values for the text equivalent ("₹6,420.00"). */
  display: Record<string, string>;
}

export interface BarOptionInput {
  data: readonly BarDatum[];
  series: readonly BarSeries[];
  /** Stack the series in one bar per category (pending on top of settled). */
  stacked?: boolean;
  /** Value-axis tick label ("₹1.2L"). */
  formatTick?: (value: number) => string;
}

export function barOption(t: ChartTheme, input: BarOptionInput) {
  const { stacked = false, formatTick } = input;
  const rows = input.data.map((d) => ({
    label: d.label,
    title: d.longLabel ?? d.label,
    values: { ...d.values },
    display: { ...d.display },
  }));
  const list = input.series.map((s) => {
    const c = t.color(chartToneVar(s.tone));
    return { ...s, c, fill: s.pending ? t.hatch(c) : c };
  });
  return {
    ...motion(t, rows.length),
    textStyle: { fontFamily: t.font },
    grid: gridBase(),
    xAxis: categoryAxis(
      t,
      rows.map((d) => d.label),
    ),
    yAxis: valueAxis(t, formatTick),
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
            value: d.display[s.key] ?? '',
            swatch: s.c,
            hatched: s.pending,
          })),
        );
      },
    },
    series: list.map((s) => ({
      type: 'bar',
      name: s.label,
      data: rows.map((d) => d.values[s.key] ?? 0),
      ...(stacked ? { stack: 'all' } : {}),
      barGap: '12%',
      barCategoryGap: '20%',
      // Stacked segments sit apart by a hairline of the page colour, as in EvilCharts.
      itemStyle: stacked
        ? { color: s.fill, borderRadius: 4, borderColor: t.background, borderWidth: 1.5 }
        : { color: s.fill, borderRadius: 4 },
      emphasis: { disabled: true },
    })),
  };
}
