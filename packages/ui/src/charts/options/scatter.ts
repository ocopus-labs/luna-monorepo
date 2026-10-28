/**
 * The `ScatterChart` option (VIZ-2): one dot per item on two value axes
 * (price against units sold, bill size against time at the table), grouped
 * by tone, optionally sized by a third figure (a bubble chart, area-true:
 * the radius follows the square root). Dots are translucent with a
 * page-colour ring so overlaps stay readable. Pure data
 * (`test/chart-options.test.ts`); draws with the `scatter` part (no bar or
 * line), plus `markers` for average lines and `zoom` for zoom.
 */
import { tooltipHtml, type ChartTheme } from '../engine/theme';
import { gridBottom, markLines, touchTooltip, zoomOption, type ChartMark } from './cartesian';
import { chartToneVar, type ChartTone } from '../tones';
import { scaleAxis, type ValueScale } from './scale';

export interface ScatterPoint {
  id: string;
  /** The item ("Paneer tikka"). */
  label: string;
  x: number;
  y: number;
  /** Bubble size figure (orders, revenue); omitted = a plain dot. */
  size?: number;
  /** Group key (`ScatterGroup.key`); omitted = the first group. */
  group?: string;
  /** Preformatted for the tooltip and the table. */
  display: { x: string; y: string; size?: string };
}

export interface ScatterGroup {
  key: string;
  label: string;
  tone: ChartTone;
}

export interface ScatterOptionInput {
  points: readonly ScatterPoint[];
  groups: readonly ScatterGroup[];
  xLabel: string;
  yLabel: string;
  sizeLabel?: string;
  xScale?: ValueScale;
  yScale?: ValueScale;
  /** Dashed lines at an x value (`axis: 'x'`) or a y value (default). */
  marks?: readonly (ChartMark & { axis?: 'x' | 'y' })[];
  zoom?: boolean;
}

/** Above this many dots ECharts draws them in one pass (`large`). */
export const LARGE_SCATTER = 2000;
const MIN_R = 6;
const MAX_R = 30;

export function scatterNeedsMarkers(input: Pick<ScatterOptionInput, 'marks'>) {
  return !!input.marks?.length;
}

/** Symbol size (diameter) for a bubble: area grows with the value. */
export function bubbleSize(value: number | undefined, max: number): number {
  if (value === undefined || max <= 0) return 9;
  const r = Math.sqrt(Math.max(0, value) / max);
  return Math.round(MIN_R * 2 + (MAX_R * 2 - MIN_R * 2) * r);
}

/** A value axis with its name: under the middle of the x axis, above the y axis. */
function scatterAxis(
  t: ChartTheme,
  scale: ValueScale | undefined,
  name: string,
  place: 'middle' | 'end',
) {
  return {
    ...scaleAxis(t, scale),
    scale: true,
    name,
    nameLocation: place,
    nameGap: place === 'middle' ? 28 : 12,
    nameTextStyle: {
      color: t.muted,
      fontSize: 11,
      fontFamily: t.font,
      // The y name starts at the axis, over the tick labels.
      ...(place === 'end' ? { align: 'left' as const } : {}),
    },
  };
}

type ToneGroup = ScatterGroup & { c: string };

/** The item tooltip: x, y and (for bubbles) the size figure, in the caller's words. */
function scatterTooltip(t: ChartTheme, input: ScatterOptionInput, tones: readonly ToneGroup[]) {
  const first = tones[0];
  return (p: unknown) => {
    const id = (p as { data?: { id?: string } }).data?.id;
    const d = input.points.find((q) => q.id === id);
    if (!d) return '';
    const swatch = (tones.find((x) => x.key === d.group) ?? first)?.c ?? t.muted;
    const size =
      d.display.size && input.sizeLabel
        ? [{ label: input.sizeLabel, value: d.display.size, swatch }]
        : [];
    return tooltipHtml(d.label, [
      { label: input.xLabel, value: d.display.x, swatch },
      { label: input.yLabel, value: d.display.y, swatch },
      ...size,
    ]);
  };
}

/** One scatter series per group, in the groups' order (tones never cycled). */
function scatterSeries(t: ChartTheme, input: ScatterOptionInput, tones: readonly ToneGroup[]) {
  const { points } = input;
  const first = tones[0]?.key;
  const max = Math.max(0, ...points.map((p) => p.size ?? 0));
  const large = points.length > LARGE_SCATTER ? { large: true, largeThreshold: LARGE_SCATTER } : {};
  const line = markLines(t, input.marks);
  return tones.map((g, i) => ({
    type: 'scatter',
    name: g.label,
    ...large,
    data: points
      .filter((p) => (p.group ?? first) === g.key)
      .map((p) => ({ id: p.id, value: [p.x, p.y], symbolSize: bubbleSize(p.size, max) })),
    // Translucent with a page-colour ring, so overlapping dots stay readable.
    itemStyle: {
      color: t.alpha(g.c, max > 0 ? 0.55 : 0.8),
      borderColor: t.background,
      borderWidth: 1,
    },
    emphasis: { focus: 'series', itemStyle: { color: g.c } },
    ...(i === 0 ? line : {}),
  }));
}

export function scatterOption(t: ChartTheme, input: ScatterOptionInput) {
  const zoom = input.zoom ?? false;
  const tones = input.groups.map((g) => ({ ...g, c: t.color(chartToneVar(g.tone)) }));
  return {
    ...(t.motion
      ? { animationDuration: 400, animationEasing: 'cubicOut' as const }
      : { animation: false }),
    textStyle: { fontFamily: t.font },
    grid: {
      left: 0,
      right: 12,
      top: 24,
      bottom: gridBottom(zoom),
      outerBoundsMode: 'same',
      // 'all': the axis names stay inside the box too.
      outerBoundsContain: 'all',
    },
    xAxis: {
      ...scatterAxis(t, input.xScale, input.xLabel, 'middle'),
      splitLine: { show: false },
    },
    yAxis: scatterAxis(t, input.yScale, input.yLabel, 'end'),
    tooltip: { ...touchTooltip(t), trigger: 'item', formatter: scatterTooltip(t, input, tones) },
    ...zoomOption(t, zoom),
    series: scatterSeries(t, input, tones),
  };
}
