/**
 * What the VIZ-2 cartesian builders share (charts-plan §4): the row and
 * series shapes, target / average lines, zoom, and the tooltip that works
 * on a tablet. Pure data, no runtime.
 */
import type { ChartTone } from '../tones';
import { chartToneVar } from '../tones';
import { tooltipBase, tooltipHtml, type ChartTheme, type TooltipRow } from '../engine/theme';
import { dataZoomSlider, markLineStyle } from '../engine/theme-kit';
import { axisIndex } from './shared';

/** One category (a day, an hour, a month) with a value per series. */
export interface SeriesDatum {
  /** Stable row id ("2026-10-08"). */
  id: string;
  /** Axis label ("8 Oct"). */
  label: string;
  /** Long label for the tooltip and the text equivalent ("Thu, 8 Oct"). */
  longLabel?: string;
  /** Series values (server figures; never summed across currencies). `null` = no data. */
  values: Record<string, number | null>;
  /** Preformatted values for the tooltip and the table ("₹6,420"). */
  display: Record<string, string>;
  /**
   * A projected period, not a real one yet: lines go dashed over a hatched
   * area, bars are hatched (hatching means "not yet", archetypes §0.3).
   */
  forecast?: boolean;
}

export interface ChartSeries {
  /** Data key on each row. */
  key: string;
  label: string;
  tone: ChartTone;
  /** Pending data (not settled yet): hatched, and said "pending" in words. */
  pending?: boolean;
}

/** A dashed target or average line across the plot, with a small pill label. */
export interface ChartMark {
  id: string;
  /** The value on the value axis (a server figure, e.g. the target or the period's average). */
  value: number;
  /** Preformatted pill text ("Target ₹50,000", "Average 34"). */
  label: string;
}

/** Rows normalised for the builders: the title is always set. */
export interface Row extends SeriesDatum {
  title: string;
}

export function toRows(data: readonly SeriesDatum[]): Row[] {
  return data.map((d) => ({
    ...d,
    title: d.longLabel ?? d.label,
    values: { ...d.values },
    display: { ...d.display },
  }));
}

export function resolveSeries(t: ChartTheme, series: readonly ChartSeries[]) {
  return series.map((s) => ({ ...s, c: t.color(chartToneVar(s.tone)) }));
}
export type ResolvedSeries = ReturnType<typeof resolveSeries>[number];

/**
 * Tablet touch: a tap shows the tooltip (and moves it), hover still works
 * with a mouse, and the card stays inside the chart.
 */
export function touchTooltip(t: ChartTheme) {
  return { ...tooltipBase(t), triggerOn: 'mousemove|click' as const, confine: true };
}

/** An axis tooltip that lists one row per series with the caller's strings. */
export function axisTooltip(
  t: ChartTheme,
  rows: readonly Row[],
  rowsFor: (d: Row) => TooltipRow[],
  extra: Record<string, unknown> = {},
) {
  return {
    ...touchTooltip(t),
    ...extra,
    formatter: (items: unknown) => {
      const d = rows[axisIndex(items)];
      return d ? tooltipHtml(d.title, rowsFor(d)) : '';
    },
  };
}

/**
 * `markLine` for a series: one dashed line per mark, across the value axis
 * (`axis`, `yAxis` by default; `xAxis` on a horizontal chart). A mark with
 * its own `axis` (scatter: an average x) overrides it.
 */
export function markLines(
  t: ChartTheme,
  marks: readonly (ChartMark & { axis?: 'x' | 'y' })[] | undefined,
  axis: 'xAxis' | 'yAxis' = 'yAxis',
) {
  if (!marks?.length) return {};
  return {
    markLine: {
      ...markLineStyle(t),
      data: marks.map((m) => {
        const along = m.axis ? `${m.axis}Axis` : axis;
        const label = markLineStyle(t, m.label).label;
        // A vertical line's pill sits upright above its end, not along it.
        return {
          name: m.label,
          [along]: m.value,
          label: along === 'xAxis' ? { ...label, position: 'end' as const } : { ...label },
        };
      }),
    },
  };
}

/**
 * Brush zoom (`zoom` prop): the slim slider under the plot plus panning
 * inside it. The wheel zooms only with Ctrl held and a drag on the plot
 * doesn't swallow the page's scroll, so a long page still scrolls on a tablet.
 */
export function zoomOption(t: ChartTheme, on: boolean, tone: ChartTone | 'primary' = 1) {
  if (!on) return {};
  const [inside, slider] = dataZoomSlider(t, tone);
  return {
    dataZoom: [
      {
        ...inside,
        zoomOnMouseWheel: 'ctrl',
        moveOnMouseWheel: false,
        moveOnMouseMove: true,
        preventDefaultMouseMove: false,
      },
      slider,
    ],
  };
}

/** The grid's bottom: room for the zoom slider when it's on. */
export function gridBottom(zoom: boolean): number {
  return zoom ? 28 : 0;
}

/** Rows drawn as a projection: the index of the first forecast row, or -1. */
export function forecastStart(rows: readonly Row[]): number {
  return rows.findIndex((d) => d.forecast);
}

/** A tooltip row for one series at one row, "pending" said in the value. */
export function seriesRow(s: ResolvedSeries, d: Row): TooltipRow {
  return {
    label: s.label,
    value: d.display[s.key] ?? '',
    swatch: s.c,
    hatched: s.pending || d.forecast,
  };
}

/** The keyboard read-out of one category: "8 Oct · Net sales ₹1,000 · Orders 34". */
export function seriesReadout(
  d: SeriesDatum | undefined,
  series: readonly ChartSeries[],
  forecastWord: (label: string) => string,
): string {
  if (!d) return '';
  const name = d.longLabel ?? d.label;
  const parts = [d.forecast ? forecastWord(name) : name];
  for (const s of series) {
    const v = d.display[s.key];
    if (v) parts.push(`${s.label} ${v}`);
  }
  return parts.join(' · ');
}

/** Legend entries for series: lines as a stroke, bars and areas as a swatch, pending hatched. */
export function seriesLegend(series: readonly ChartSeries[], mark: 'line' | 'swatch') {
  return series.map((s) => ({
    key: s.key,
    label: s.label,
    colour: chartToneVar(s.tone),
    mark: s.pending ? (mark === 'line' ? ('dashed' as const) : ('hatched' as const)) : mark,
  }));
}
