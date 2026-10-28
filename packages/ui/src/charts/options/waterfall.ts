/**
 * The `WaterfallChart` option (VIZ-2): how a starting figure becomes an end
 * figure step by step (gross sales → discounts → refunds → net; opening
 * cash → sales → payouts → closing). Each step floats from the running
 * figure before it; totals stand on zero. Increases and decreases are the
 * two poles (a tone and `destructive`), totals the lime that marks the
 * answer; a pending step is hatched. Two stacked bar series with
 * `stackStrategy: 'all'`: an invisible base and the signed step, so a step
 * that crosses zero still draws as one bar. Pure data
 * (`test/chart-options.test.ts`); draws with the `cartesian` part.
 */
import { categoryAxis, gridBase, motion, tooltipHtml, type ChartTheme } from '../engine/theme';
import { toneFill, type ChartAccent } from '../engine/theme-kit';
import { markLines, touchTooltip, type ChartMark } from './cartesian';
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
  /** Preformatted for the tooltip and the table ("−₹1,200"). */
  display: string;
  /** Preformatted running figure after this step ("₹48,200"), when the caller has it. */
  runningDisplay?: string;
}

export interface WaterfallTones {
  increase?: ChartAccent;
  decrease?: ChartAccent;
  total?: ChartAccent;
}

export interface WaterfallOptionInput {
  steps: readonly WaterfallStep[];
  valueLabel: string;
  runningLabel: string;
  tones?: WaterfallTones;
  scale?: ValueScale;
  marks?: readonly ChartMark[];
}

export interface WaterfallBar {
  /** Where the bar starts (the running figure before it, 0 for a total). */
  base: number;
  /** The signed length of the bar. */
  delta: number;
  kind: 'increase' | 'decrease' | 'total';
}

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

export function waterfallNeedsMarkers(input: Pick<WaterfallOptionInput, 'marks'>) {
  return !!input.marks?.length;
}

export function waterfallOption(t: ChartTheme, input: WaterfallOptionInput) {
  const { steps, tones = {} } = input;
  const bars = waterfallBars(steps);
  const colour = {
    increase: t.color(toneFill(tones.increase ?? 3)),
    decrease: t.color(toneFill(tones.decrease ?? 'destructive')),
    total: t.color(toneFill(tones.total ?? 'primary')),
  };
  const fillOf = (i: number) => {
    const b = bars[i];
    const c = colour[b?.kind ?? 'increase'];
    return steps[i]?.pending ? t.hatch(c) : c;
  };
  return {
    ...motion(t, steps.length),
    textStyle: { fontFamily: t.font },
    grid: gridBase(),
    xAxis: categoryAxis(
      t,
      steps.map((s) => s.label),
    ),
    yAxis: scaleAxis(t, input.scale),
    tooltip: {
      ...touchTooltip(t),
      axisPointer: shadowPointer(t),
      formatter: (items: unknown) => {
        const i = axisIndex(items);
        const s = steps[i];
        if (!s) return '';
        const swatch = colour[bars[i]?.kind ?? 'increase'];
        return tooltipHtml(s.longLabel ?? s.label, [
          { label: input.valueLabel, value: s.display, swatch, hatched: s.pending },
          ...(s.runningDisplay && !s.total
            ? [{ label: input.runningLabel, value: s.runningDisplay, swatch: colour.total }]
            : []),
        ]);
      },
    },
    series: [
      {
        type: 'bar',
        name: 'base',
        stack: 'waterfall',
        stackStrategy: 'all',
        silent: true,
        data: bars.map((b) => b.base),
        itemStyle: { color: 'transparent' },
        emphasis: { disabled: true },
        tooltip: { show: false },
      },
      {
        type: 'bar',
        name: input.valueLabel,
        stack: 'waterfall',
        stackStrategy: 'all',
        barCategoryGap: '28%',
        data: bars.map((b, i) => ({ value: b.delta, itemStyle: { color: fillOf(i) } })),
        itemStyle: { borderRadius: 4 },
        emphasis: { disabled: true },
        ...markLines(t, input.marks),
      },
    ],
  };
}
