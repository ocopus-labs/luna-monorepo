/**
 * The `RadarChart` option (VIZ-3): one to three profiles across 3 to 8
 * measures of a different kind (an outlet's speed, rating, repeat guests,
 * waste, sales), each axis from 0 to its own top (`axis.max`, else the
 * highest figure on it), so the shape compares profiles, not units.
 * Thin lines with a faint fill, tones in a fixed order; dashed rings, no
 * axis numbers (each axis's figures are in the tooltip, the read-out and
 * the table, in the caller's words). Every axis is named, wrapped onto two
 * lines in the room at its end. `invert` axes (minutes, waste) read
 * "lower is better": the scale is flipped so out is always better.
 * Pure data (`test/chart-options-parts.test.ts`); draws with `radial`.
 */
import { tooltipHtml, type ChartSize, type ChartTheme } from '../engine/theme';
import { chartToneVar, type ChartTone } from '../tones';
import { touchTooltip } from './cartesian';
import { wrapLabel } from './labels';

export interface RadarAxis {
  key: string;
  label: string;
  /** Top of the axis (a server figure); default the highest value on it. */
  max?: number;
  /** Lower is better (minutes, waste): drawn flipped so out is better. */
  invert?: boolean;
}

export interface RadarSeries {
  key: string;
  label: string;
  tone: ChartTone;
  /** Figures per axis key; `null` = no data. */
  values: Record<string, number | null>;
  /** Preformatted per axis key. */
  display: Record<string, string>;
}

/** Most profiles and axes that stay readable. */
export const MAX_PROFILES = 3;

/** An axis's top: its `max`, else the highest finite figure (never 0). */
export function axisTop(axis: RadarAxis, series: readonly RadarSeries[]): number {
  if (axis.max !== undefined && axis.max > 0) return axis.max;
  const vals = series.map((s) => s.values[axis.key]).filter((v): v is number => Number.isFinite(v));
  return Math.max(1, ...vals);
}

/** A figure on its axis as 0–1 (flipped for `invert`), clamped; null stays null. */
export function radarPoint(
  v: number | null | undefined,
  top: number,
  invert = false,
): number | null {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const f = Math.min(1, Math.max(0, v / top));
  return invert ? 1 - f : f;
}

export interface RadarOptionInput {
  axes: readonly RadarAxis[];
  series: readonly RadarSeries[];
}

function indicatorRoom(size?: ChartSize): number {
  const w = size && size.width > 0 ? size.width : 320;
  return Math.max(56, Math.min(120, Math.floor(w * 0.22)));
}

export function radarOption(t: ChartTheme, input: RadarOptionInput, size?: ChartSize) {
  const series = input.series.slice(0, MAX_PROFILES);
  const tops = input.axes.map((a) => axisTop(a, series));
  const room = indicatorRoom(size);
  const tones = series.map((s) => t.color(chartToneVar(s.tone)));
  return {
    ...(t.motion
      ? { animationDuration: 400, animationEasing: 'cubicOut' as const }
      : { animation: false }),
    textStyle: { fontFamily: t.font },
    radar: {
      center: ['50%', '52%'],
      radius: '66%',
      shape: 'polygon' as const,
      splitNumber: 4,
      indicator: input.axes.map((a) => ({ name: a.label, min: 0, max: 1 })),
      axisName: {
        color: t.muted,
        fontSize: 12,
        fontFamily: t.font,
        lineHeight: 15,
        formatter: (name: string) => wrapLabel(t, { text: name, room }).join('\n'),
      },
      nameGap: 8,
      axisLine: { lineStyle: { color: t.alpha(t.border, 0.8) } },
      splitLine: { lineStyle: { color: t.alpha(t.border, 0.7), type: [3, 3] as number[] } },
      splitArea: { show: false },
    },
    tooltip: {
      ...touchTooltip(t),
      trigger: 'item' as const,
      formatter: (p: unknown) => {
        const i = (p as { seriesIndex?: number; dataIndex?: number }).dataIndex ?? -1;
        const s = series[i];
        if (!s) return '';
        return tooltipHtml(
          s.label,
          input.axes.map((a) => ({
            label: a.label,
            value: s.display[a.key] ?? '—',
            swatch: tones[i] ?? t.muted,
          })),
        );
      },
    },
    series: [
      {
        type: 'radar',
        symbol: 'circle',
        symbolSize: 5,
        emphasis: { focus: 'self' as const, areaStyle: { opacity: 0.3 } },
        data: series.map((s, i) => {
          const c = tones[i] ?? t.muted;
          return {
            name: s.label,
            value: input.axes.map(
              (a, k) => radarPoint(s.values[a.key], tops[k] ?? 1, a.invert) ?? 0,
            ),
            lineStyle: { color: c, width: 2 },
            itemStyle: { color: c, borderColor: t.background, borderWidth: 1 },
            areaStyle: { color: t.alpha(c, series.length > 1 ? 0.1 : 0.18) },
          };
        }),
      },
    ],
  };
}
