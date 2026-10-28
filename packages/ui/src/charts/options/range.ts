/**
 * The `RangeChart` option (VIZ-2): the spread of a figure per period, low to
 * high (the smallest and largest bill each day, the fastest and slowest
 * ticket, the coldest and warmest shift), with an optional middle line (the
 * median or average). `band` is a soft area between the two edges for
 * continuous periods; `bars` floats one bar per category from low to high.
 * Stacked with `stackStrategy: 'all'`, so ranges below zero draw too. Pure
 * data (`test/chart-options.test.ts`); draws with the `cartesian` part, plus
 * `markers` for target lines.
 */
import { categoryAxis, gridBase, motion, tooltipHtml, type ChartTheme } from '../engine/theme';
import { chartToneVar, type ChartTone } from '../tones';
import { markLines, touchTooltip, type ChartMark } from './cartesian';
import { scaleAxis, type ValueScale } from './scale';
import { fitCategoryAxis, type CategoryKind } from './labels';
import { axisIndex, shadowPointer } from './shared';

export interface RangeDatum {
  id: string;
  label: string;
  longLabel?: string;
  /** `null` = no data for the period (a gap). */
  low: number | null;
  high: number | null;
  /** The middle figure (median, average), drawn as a line. */
  mid?: number | null;
  display: { low: string; high: string; mid?: string };
}

export type RangeVariant = 'band' | 'bars';

export interface RangeOptionInput {
  data: readonly RangeDatum[];
  lowLabel: string;
  highLabel: string;
  midLabel?: string;
  variant?: RangeVariant;
  tone?: ChartTone;
  scale?: ValueScale;
  marks?: readonly ChartMark[];
  /** The chart box width in px (from `EChart`): fits the category labels. */
  width?: number;
  /** `named` (outlets, steps: every label shown, wrapped) or `ordered` (days: a regular stride). */
  categories?: CategoryKind;
}

export function rangeNeedsMarkers(input: Pick<RangeOptionInput, 'marks'>) {
  return !!input.marks?.length;
}

/** Whether a middle line is drawn: a label and at least one value. */
export function rangeHasMid(input: Pick<RangeOptionInput, 'data' | 'midLabel'>): boolean {
  return !!input.midLabel && input.data.some((d) => d.mid != null);
}

const spread = (d: RangeDatum) => (rangeKnown(d) ? d.high - d.low : null);

function bandSeries(t: ChartTheme, c: string, data: readonly RangeDatum[], variant: RangeVariant) {
  const common = {
    stack: 'range',
    stackStrategy: 'all',
    silent: true,
    emphasis: { disabled: true },
  };
  if (variant === 'bars') {
    return [
      { ...common, type: 'bar', data: data.map((d) => d.low), itemStyle: { color: 'transparent' } },
      {
        ...common,
        type: 'bar',
        barCategoryGap: '40%',
        data: data.map(spread),
        itemStyle: { color: t.alpha(c, 0.55), borderRadius: 4 },
      },
    ];
  }
  const edge = {
    type: 'line',
    smooth: 0.3,
    smoothMonotone: 'x',
    showSymbol: false,
    connectNulls: false,
  };
  return [
    {
      ...common,
      ...edge,
      data: data.map((d) => d.low),
      lineStyle: { color: t.alpha(c, 0.5), width: 1 },
    },
    {
      ...common,
      ...edge,
      data: data.map(spread),
      lineStyle: { color: t.alpha(c, 0.5), width: 1 },
      areaStyle: { color: t.alpha(c, 0.18) },
    },
  ];
}

/** Whether a period has both edges (otherwise it is a gap). */
export function rangeKnown(d: RangeDatum): d is RangeDatum & { low: number; high: number } {
  return d.low != null && d.high != null;
}

/** The median / average: a line over the band, a short tick on each bar. */
function midSeries(t: ChartTheme, input: RangeOptionInput, variant: RangeVariant) {
  if (!rangeHasMid(input)) return [];
  const bars = variant === 'bars';
  return [
    {
      type: 'line',
      name: input.midLabel,
      data: input.data.map((d) => d.mid ?? null),
      smooth: bars ? false : 0.3,
      showSymbol: bars || input.data.length === 1,
      symbol: bars ? 'rect' : 'circle',
      symbolSize: bars ? [14, 2] : 7,
      connectNulls: false,
      lineStyle: { color: t.foreground, width: bars ? 0 : 1.5 },
      itemStyle: { color: t.foreground },
      emphasis: { disabled: true },
      z: 4,
    },
  ];
}

function rangeTooltip(t: ChartTheme, input: RangeOptionInput, c: string) {
  const mid = rangeHasMid(input);
  return (items: unknown) => {
    const d = input.data[axisIndex(items)];
    if (!d || !rangeKnown(d)) return '';
    const middle =
      mid && d.display.mid
        ? [{ label: input.midLabel ?? '', value: d.display.mid, swatch: t.foreground }]
        : [];
    return tooltipHtml(d.longLabel ?? d.label, [
      { label: input.highLabel, value: d.display.high, swatch: c },
      ...middle,
      { label: input.lowLabel, value: d.display.low, swatch: t.alpha(c, 0.5) },
    ]);
  };
}

/** A band runs edge to edge with a line pointer; bars sit in their categories. */
function rangeXAxis(t: ChartTheme, input: RangeOptionInput, variant: RangeVariant) {
  // Bars are separate categories (named); a band runs over periods (ordered).
  const kind = input.categories ?? (variant === 'bars' ? 'named' : 'ordered');
  const axis = fitCategoryAxis(
    t,
    categoryAxis(
      t,
      input.data.map((d) => d.label),
    ),
    { width: input.width ?? 0, kind: kind },
  );
  if (variant === 'bars') return axis;
  return {
    ...axis,
    boundaryGap: false,
    axisPointer: { type: 'line', lineStyle: { color: t.border, width: 1 } },
  };
}

export function rangeOption(t: ChartTheme, input: RangeOptionInput) {
  const { data, variant = 'band', tone = 1 } = input;
  const c = t.color(chartToneVar(tone));
  const bars = variant === 'bars';
  const [lower, band] = bandSeries(t, c, data, variant);
  return {
    ...motion(t, bars ? data.length : 1),
    textStyle: { fontFamily: t.font },
    grid: gridBase(),
    xAxis: rangeXAxis(t, input, variant),
    yAxis: { ...scaleAxis(t, input.scale), scale: true },
    tooltip: {
      ...touchTooltip(t),
      ...(bars ? { axisPointer: shadowPointer(t) } : {}),
      formatter: rangeTooltip(t, input, c),
    },
    series: [{ ...lower, ...markLines(t, input.marks) }, band, ...midSeries(t, input, variant)],
  };
}
