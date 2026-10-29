/**
 * The `StreamChart` model and option (VIZ-4): many series over time as one
 * flowing stack around a centre line (ECharts' themeRiver), for how a mix
 * shifts across a season (category sales by week). Readable by
 * construction:
 *
 * - **at most `max` bands** (8): the biggest series by their total keep
 *   their own band, the rest, and every series under `minShare` of the whole,
 *   are one grey "Other" band (its tooltip row names how many it holds);
 * - every band is named in the legend beside the chart (the canvas carries
 *   no band labels, which would collide where bands thin out);
 * - colour follows the series (its tone, else its place in the list);
 * - ordered periods thin to a regular stride on the axis, never by
 *   collision; the tooltip and the table name every period;
 * - a figure that is missing or below zero is drawn as nothing and named
 *   under the chart.
 *
 * Pure data (`test/chart-options-flow.test.ts`); draws with `flow`
 * (themeRiver + its single axis).
 */
import { m } from '@ocopus/i18n/messages';
import { tooltipHtml, type ChartSize, type ChartTheme, type TooltipRow } from '../engine/theme';
import { chartToneVar, type ChartTone } from '../tones';
import { touchTooltip, type ChartSeries, type SeriesDatum } from './cartesian';
import { slotWidth } from './labels';
import { introMotion } from './shared';
import { OTHER_ID, scaleText, validPart } from './parts';
import type { ValueScale } from './scale';

export const MAX_BANDS = 8;

/** A drawn band: a caller's series, or "Other". */
export interface StreamBand {
  key: string;
  label: string;
  tone: ChartTone;
  /** Set on "Other": the series it holds. */
  members?: ChartSeries[];
  total: number;
}

export interface StreamModel {
  bands: StreamBand[];
  /** Figure per band per period (missing or below zero → 0). */
  values: number[][];
  /** Preformatted per band per period (the caller's, or "Other"'s sum in `scale`). */
  displays: string[][];
  /** "Biryani (Week 3)": figures left out. */
  leftOut: string[];
}

export interface StreamModelInput {
  data: readonly SeriesDatum[];
  series: readonly ChartSeries[];
  scale?: ValueScale;
  max?: number;
  minShare?: number;
}

const figure = (d: SeriesDatum, key: string) => {
  const v = d.values[key];
  return validPart(v) ? v : 0;
};

/** Each series' total over the periods (valid figures only). */
function totals(data: readonly SeriesDatum[], series: readonly ChartSeries[]) {
  return new Map(series.map((s) => [s.key, data.reduce((a, d) => a + figure(d, s.key), 0)]));
}

/** Which series keep a band: the biggest `max - 1` (all, when they fit) above `minShare`. */
function keepers(
  series: readonly ChartSeries[],
  sums: Map<string, number>,
  o: { max: number; minShare: number },
) {
  const whole = [...sums.values()].reduce((a, b) => a + b, 0);
  const big = (s: ChartSeries) => whole > 0 && (sums.get(s.key) ?? 0) / whole >= o.minShare;
  const ranked = [...series]
    .filter((s) => (sums.get(s.key) ?? 0) > 0)
    .sort((a, b) => (sums.get(b.key) ?? 0) - (sums.get(a.key) ?? 0));
  const fits = ranked.length <= o.max && ranked.every(big);
  const keep = fits ? ranked : ranked.slice(0, o.max - 1).filter(big);
  const rest = ranked.filter((s) => !keep.includes(s));
  // A single leftover stays itself: "Other · 1 item" says less.
  return rest.length === 1 ? { keep: [...keep, ...rest], rest: [] } : { keep, rest };
}

/** The drawn bands (in the caller's order, "Other" last) and their figures per period. */
export function streamModel(input: StreamModelInput): StreamModel {
  const max = Math.max(2, Math.round(input.max ?? MAX_BANDS));
  const sums = totals(input.data, input.series);
  const { keep, rest } = keepers(input.series, sums, { max, minShare: input.minShare ?? 0.02 });
  const fmt = scaleText(input.scale);
  const bands: StreamBand[] = input.series
    .map((s, i) => ({ s, tone: s.tone ?? (((i % 8) + 1) as ChartTone) }))
    .filter(({ s }) => keep.includes(s))
    .map(({ s, tone }) => ({ key: s.key, label: s.label, tone, total: sums.get(s.key) ?? 0 }));
  const values = bands.map((b) => input.data.map((d) => figure(d, b.key)));
  const displays = bands.map((b) =>
    input.data.map((d) => d.display[b.key] ?? fmt(figure(d, b.key))),
  );
  if (rest.length) {
    const sum = input.data.map((d) => rest.reduce((a, s) => a + figure(d, s.key), 0));
    bands.push({
      key: OTHER_ID,
      label: m.ui_chart_other(),
      tone: 'muted',
      members: rest,
      total: sum.reduce((a, b) => a + b, 0),
    });
    values.push(sum);
    displays.push(sum.map(fmt));
  }
  return { bands, values, displays, leftOut: streamLeftOut(input) };
}

