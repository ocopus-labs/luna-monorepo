/**
 * The `WaterfallChart` option (VIZ-2): how a starting figure becomes an end
 * figure step by step (gross sales → discounts → refunds → net; opening
 * cash → sales → payouts → closing). Each step floats from the running
 * figure before it; totals stand on zero. Increases and decreases are the
 * two poles (a tone and `destructive`), totals the lime that marks the
 * answer; a pending step is hatched (and the legend says "Pending").
 *
 * Readability rules (GUIDE.md, "Waterfall"):
 *
 * - **Every step is labelled** with its value ("−₹62,400") and is at least
 *   `MIN_BAR` px tall, so a small step never vanishes.
 * - **The steps set the scale, not the totals.** When every running figure
 *   sits in a band far above zero (the band is under `BREAK_RATIO` of the top
 *   figure), the value axis is cut with a zigzag break from zero to just
 *   under the band: the totals are drawn through the cut, so it is
 *   plain that the axis doesn't run from zero, and the steps get the height.
 *   A chart that crosses zero is never cut.
 * - **Every category is named**: no label is hidden; long names wrap onto
 *   two lines; with too many steps for the width the chart turns horizontal
 *   (`orientation: 'auto'`).
 *
 * Two stacked bar series with `stackStrategy: 'all'`: an invisible base and
 * the signed step, so a step that crosses zero still draws as one bar. Pure
 * data (`test/chart-options-cartesian.test.ts`); draws with `cartesian` +
 * `breaks` (+ `markers` for marks).
 */
import { categoryAxis, gridBase, motion, tooltipHtml, type ChartTheme } from '../engine/theme';
import { toneFill, type ChartAccent } from '../engine/theme-kit';
import { markLines, touchTooltip, type ChartMark } from './cartesian';
import { categoryLabels, namedFits, rowLabels } from './labels';
import { scaleAxis, type ValueScale } from './scale';
import { axisIndex, shadowPointer } from './shared';

export interface WaterfallStep {
  id: string;
  label: string;
  longLabel?: string;
  /**
   * A step: the signed change (a server figure, −1,200 for refunds).
   * A total: the figure itself, drawn from zero.
   */
  value: number;
  total?: boolean;
  /** Not settled yet: hatched. */
  pending?: boolean;
  /** Preformatted for the bar label, the tooltip and the table ("−₹1,200"). */
  display: string;
  /** Preformatted running figure after this step ("₹48,200"), when the caller has it. */
  runningDisplay?: string;
}

export interface WaterfallTones {
  increase?: ChartAccent;
  decrease?: ChartAccent;
  total?: ChartAccent;
}

export type WaterfallOrientation = 'auto' | 'vertical' | 'horizontal';

export interface WaterfallOptionInput {
  steps: readonly WaterfallStep[];
  valueLabel: string;
  runningLabel: string;
  tones?: WaterfallTones;
  scale?: ValueScale;
  marks?: readonly ChartMark[];
  orientation?: WaterfallOrientation;
  /** The chart box width in px (from `EChart`): label fitting and `auto` orientation. */
  width?: number;
}

export interface WaterfallBar {
  /** Where the bar starts (the running figure before it, 0 for a total). */
  base: number;
  /** The signed length of the bar. */
  delta: number;
  kind: 'increase' | 'decrease' | 'total';
}

/** A step bar is never thinner than this, in px. */
export const MIN_BAR = 4;
/** Cut the axis when the running figures' band is under this share of the top figure. */
export const BREAK_RATIO = 0.35;

/** The floating bars: running figures over the steps, in the order given. */
export function waterfallBars(steps: readonly WaterfallStep[]): WaterfallBar[] {
  let running = 0;
  return steps.map((s) => {
    if (s.total) {
      running = s.value;
      return { base: 0, delta: s.value, kind: 'total' };
    }
    const base = running;
    running += s.value;
    return { base, delta: s.value, kind: s.value < 0 ? 'decrease' : 'increase' };
  });
}

/** Rounds down to two significant digits (16,26,000 → 16,00,000). */
function niceFloor(v: number): number {
  const p = 10 ** (Math.floor(Math.log10(v)) - 1);
  return Math.floor(v / p) * p;
}

/**
 * The axis cut, or null: from zero to just under the lowest
 * running figure, when every figure is positive and their band is narrow.
 */
export function waterfallBreak(
  bars: readonly WaterfallBar[],
): { start: number; end: number } | null {
  const values = bars.flatMap((b) => (b.kind === 'total' ? [b.delta] : [b.base, b.base + b.delta]));
  if (values.length === 0) return null;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  if (lo <= 0 || (hi - lo) / hi >= BREAK_RATIO) return null;
  const end = niceFloor(lo - (hi - lo) * 0.25);
  // From zero itself: the axis reads "₹0 ≈ ₹16L …", one cut, no odd tick.
  return end > 0 ? { start: 0, end } : null;
}

export function waterfallNeedsMarkers(input: Pick<WaterfallOptionInput, 'marks'>) {
  return !!input.marks?.length;
}

