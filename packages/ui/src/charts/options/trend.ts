/**
 * The `TrendChart` option (analytics-brief §5.2): a line with a soft area,
 * an optional comparison ghost (same tone, hatched, dashed stroke) and an
 * open tail (the last segment dashed over a dotted fill: today is still
 * accumulating). Pure data (`test/chart-options.test.ts`); draws with the
 * `cartesian` part.
 */
import { m } from '@ocopus/i18n/messages';
import { chartToneVar, type ChartTone } from '../tones';
import {
  categoryAxis,
  gridBase,
  motion,
  tooltipBase,
  tooltipHtml,
  valueAxis,
  type ChartTheme,
  type TooltipRow,
} from '../engine/theme';
import { axisIndex } from './shared';

export interface TrendDatum {
  /** Stable id ("2026-10-08"). */
  id: string;
  /** Axis label ("8 Oct", "14:00"). */
  label: string;
  /** Long label for the text equivalent ("Thu, 8 Oct"). */
  longLabel?: string;
  /** This period's value (a server figure); null = no data yet. */
  value: number | null;
  /** The comparison period's value: the ghost. */
  ghost?: number | null;
  /** Preformatted for the tooltip and the table. */
  display: { value: string; ghost?: string };
}

export interface TrendOptionInput {
  data: readonly TrendDatum[];
  valueLabel: string;
  ghostLabel?: string | null;
  tone?: ChartTone;
  /** The last point is still accumulating (needs two points or more). */
  pendingTail?: boolean;
  formatTick?: (value: number) => string;
}

/** Whether the chart draws a ghost: a ghost label and ghost values. */
export function trendHasGhost(input: Pick<TrendOptionInput, 'data' | 'ghostLabel'>): boolean {
  return !!input.ghostLabel && input.data.some((d) => d.ghost !== undefined);
}

/** Whether the last point is drawn as the open tail. */
export function trendHasTail(input: Pick<TrendOptionInput, 'data' | 'pendingTail'>): boolean {
  return !!input.pendingTail && input.data.length > 1;
}

interface TrendRow {
  label: string;
  title: string;
  value: number | null;
  ghost: number | null;
  display: { value: string; ghost?: string };
}

/** What every series of the trend shares: smooth, no symbols until hovered. */
function lineBase(t: ChartTheme, c: string) {
  return {
    type: 'line',
    smooth: 0.3,
    smoothMonotone: 'x',
    showSymbol: false,
    symbol: 'circle',
    symbolSize: 7,
    connectNulls: false,
    itemStyle: { color: c, borderColor: t.background, borderWidth: 2 },
    emphasis: { disabled: true },
  };
}

/** The line's 10 %-to-transparent area fade (EvilCharts). */
function areaFade(t: ChartTheme, c: string) {
  return {
    type: 'linear',
    x: 0,
    y: 0,
    x2: 0,
    y2: 1,
    colorStops: [
      { offset: 0, color: t.alpha(c, 0.1) },
      { offset: 1, color: t.alpha(c, 0) },
    ],
  };
}

function trendSeries(
  t: ChartTheme,
  c: string,
  rows: readonly TrendRow[],
  o: { valueLabel: string; ghostLabel: string; ghost: boolean; open: boolean },
) {
  const line = lineBase(t, c);
  const last = rows.length - 1;
  const ghost = {
    ...line,
    name: o.ghostLabel,
    data: rows.map((d) => d.ghost),
    lineStyle: { color: c, width: 1.25, type: [4, 4], opacity: 0.7 },
    areaStyle: {
      color: t.hatch(c, { base: 0.04, stripe: 0.2, period: 20, width: 10, angle: Math.PI / 9 }),
    },
    z: 1,
  };
  const value = {
    ...line,
    name: o.valueLabel,
    data: rows.map((d, i) => (o.open && i === last ? null : d.value)),
    lineStyle: { color: c, width: 1.75 },
    areaStyle: { color: areaFade(t, c) },
    z: 3,
  };
  const tail = {
    ...line,
    name: m.ui_chart_so_far({ value: o.valueLabel }),
    data: rows.map((d, i) => (i >= last - 1 ? d.value : null)),
    lineStyle: { color: c, width: 1.75, type: [4, 3] },
    areaStyle: { color: t.dots(c) },
    z: 2,
  };
  return [...(o.ghost ? [ghost] : []), value, ...(o.open ? [tail] : [])];
}

function trendTooltipRows(
  d: TrendRow,
  c: string,
  o: { valueLabel: string; ghostLabel: string; ghost: boolean; openPoint: boolean },
): TooltipRow[] {
  const value = o.openPoint ? m.ui_chart_so_far({ value: d.display.value }) : d.display.value;
  const out: TooltipRow[] = [{ label: o.valueLabel, value, swatch: c }];
  if (o.ghost && d.display.ghost)
    out.push({
      label: o.ghostLabel,
      value: d.display.ghost,
      swatch: c,
      hatched: true,
      dashed: true,
    });
  return out;
}

export function trendOption(t: ChartTheme, input: TrendOptionInput) {
  const { valueLabel, tone = 1, formatTick } = input;
  const ghostLabel = input.ghostLabel ?? '';
  const c = t.color(chartToneVar(tone));
  const rows: TrendRow[] = input.data.map((d) => ({
    label: d.label,
    title: d.longLabel ?? d.label,
    value: d.value,
    ghost: d.ghost ?? null,
    display: { ...d.display },
  }));
  const last = rows.length - 1;
  const open = trendHasTail(input);
  const ghost = trendHasGhost(input);
  return {
    ...motion(t, 1),
    textStyle: { fontFamily: t.font },
    grid: gridBase(),
    xAxis: {
      ...categoryAxis(
        t,
        rows.map((d) => d.label),
      ),
      boundaryGap: false,
      axisPointer: { type: 'line', lineStyle: { color: t.border, width: 1 } },
    },
    yAxis: valueAxis(t, formatTick),
    tooltip: {
      ...tooltipBase(t),
      formatter: (items: unknown) => {
        const i = axisIndex(items);
        const d = rows[i];
        if (!d) return '';
        const openPoint = open && i === last;
        return tooltipHtml(
          d.title,
          trendTooltipRows(d, c, { valueLabel, ghostLabel, ghost, openPoint }),
        );
      },
    },
    series: trendSeries(t, c, rows, { valueLabel, ghostLabel, ghost, open }),
  };
}
