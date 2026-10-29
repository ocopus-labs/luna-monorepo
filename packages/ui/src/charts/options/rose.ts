/**
 * The `RoseChart` option (VIZ-3): a figure around a cycle (orders by hour
 * of the day, covers by weekday) as petals on a polar grid, in the
 * caller's order (a cycle is never sorted). Area-true: a petal's **area**
 * follows the figure (its radius is the square root), so a busy hour isn't
 * exaggerated. One tone; the petals the caller marks (`highlight`, the
 * peak) in lime. Every category is named around the rim; when they don't
 * fit, a regular stride (every 2nd, 3rd hour) from the first, so the cycle
 * can still be counted. Pure data (`test/chart-options-parts.test.ts`);
 * draws with `cartesian` (bars) + `radial` (polar).
 */
import { m } from '@ocopus/i18n/messages';
import { tooltipHtml, type ChartSize, type ChartTheme } from '../engine/theme';
import { labelBase, toneFill, type ChartAccent } from '../engine/theme-kit';
import { touchTooltip } from './cartesian';
import { validPart } from './parts';

export interface RoseDatum {
  id: string;
  /** Rim label ("12", "Mon"). */
  label: string;
  /** Tooltip / table name ("12:00 to 13:00"). */
  longLabel?: string;
  value: number;
  display: string;
}

/** Rim labels sit at about this fraction of the box's half-width. */
const LABEL_RADIUS = 0.88;
const GAP = 6;

/** Every nth label: 1 when they all fit around the rim at this size. */
export function roseStride(t: ChartTheme, labels: readonly string[], size?: ChartSize): number {
  const r = size && size.width > 0 ? (Math.min(size.width, size.height) / 2) * LABEL_RADIUS : 0;
  if (r <= 0 || labels.length === 0) return 1;
  const slot = (2 * Math.PI * r) / labels.length;
  const need = Math.max(0, ...labels.map((l) => t.textWidth(l))) + GAP;
  return Math.max(1, Math.ceil(need / slot));
}

export interface RoseOptionInput {
  data: readonly RoseDatum[];
  tone?: ChartAccent;
  /** Ids drawn in lime (the peak, the hour that matters). */
  highlight?: readonly string[];
  valueLabel?: string;
}

/** The radius figure of a petal: the square root, so the area is true. */
export const petal = (v: number) => (validPart(v) ? Math.sqrt(v) : 0);

export function roseOption(t: ChartTheme, input: RoseOptionInput, size?: ChartSize) {
  const c = t.color(toneFill(input.tone ?? 3));
  const lime = t.color(toneFill('primary'));
  const marked = new Set(input.highlight ?? []);
  const labels = input.data.map((d) => d.label);
  const stride = roseStride(t, labels, size);
  const valueLabel = input.valueLabel ?? m.ui_chart_value();
  const split = {
    lineStyle: { color: t.alpha(t.border, 0.6), type: [3, 3] as number[], width: 1 },
  };
  return {
    ...(t.motion
      ? { animationDuration: 400, animationEasing: 'cubicOut' as const }
      : { animation: false }),
    textStyle: { fontFamily: t.font },
    polar: { radius: ['6%', '78%'], center: ['50%', '50%'] },
    angleAxis: {
      type: 'category' as const,
      data: labels,
      startAngle: 90 + 180 / Math.max(1, labels.length),
      clockwise: true,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { show: false },
      axisLabel: { ...labelBase(t), margin: 8, interval: stride - 1, hideOverlap: false },
      axisPointer: { show: false },
    },
    radiusAxis: {
      type: 'value' as const,
      min: 0,
      max: Math.max(1, ...input.data.map((d) => petal(d.value))),
      splitNumber: 3,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { show: false },
      splitLine: split,
    },
    tooltip: {
      ...touchTooltip(t),
      trigger: 'item' as const,
      formatter: (p: unknown) => {
        const d = input.data[(p as { dataIndex?: number }).dataIndex ?? -1];
        if (!d) return '';
        const sw = marked.has(d.id) ? lime : c;
        return tooltipHtml(d.longLabel ?? d.label, [
          { label: valueLabel, value: d.display, swatch: sw },
        ]);
      },
    },
    series: [
      {
        type: 'bar',
        coordinateSystem: 'polar',
        barCategoryGap: '10%',
        roundCap: false,
        itemStyle: { borderRadius: 3 },
        emphasis: { focus: 'self' as const },
        data: input.data.map((d) => ({
          id: d.id,
          value: petal(d.value),
          itemStyle: { color: marked.has(d.id) ? lime : t.alpha(c, 0.85) },
        })),
      },
    ],
  };
}
