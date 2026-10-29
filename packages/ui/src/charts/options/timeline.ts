/**
 * The `TimelineChart` option (VIZ-5): a ranking that changes over time,
 * one period at a time (the top dishes month by month, the best-selling
 * styles week by week through the season), stepped with the ECharts
 * timeline under the bars. Readable by construction:
 *
 * - each period shows its top `max` items as horizontal bars, every bar
 *   named on the left (wrapped, never hidden) with its figure after it;
 * - the value axis is the **same for every period** (the highest figure of
 *   all of them), so a bar that grows really grew;
 * - one tone for every bar, lime for the `highlight` items (named in the
 *   legend), so a tracked item is easy to follow as it moves;
 * - the timeline's period names thin to a regular stride; every period is
 *   in the controls above the chart, the read-out and the table;
 * - playback moves one period every 1.6 s and is never offered under
 *   reduced motion.
 *
 * Pure data (`test/chart-options-time.test.ts`); draws with `time`
 * (timeline) and `cartesian` (bars).
 */
import { categoryAxis, gridBase, tooltipHtml, type ChartTheme } from '../engine/theme';
import { labelBase, toneFill, type ChartAccent } from '../engine/theme-kit';
import { touchTooltip } from './cartesian';
import { rowLabels, slotWidth } from './labels';
import { introMotion } from './shared';

export interface TimelineItem {
  id: string;
  label: string;
  value: number;
  display: string;
}

export interface TimelineFrame {
  id: string;
  /** The timeline's label ("Oct"). */
  label: string;
  /** For the controls, read-out and table ("October 2026"). */
  longLabel?: string;
  items: readonly TimelineItem[];
}

export const MAX_BARS = 8;
export const PLAY_MS = 1600;

const valid = (i: TimelineItem) => Number.isFinite(i.value) && i.value >= 0;

/** A frame's drawn bars: valid figures, biggest first, the top `max`. */
export function frameTop(frame: TimelineFrame | undefined, max: number): TimelineItem[] {
  return [...(frame?.items ?? [])]
    .filter(valid)
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label))
    .slice(0, max);
}

/** "Paneer tikka (Aug)": figures left out, by frame. */
export function timelineLeftOut(frames: readonly TimelineFrame[]): string[] {
  return frames.flatMap((f) =>
    f.items.filter((i) => !valid(i)).map((i) => `${i.label} (${f.longLabel ?? f.label})`),
  );
}

/** The shared top of the value axis: the highest drawn figure of any frame. */
export function timelineMax(frames: readonly TimelineFrame[], max: number): number {
  return Math.max(1, ...frames.flatMap((f) => frameTop(f, max).map((i) => i.value)));
}

/** Every `n`-th period named on the timeline, from the first. */
export function timelineStride(
  t: ChartTheme,
  frames: readonly TimelineFrame[],
  width: number,
): number {
  const slot = slotWidth({ width: width + 56, count: frames.length });
  const need = Math.max(0, ...frames.map((f) => t.textWidth(f.label))) + 12;
  return Number.isFinite(slot) && slot > 0 ? Math.max(1, Math.ceil(need / slot)) : 1;
}

export interface TimelineOptionInput {
  frames: readonly TimelineFrame[];
  index: number;
  max: number;
  tone: ChartAccent;
  highlight: readonly string[];
  valueLabel: string;
  width: number;
}

export function timelineOption(t: ChartTheme, input: TimelineOptionInput) {
  const frame = input.frames[input.index];
  const bars = frameTop(frame, input.max);
  const top = timelineMax(input.frames, input.max);
  const hl = new Set(input.highlight);
  const c = t.color(toneFill(input.tone));
  const lime = t.color(toneFill('primary'));
  const labelW = Math.min(160, Math.max(48, ...bars.map((b) => t.textWidth(b.label))) + 20);
  const stride = timelineStride(t, input.frames, input.width - 48);
  const cat = categoryAxis(
    t,
    bars.map((b) => b.label),
  );
  return {
    ...introMotion(t),
    timeline: {
      type: 'slider' as const,
      axisType: 'category' as const,
      data: input.frames.map((f) => f.label),
      currentIndex: input.index,
      autoPlay: false,
      left: 24,
      right: 24,
      bottom: 4,
      height: 36,
      symbol: 'circle',
      symbolSize: 8,
      lineStyle: { color: t.alpha(t.border, 0.9), width: 2 },
      itemStyle: { color: t.alpha(t.muted, 0.5) },
      checkpointStyle: {
        color: c,
        borderColor: t.background,
        borderWidth: 2,
        symbolSize: 12,
        animation: t.motion,
      },
      progress: { lineStyle: { color: t.alpha(c, 0.6) }, itemStyle: { color: c } },
      controlStyle: { show: false },
      label: {
        ...labelBase(t),
        interval: stride - 1,
        position: 'bottom',
      },
      emphasis: { label: { ...labelBase(t), color: t.foreground }, itemStyle: { color: c } },
    },
    grid: { ...gridBase(4), left: labelW, right: 72, bottom: 56, outerBoundsMode: 'none' },
    xAxis: { type: 'value', show: false, min: 0, max: top },
    yAxis: {
      ...cat,
      inverse: true,
      axisLabel: {
        ...cat.axisLabel,
        ...rowLabels(),
        width: labelW - 12,
        overflow: 'break',
        lineHeight: 14,
      },
      axisPointer: { type: 'none' },
    },
    tooltip: {
      ...touchTooltip(t),
      trigger: 'item' as const,
      formatter: (p: { dataIndex?: number }) => {
        const b = bars[p.dataIndex ?? -1];
        return b
          ? tooltipHtml(`${b.label} · ${frame?.longLabel ?? frame?.label ?? ''}`, [
              { label: input.valueLabel, value: b.display, swatch: hl.has(b.id) ? lime : c },
            ])
          : '';
      },
    },
    series: [
      {
        type: 'bar',
        barMaxWidth: 22,
        data: bars.map((b) => ({
          value: b.value,
          itemStyle: { color: hl.has(b.id) ? lime : t.alpha(c, 0.85), borderRadius: [0, 4, 4, 0] },
        })),
        label: {
          show: true,
          position: 'right',
          distance: 6,
          ...labelBase(t),
          color: t.foreground,
          formatter: (p: { dataIndex: number }) => bars[p.dataIndex]?.display ?? '',
        },
      },
    ],
  };
}
