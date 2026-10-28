/**
 * The `LineChart` and `AreaChart` option (VIZ-2): one line per series,
 * smooth, straight or stepped, optionally filled (`overlap`), stacked, or
 * stacked to 100 %. Forecast rows are "not yet": an unstacked line goes
 * dashed over a hatched fill from the last real point; stacked areas get a
 * hatched band behind the forecast rows. Pure data
 * (`test/chart-options.test.ts`); draws with the `cartesian` part, plus
 * `markers` for target lines or a stacked forecast band and `zoom` for zoom.
 */
import { categoryAxis, gridBase, motion, type ChartTheme } from '../engine/theme';
import {
  axisTooltip,
  forecastStart,
  gridBottom,
  markLines,
  resolveSeries,
  seriesRow,
  toRows,
  zoomOption,
  type ChartMark,
  type ChartSeries,
  type ResolvedSeries,
  type Row,
  type SeriesDatum,
} from './cartesian';
import { scaleAxis, type ValueScale } from './scale';
import { fitCategoryAxis, type CategoryKind } from './labels';

export type LineCurve = 'smooth' | 'linear' | 'step';
/** `none` = lines only; `overlap` = each line over its own soft fill. */
export type AreaMode = 'none' | 'overlap' | 'stacked' | 'percent';

export interface LineOptionInput {
  data: readonly SeriesDatum[];
  series: readonly ChartSeries[];
  area?: AreaMode;
  curve?: LineCurve;
  scale?: ValueScale;
  formatTick?: (value: number) => string;
  marks?: readonly ChartMark[];
  zoom?: boolean;
  /** Pill text of the stacked forecast band ("Forecast"). */
  forecastLabel?: string;
  /** The chart box width in px (from `EChart`): fits the category labels. */
  width?: number;
  /** `named` (outlets, steps: every label shown, wrapped) or `ordered` (days: a regular stride). */
  categories?: CategoryKind;
}

const stackedMode = (a: AreaMode) => a === 'stacked' || a === 'percent';

/** Whether the option draws mark lines or areas (the `markers` part). */
export function lineNeedsMarkers(input: Pick<LineOptionInput, 'marks' | 'area' | 'data'>) {
  const forecastBand = stackedMode(input.area ?? 'none') && input.data.some((d) => d.forecast);
  return !!input.marks?.length || forecastBand;
}

/** A vertical fade of a tone, `from` alpha at the top to `to` at the base. */
export function fade(t: ChartTheme, c: string, from: number, to = 0) {
  return {
    type: 'linear',
    x: 0,
    y: 0,
    x2: 0,
    y2: 1,
    colorStops: [
      { offset: 0, color: t.alpha(c, from) },
      { offset: 1, color: t.alpha(c, to) },
    ],
  };
}

/** Each row's values as shares of the row's total (100 % stacking). */
export function percentShares(rows: readonly Row[], keys: readonly string[]): Row[] {
  return rows.map((d) => {
    const total = keys.reduce((sum, k) => sum + Math.max(0, d.values[k] ?? 0), 0);
    const values: Record<string, number | null> = {};
    for (const k of keys) {
      const v = d.values[k];
      values[k] = v == null ? null : total > 0 ? +((Math.max(0, v) / total) * 100).toFixed(2) : 0;
    }
    return { ...d, values };
  });
}

function curveOf(curve: LineCurve) {
  if (curve === 'step') return { step: 'middle' as const };
  if (curve === 'linear') return { smooth: false };
  return { smooth: 0.3, smoothMonotone: 'x' as const };
}

interface Ctx {
  t: ChartTheme;
  area: AreaMode;
  curve: LineCurve;
  rows: readonly Row[];
  split: number;
  lone: boolean;
}

function baseLine(ctx: Ctx, s: ResolvedSeries) {
  return {
    type: 'line',
    name: s.label,
    ...curveOf(ctx.curve),
    showSymbol: ctx.lone,
    symbol: 'circle',
    symbolSize: 7,
    connectNulls: false,
    itemStyle: { color: s.c, borderColor: ctx.t.background, borderWidth: 2 },
    emphasis: { disabled: true },
    ...(ctx.rows.length > 500 ? { sampling: 'lttb' } : {}),
    ...(stackedMode(ctx.area) ? { stack: 'all' } : {}),
  };
}

