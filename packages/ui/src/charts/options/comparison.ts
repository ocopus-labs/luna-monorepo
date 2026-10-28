/**
 * The `ComparisonBars` option (analytics-brief §5.2): this period's bar with
 * the comparison period's ghost beside it, same tone, hatched; the still-open
 * bucket hatched with a solid edge. Pure data (`test/chart-options.test.ts`);
 * draws with the `cartesian` part.
 */
import { m } from '@ocopus/i18n/messages';
import { chartToneVar, type ChartTone } from '../tones';
import {
  categoryAxis,
  gridBase,
  motion,
  tooltipBase,
  tooltipHtml,
  type ChartTheme,
} from '../engine/theme';
import { axisIndex, shadowPointer } from './shared';
import { scaleAxis, type ValueScale } from './scale';

export interface ComparisonDatum {
  /** Stable id ("h-14"). */
  id: string;
  /** Axis label ("14:00"). */
  label: string;
  /** Long label for the text equivalent ("14:00 to 15:00"). */
  longLabel?: string;
  /** This period's value (a server figure). */
  value: number;
  /** The comparison period's value: the ghost. */
  ghost: number;
  /** Preformatted for the tooltip and the table ("34 orders", "₹1,250.00"). */
  display: { value: string; ghost: string };
  /** Still accumulating (the current hour): said "so far" in words. */
  pending?: boolean;
}

export interface ComparisonOptionInput {
  data: readonly ComparisonDatum[];
  /** Series names ("Today", "Last Sat"). */
  valueLabel: string;
  ghostLabel: string;
  tone?: ChartTone;
  formatTick?: (value: number) => string;
  /** What the value axis measures (counts get whole ticks). */
  scale?: ValueScale;
}

/** "₹1,250.00 so far" for the open bucket, else the value as given. */
export function comparisonValue(d: ComparisonDatum): string {
  return d.pending ? m.ui_chart_so_far({ value: d.display.value }) : d.display.value;
}

export function comparisonOption(t: ChartTheme, input: ComparisonOptionInput) {
  const { valueLabel, ghostLabel, tone = 1, formatTick, scale } = input;
  const c = t.color(chartToneVar(tone));
  const ghostFill = t.hatch(c);
  const openFill = t.hatch(c, { base: 0.45, period: 4 });
  const rows = input.data.map((d) => ({ ...d, display: { ...d.display } }));
  return {
    ...motion(t, rows.length),
    textStyle: { fontFamily: t.font },
    grid: gridBase(),
    xAxis: categoryAxis(
      t,
      rows.map((d) => d.label),
    ),
    yAxis: scaleAxis(t, scale, formatTick),
    tooltip: {
      ...tooltipBase(t),
      axisPointer: shadowPointer(t),
      formatter: (items: unknown) => {
        const d = rows[axisIndex(items)];
        if (!d) return '';
        return tooltipHtml(d.longLabel ?? d.label, [
          { label: valueLabel, value: comparisonValue(d), swatch: c },
          { label: ghostLabel, value: d.display.ghost, swatch: c, hatched: true },
        ]);
      },
    },
    series: [
      {
        type: 'bar',
        name: ghostLabel,
        data: rows.map((d) => d.ghost),
        barGap: '12%',
        barCategoryGap: '20%',
        itemStyle: { color: ghostFill, borderRadius: 3 },
        emphasis: { disabled: true },
      },
      {
        type: 'bar',
        name: valueLabel,
        data: rows.map((d) =>
          d.pending
            ? { value: d.value, itemStyle: { color: openFill, borderColor: c, borderWidth: 1 } }
            : d.value,
        ),
        itemStyle: { color: c, borderRadius: 3 },
        emphasis: { disabled: true },
      },
    ],
  };
}
