/**
 * The `ComboChart` option (VIZ-2): bars for the figures of each period and
 * lines for what they're read against (a running average, a target path,
 * last year), on **one** value axis. Two measures of different scale are two
 * charts, never a second y-axis (the dataviz rule; GUIDE.md). Pure data
 * (`test/chart-options.test.ts`); draws with the `cartesian` part, plus
 * `markers` for target lines and `zoom` for zoom.
 */
import { categoryAxis, gridBase, motion, type ChartTheme } from '../engine/theme';
import {
  axisTooltip,
  gridBottom,
  markLines,
  resolveSeries,
  seriesRow,
  toRows,
  zoomOption,
  type ChartMark,
  type ChartSeries,
  type SeriesDatum,
} from './cartesian';
import { scaleAxis, type ValueScale } from './scale';
import { shadowPointer } from './shared';

export interface ComboOptionInput {
  data: readonly SeriesDatum[];
  /** Drawn as bars (grouped, or `stacked`). */
  bars: readonly ChartSeries[];
  /** Drawn as lines over the bars. */
  lines: readonly ChartSeries[];
  stacked?: boolean;
  scale?: ValueScale;
  marks?: readonly ChartMark[];
  zoom?: boolean;
}

export function comboNeedsMarkers(input: Pick<ComboOptionInput, 'marks'>) {
  return !!input.marks?.length;
}

export function comboOption(t: ChartTheme, input: ComboOptionInput) {
  const { stacked = false, zoom = false } = input;
  const rows = toRows(input.data);
  const bars = resolveSeries(t, input.bars);
  const lines = resolveSeries(t, input.lines);
  const value = (key: string) => rows.map((d) => d.values[key] ?? null);
  const barSeries = bars.map((s, i) => ({
    type: 'bar',
    name: s.label,
    data: rows.map((d) => {
      const v = d.values[s.key] ?? 0;
      return d.forecast || s.pending ? { value: v, itemStyle: { color: t.hatch(s.c) } } : v;
    }),
    ...(stacked ? { stack: 'bars' } : {}),
    barGap: '12%',
    barCategoryGap: '24%',
    itemStyle: stacked
      ? { color: s.c, borderRadius: 4, borderColor: t.background, borderWidth: 1.5 }
      : { color: s.c, borderRadius: 4 },
    emphasis: { disabled: true },
    z: 2,
    ...(i === 0 ? markLines(t, input.marks) : {}),
  }));
  const lineSeries = lines.map((s) => ({
    type: 'line',
    name: s.label,
    data: value(s.key),
    smooth: 0.3,
    smoothMonotone: 'x',
    showSymbol: rows.length === 1,
    symbol: 'circle',
    symbolSize: 7,
    connectNulls: false,
    lineStyle: { color: s.c, width: 2, ...(s.pending ? { type: [4, 4] } : {}) },
    itemStyle: { color: s.c, borderColor: t.background, borderWidth: 2 },
    emphasis: { disabled: true },
    z: 4,
  }));
  return {
    ...motion(t, rows.length),
    textStyle: { fontFamily: t.font },
    grid: { ...gridBase(), bottom: gridBottom(zoom) },
    xAxis: categoryAxis(
      t,
      rows.map((d) => d.label),
    ),
    yAxis: scaleAxis(t, input.scale),
    tooltip: axisTooltip(t, rows, (d) => [...bars, ...lines].map((s) => seriesRow(s, d)), {
      axisPointer: shadowPointer(t),
    }),
    ...zoomOption(t, zoom),
    series: [...barSeries, ...lineSeries],
  };
}