/** "Biryani (Week 3)" for every figure that is missing or below zero. */
export function streamLeftOut(input: Pick<StreamModelInput, 'data' | 'series'>): string[] {
  return input.data.flatMap((d) =>
    input.series
      .filter((s) => !validPart(d.values[s.key]))
      .map((s) => `${s.label} (${d.longLabel ?? d.label})`),
  );
}

/** A band's name for the legend: "Other · 4 items" for "Other". */
export function bandName(b: StreamBand): string {
  return b.members ? `${b.label} · ${m.ui_chart_item_count({ count: b.members.length })}` : b.label;
}

/** The resolved colour of a band: its tone, or the quiet grey of "Other". */
export function bandColour(t: ChartTheme, b: StreamBand): string {
  return b.members ? t.alpha(t.muted, 0.4) : t.color(chartToneVar(b.tone));
}

/** Every `stride`-th period labelled, from the first, so the axis can be counted. */
export function streamStride(t: ChartTheme, labels: readonly string[], width: number): number {
  const slot = slotWidth({ width: width + 56, count: labels.length });
  const need = Math.max(0, ...labels.map((l) => t.textWidth(l))) + 12;
  return Number.isFinite(slot) && slot > 0 ? Math.max(1, Math.ceil(need / slot)) : 1;
}

export interface StreamOptionInput {
  model: StreamModel;
  data: readonly SeriesDatum[];
}

function streamTooltip(t: ChartTheme, input: StreamOptionInput) {
  const { model, data } = input;
  const formatter = (items: unknown) => {
    const first = (Array.isArray(items) ? items[0] : items) as { data?: unknown[] } | undefined;
    const i = Math.round(Number(first?.data?.[0] ?? -1));
    const d = data[i];
    if (!d) return '';
    const rows: TooltipRow[] = model.bands.map((b, j) => ({
      label: bandName(b),
      value: model.displays[j]?.[i] ?? '',
      swatch: bandColour(t, b),
    }));
    return tooltipHtml(d.longLabel ?? d.label, rows.reverse());
  };
  return {
    ...touchTooltip(t),
    trigger: 'axis' as const,
    axisPointer: {
      type: 'line' as const,
      lineStyle: { color: t.alpha(t.muted, 0.6), width: 1, type: [3, 3] },
    },
    formatter,
  };
}

/** A stream needs a measured box, two periods and a band. */
function drawable(model: StreamModel, data: readonly SeriesDatum[], size: ChartSize): boolean {
  return size.width > 0 && data.length > 1 && model.bands.length > 0;
}

export function streamOption(t: ChartTheme, input: StreamOptionInput, size: ChartSize) {
  const { model, data } = input;
  if (!drawable(model, data, size)) return { series: [] };
  const labels = data.map((d) => d.label);
  const edge = Math.ceil(Math.max(0, ...labels.map((l) => t.textWidth(l))) / 2) + 4;
  const stride = streamStride(t, labels, size.width - edge * 2);
  return {
    ...introMotion(t),
    color: model.bands.map((b) => bandColour(t, b)),
    tooltip: streamTooltip(t, input),
    singleAxis: {
      type: 'value',
      min: 0,
      max: data.length - 1,
      interval: stride,
      left: edge,
      right: edge,
      top: 8,
      bottom: 28,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: t.muted,
        fontSize: 12,
        fontFamily: t.font,
        hideOverlap: false,
        formatter: (v: number) => labels[Math.round(v)] ?? '',
      },
      splitLine: {
        show: true,
        lineStyle: { color: t.alpha(t.border, 0.5), type: [3, 3], width: 1 },
      },
      axisPointer: { show: true, label: { show: false } },
    },
    series: [
      {
        type: 'themeRiver',
        boundaryGap: ['6%', '6%'],
        label: { show: false },
        itemStyle: { borderColor: t.background, borderWidth: 1 },
        emphasis: { focus: 'self', label: { show: false } },
        data: model.bands.flatMap((b, j) =>
          data.map((_, i) => [i, model.values[j]?.[i] ?? 0, b.key]),
        ),
      },
    ],
  };
}
