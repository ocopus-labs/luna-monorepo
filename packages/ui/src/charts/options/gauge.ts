/**
 * The `GaugeChart` and `ProgressRing` maths, and the gauge option (VIZ-3):
 * one figure against a target. A 240° track, the figure as a thick
 * rounded arc, the target as a short tick across the track, and optional
 * bands (thresholds) as a thin outer ring in status tokens whose meaning is
 * in the legend. The figure's colour is the band it falls in, else lime
 * (it is the thing that matters). Never for a change over time.
 *
 * The figure and words are markup over the canvas (`GaugeChart`), so they
 * stay crisp and are never drawn on a shape. Pure data
 * (`test/chart-options-parts.test.ts`); draws with the `radial` part.
 */
import type { ChartTheme } from '../engine/theme';
import { toneFill, type ChartAccent } from '../engine/theme-kit';

/** A threshold band: from the previous band's `to` (or 0) up to `to`. */
export interface GaugeBand {
  to: number;
  tone: ChartAccent;
  /** What the band means ("Behind", "On track"). */
  label: string;
}

export const GAUGE_START = 210;
export const GAUGE_END = -30;

/** The ratio drawn (0–1, clamped) and the true one (may pass 1, or be null). */
export function progressOf(value: number, max: number): { drawn: number; ratio: number | null } {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0)
    return { drawn: 0, ratio: null };
  const ratio = value / max;
  return { drawn: Math.min(1, Math.max(0, ratio)), ratio };
}

const pct = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

/** "72%"; "112%" past the target; "—" without a target. */
export function ratioText(ratio: number | null): string {
  return ratio === null ? '—' : `${pct.format(ratio * 100)}%`;
}

/** Bands sorted by `to`, valid only (finite, > 0, ≤ max is not required). */
export function sortedBands(bands: readonly GaugeBand[] | undefined): GaugeBand[] {
  return [...(bands ?? [])]
    .filter((b) => Number.isFinite(b.to) && b.to > 0)
    .sort((a, b) => a.to - b.to);
}

/** The band a value falls in (the first whose `to` is above it, else the last). */
export function bandOf(bands: readonly GaugeBand[], value: number): GaugeBand | null {
  if (!bands.length) return null;
  return bands.find((b) => value < b.to) ?? bands[bands.length - 1] ?? null;
}

export interface GaugeOptionInput {
  value: number;
  max: number;
  target?: number;
  bands?: readonly GaugeBand[];
  /** Colour of the figure when there are no bands (default lime). */
  tone?: ChartAccent;
}

/** Colour stops of the outer band ring, as fractions of `max`. */
function bandStops(t: ChartTheme, bands: readonly GaugeBand[], max: number): [number, string][] {
  return bands.map((b) => [Math.min(1, b.to / max), t.alpha(t.color(toneFill(b.tone)), 0.7)]);
}

const hidden = {
  axisTick: { show: false },
  splitLine: { show: false },
  axisLabel: { show: false },
  pointer: { show: false },
  anchor: { show: false },
  title: { show: false },
  detail: { show: false },
};

export function gaugeOption(t: ChartTheme, input: GaugeOptionInput) {
  const max = input.max > 0 ? input.max : 1;
  const bands = sortedBands(input.bands);
  const value = Math.min(max, Math.max(0, Number.isFinite(input.value) ? input.value : 0));
  const band = bandOf(bands, input.value);
  const fill = t.color(toneFill(band?.tone ?? input.tone ?? 'primary'));
  const base = {
    type: 'gauge',
    center: ['50%', '56%'],
    startAngle: GAUGE_START,
    endAngle: GAUGE_END,
    min: 0,
    max,
    ...hidden,
  };
  const series: Record<string, unknown>[] = [
    {
      ...base,
      radius: '86%',
      progress: { show: true, width: 14, roundCap: true, itemStyle: { color: fill } },
      axisLine: { roundCap: true, lineStyle: { width: 14, color: [[1, t.alpha(t.muted, 0.14)]] } },
      data: [{ value }],
    },
  ];
  if (bands.length) {
    const last = bands[bands.length - 1];
    const stops = bandStops(t, bands, max);
    if ((last?.to ?? 0) < max) stops.push([1, t.alpha(t.muted, 0.14)]);
    series.push({
      ...base,
      radius: '98%',
      silent: true,
      axisLine: { lineStyle: { width: 4, color: stops } },
      data: [],
    });
  }
  const target = input.target;
  if (target !== undefined && Number.isFinite(target) && target > 0) {
    series.push({
      ...base,
      radius: '86%',
      silent: true,
      axisLine: { show: false },
      // The tick is a pointer moved out to the track (a short bar across it).
      pointer: {
        show: true,
        icon: 'rect',
        length: '24%',
        width: 3,
        offsetCenter: [0, '-90%'],
        itemStyle: { color: t.foreground },
      },
      data: [{ value: Math.min(max, target) }],
    });
  }
  return {
    ...(t.motion
      ? { animationDuration: 600, animationEasing: 'cubicOut' as const }
      : { animation: false }),
    series,
  };
}