/** Horizontal when asked, or (auto) when the step names can't be read side by side. */
export function waterfallHorizontal(
  input: Pick<WaterfallOptionInput, 'orientation' | 'steps'>,
  width: number,
): boolean {
  const o = input.orientation ?? 'auto';
  if (o !== 'auto') return o === 'horizontal';
  return !namedFits({ width, count: input.steps.length });
}

function valueAxisFor(t: ChartTheme, input: WaterfallOptionInput, bars: readonly WaterfallBar[]) {
  const cut = waterfallBreak(bars);
  const axis = scaleAxis(t, input.scale);
  if (!cut) return axis;
  return {
    ...axis,
    breaks: [{ start: cut.start, end: cut.end, gap: '12%' }],
    breakArea: {
      show: true,
      expandOnClick: false,
      zigzagAmplitude: 3,
      // Equal spans: ECharts randomises the zigzag between min and max, and
      // the cut must draw the same every time (visual baselines, re-renders).
      zigzagMinSpan: 8,
      zigzagMaxSpan: 8,
      zigzagZ: 100,
      itemStyle: { color: t.background, borderColor: t.muted, borderWidth: 1, opacity: 1 },
    },
  };
}

function categoryAxisFor(t: ChartTheme, labels: string[], width: number, horizontal: boolean) {
  const axis = categoryAxis(t, labels);
  const fit = horizontal ? rowLabels() : categoryLabels(t, labels, { width, kind: 'named' });
  return { ...axis, axisLabel: { ...axis.axisLabel, ...fit } };
}

type Colours = Record<WaterfallBar['kind'], string>;

function waterfallColours(t: ChartTheme, tones: WaterfallTones): Colours {
  return {
    increase: t.color(toneFill(tones.increase ?? 3)),
    decrease: t.color(toneFill(tones.decrease ?? 'destructive')),
    total: t.color(toneFill(tones.total ?? 'primary')),
  };
}

function waterfallTooltip(
  input: WaterfallOptionInput,
  bars: readonly WaterfallBar[],
  colour: Colours,
) {
  return (items: unknown) => {
    const i = axisIndex(items);
    const s = input.steps[i];
    if (!s) return '';
    const swatch = colour[bars[i]?.kind ?? 'increase'];
    const running =
      s.runningDisplay && !s.total
        ? [{ label: input.runningLabel, value: s.runningDisplay, swatch: colour.total }]
        : [];
    return tooltipHtml(s.longLabel ?? s.label, [
      { label: input.valueLabel, value: s.display, swatch, hatched: s.pending },
      ...running,
    ]);
  };
}

/** The invisible base and the signed, labelled step (stacked, `stackStrategy: 'all'`). */
function waterfallSeries(
  t: ChartTheme,
  input: WaterfallOptionInput,
  bars: readonly WaterfallBar[],
  horizontal: boolean,
) {
  const { steps } = input;
  const colour = waterfallColours(t, input.tones ?? {});
  const fillOf = (b: WaterfallBar, i: number) =>
    steps[i]?.pending ? t.hatch(colour[b.kind]) : colour[b.kind];
  const stack = {
    type: 'bar',
    stack: 'waterfall',
    stackStrategy: 'all',
    emphasis: { disabled: true },
  };
  return [
    {
      ...stack,
      name: 'base',
      silent: true,
      data: bars.map((b) => b.base),
      itemStyle: { color: 'transparent' },
      tooltip: { show: false },
    },
    {
      ...stack,
      name: input.valueLabel,
      barCategoryGap: '28%',
      barMinHeight: MIN_BAR,
      data: bars.map((b, i) => ({ value: b.delta, itemStyle: { color: fillOf(b, i) } })),
      itemStyle: { borderRadius: 4 },
      // Every bar says its value: text tokens, never the bar's colour.
      label: {
        show: true,
        position: horizontal ? 'right' : 'top',
        distance: 4,
        color: t.foreground,
        fontSize: 11,
        fontFamily: t.font,
        formatter: (p: { dataIndex: number }) => steps[p.dataIndex]?.display ?? '',
      },
      labelLayout: { hideOverlap: false },
      ...markLines(t, input.marks, horizontal ? 'xAxis' : 'yAxis'),
    },
  ];
}

export function waterfallOption(t: ChartTheme, input: WaterfallOptionInput) {
  const bars = waterfallBars(input.steps);
  const width = input.width ?? 0;
  const horizontal = waterfallHorizontal(input, width);
  const categories = categoryAxisFor(
    t,
    input.steps.map((s) => s.label),
    width,
    horizontal,
  );
  const values = valueAxisFor(t, input, bars);
  return {
    ...motion(t, input.steps.length),
    textStyle: { fontFamily: t.font },
    // Room above (or right of) the bars for their value labels.
    grid: horizontal ? { ...gridBase(), right: 64 } : gridBase(20),
    xAxis: horizontal ? values : categories,
    yAxis: horizontal ? { ...categories, inverse: true } : values,
    tooltip: {
      ...touchTooltip(t),
      axisPointer: shadowPointer(t),
      formatter: waterfallTooltip(input, bars, waterfallColours(t, input.tones ?? {})),
    },
    series: waterfallSeries(t, input, bars, horizontal),
  };
}