function areaFill(ctx: Ctx, s: ResolvedSeries) {
  const { t, area } = ctx;
  if (area === 'none') return {};
  if (s.pending) return { areaStyle: { color: t.hatch(s.c) } };
  return { areaStyle: { color: stackedMode(area) ? fade(t, s.c, 0.4, 0.12) : fade(t, s.c, 0.1) } };
}

/** The dashed, hatched copy of a line from its last real point on. */
function forecastLine(ctx: Ctx, s: ResolvedSeries, value: (d: Row) => number | null) {
  const { t, rows, split, area } = ctx;
  const fill =
    area === 'none' ? {} : { areaStyle: { color: t.hatch(s.c, { base: 0.08, stripe: 0.35 }) } };
  return {
    ...baseLine(ctx, s),
    data: rows.map((d, i) => (i >= split - 1 ? value(d) : null)),
    lineStyle: { color: s.c, width: 1.5, type: [4, 3] },
    ...fill,
    z: 2,
  };
}

function oneSeries(ctx: Ctx, s: ResolvedSeries) {
  const { rows, split, area } = ctx;
  const value = (d: Row) => d.values[s.key] ?? null;
  const line = {
    ...baseLine(ctx, s),
    lineStyle: { color: s.c, width: 1.75, ...(s.pending ? { type: [4, 4] } : {}) },
    ...areaFill(ctx, s),
    z: 3,
  };
  // Unstacked forecast: the real line stops at the last real point and a
  // dashed, hatched copy carries on from there.
  if (split <= 0 || stackedMode(area)) return [{ ...line, data: rows.map(value) }];
  return [
    { ...line, data: rows.map((d, i) => (i < split ? value(d) : null)) },
    forecastLine(ctx, s, value),
  ];
}

/** The hatched band behind the forecast rows of a stacked chart. */
function forecastBand(ctx: Ctx, label: string) {
  const { t, rows, split } = ctx;
  if (split < 0 || !stackedMode(ctx.area)) return {};
  return {
    markArea: {
      silent: true,
      itemStyle: { color: t.hatch(t.muted, { base: 0.04, stripe: 0.18 }) },
      label: {
        show: !!label,
        color: t.muted,
        fontSize: 11,
        fontFamily: t.font,
        position: 'insideTop',
      },
      data: [[{ xAxis: rows[split]?.label, name: label }, { xAxis: rows.at(-1)?.label }]],
    },
  };
}

/**
 * 100 % stacking (`percent`): the rows as shares, and the " · 42%" a tooltip
 * adds after the caller's value. Otherwise the rows as given and no suffix.
 */
export function shareView<R extends Row>(rows: R[], keys: readonly string[], percent: boolean) {
  if (!percent) return { rows, share: () => '' };
  const shares = percentShares(rows, keys) as R[];
  return {
    rows: shares,
    share: (i: number, key: string) => ` · ${Math.round(shares[i]?.values[key] ?? 0)}%`,
  };
}

export function lineOption(t: ChartTheme, input: LineOptionInput) {
  const { area = 'none', curve = 'smooth', zoom = false } = input;
  const percent = area === 'percent';
  const raw = toRows(input.data);
  const { rows, share } = shareView(
    raw,
    input.series.map((s) => s.key),
    percent,
  );
  const list = resolveSeries(t, input.series);
  const ctx: Ctx = { t, area, curve, rows, split: forecastStart(rows), lone: rows.length === 1 };
  const series = list.flatMap((s) => oneSeries(ctx, s));
  if (series[0]) {
    Object.assign(
      series[0],
      markLines(t, input.marks),
      forecastBand(ctx, input.forecastLabel ?? ''),
    );
  }
  return {
    ...motion(t, 1),
    textStyle: { fontFamily: t.font },
    grid: { ...gridBase(), bottom: gridBottom(zoom) },
    xAxis: {
      ...fitCategoryAxis(
        t,
        categoryAxis(
          t,
          rows.map((d) => d.label),
        ),
        { width: input.width ?? 0, kind: input.categories ?? 'ordered' },
      ),
      boundaryGap: false,
      axisPointer: { type: 'line', lineStyle: { color: t.border, width: 1 } },
    },
    yAxis: percent
      ? scaleAxis(t, { kind: 'percent' })
      : scaleAxis(t, input.scale, input.formatTick),
    tooltip: axisTooltip(t, raw, (d) => {
      const i = raw.indexOf(d);
      return list.map((s) => {
        const r = seriesRow(s, d);
        return { ...r, value: r.value + share(i, s.key) };
      });
    }),
    ...zoomOption(t, zoom),
    series,
  };
}
