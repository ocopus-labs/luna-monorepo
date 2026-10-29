/**
 * The `BoxPlot` option (VIZ-5): how spread out a figure is per group (bill
 * size per outlet, ticket time per station, basket size per weekday), not
 * just its average. Readable by construction:
 *
 * - the five figures are computed here from the caller's samples
 *   (quartiles by linear interpolation; whiskers reach the furthest sample
 *   within 1.5 × the middle half, Tukey), or taken as given (`stats`);
 * - samples past the whiskers are drawn as dots ("outliers") and counted in
 *   the tooltip and the table, so a ₹40,000 party bill doesn't stretch the
 *   box out of sight;
 * - every group is named on its axis (wrapped, never hidden); when named
 *   groups can't fit under the boxes the chart turns horizontal
 *   (`orientation="auto"`);
 * - the legend says what the box, the line and the dots are; a group
 *   without a sample is named in the note.
 *
 * Pure data (`test/chart-options-time.test.ts`); draws with `stats`
 * (boxplot) and `scatter` (the outliers).
 */
import { categoryAxis, gridBase, motion, tooltipHtml, type ChartTheme } from '../engine/theme';
import { toneFill, type ChartAccent } from '../engine/theme-kit';
import { touchTooltip } from './cartesian';
import { fitCategoryAxis, namedFits, rowLabels } from './labels';
import { scaleText } from './parts';
import { scaleAxis, type ValueScale } from './scale';

export interface BoxStats {
  min: number;
  q1: number;
  median: number;
  q3: number;
  max: number;
  /** Samples past the whiskers. */
  outliers: number[];
  /** How many samples (bills, tickets). */
  count: number;
}

export interface BoxGroup {
  id: string;
  label: string;
  longLabel?: string;
  /** Raw figures (one bill each); the five figures are computed from them. */
  samples?: readonly number[];
  /** Or the five figures as the server computed them. */
  stats?: BoxStats;
}

export type BoxOrientation = 'vertical' | 'horizontal' | 'auto';

/** Quantile `p` (0..1) of sorted figures, by linear interpolation. */
export function quantile(sorted: readonly number[], p: number): number {
  if (!sorted.length) return Number.NaN;
  const at = (sorted.length - 1) * p;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  const a = sorted[lo] ?? 0;
  const b = sorted[hi] ?? a;
  return a + (b - a) * (at - lo);
}

/** The five figures and outliers of samples (finite only), or null without any. */
export function boxStats(samples: readonly number[]): BoxStats | null {
  const sorted = samples.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const q1 = quantile(sorted, 0.25);
  const q3 = quantile(sorted, 0.75);
  const reach = 1.5 * (q3 - q1);
  const inside = sorted.filter((v) => v >= q1 - reach && v <= q3 + reach);
  return {
    min: inside[0] ?? q1,
    q1,
    median: quantile(sorted, 0.5),
    q3,
    max: inside[inside.length - 1] ?? q3,
    outliers: sorted.filter((v) => v < q1 - reach || v > q3 + reach),
    count: sorted.length,
  };
}

export interface BoxRow {
  group: BoxGroup;
  stats: BoxStats;
}

/** Groups that can be drawn (with their figures), and the names of those that can't. */
export function boxRows(groups: readonly BoxGroup[]) {
  const rows: BoxRow[] = [];
  const leftOut: string[] = [];
  for (const g of groups) {
    const s = g.stats ?? (g.samples ? boxStats(g.samples) : null);
    const ok = s && [s.min, s.q1, s.median, s.q3, s.max].every(Number.isFinite) && s.min <= s.max;
    if (ok) rows.push({ group: g, stats: s });
    else leftOut.push(g.longLabel ?? g.label);
  }
  return { rows, leftOut };
}

export interface BoxWords {
  max: string;
  q3: string;
  median: string;
  q1: string;
  min: string;
  count: string;
  outliers: string;
}

/** The tooltip, read-out and table lines of one group, in the caller's scale. */
export function boxLines(s: BoxStats, words: BoxWords, scale: ValueScale | undefined) {
  const fmt = scaleText(scale);
  const out = [
    { label: words.max, value: fmt(s.max) },
    { label: words.q3, value: fmt(s.q3) },
    { label: words.median, value: fmt(s.median) },
    { label: words.q1, value: fmt(s.q1) },
    { label: words.min, value: fmt(s.min) },
    { label: words.count, value: scaleText({ kind: 'count' })(s.count) },
  ];
  if (s.outliers.length) {
    const far = s.outliers.map((v) => fmt(v));
    out.push({
      label: words.outliers,
      value: `${s.outliers.length} (${far.slice(0, 3).join(', ')}${far.length > 3 ? ', …' : ''})`,
    });
  }
  return out;
}

export interface BoxOptionInput {
  rows: readonly BoxRow[];
  words: BoxWords;
  scale?: ValueScale;
  tone: ChartAccent;
  orientation: BoxOrientation;
  width: number;
}

/** Whether the boxes lie down: asked, or named groups too narrow to stand. */
export function boxHorizontal(
  input: Pick<BoxOptionInput, 'orientation' | 'rows' | 'width'>,
): boolean {
  if (input.orientation !== 'auto') return input.orientation === 'horizontal';
  return input.width > 0 && !namedFits({ width: input.width, count: input.rows.length });
}

/**
 * The value axis runs over the whiskers, not the outliers: one ₹40,000
 * party bill would squash every box flat. Outliers inside it are dots;
 * those past an end are counted on one marker at that edge ("+3"), and
 * listed in the tooltip and the table.
 */
export function boxExtent(rows: readonly BoxRow[]) {
  const top = Math.max(...rows.map((r) => r.stats.max));
  const bottom = Math.min(...rows.map((r) => r.stats.min));
  const pad = (top - bottom || Math.abs(top) || 1) * 0.12;
  return { min: bottom >= 0 ? Math.max(0, bottom - pad) : bottom - pad, max: top + pad };
}

/** Outlier dots inside the axis, and one counted marker per group per edge past it. */
/** A counted marker at an edge of the value axis: `count` outliers past it. */
export interface BoxEdge {
  i: number;
  at: number;
  count: number;
  up: boolean;
}

export function boxOutliers(rows: readonly BoxRow[], ext: { min: number; max: number }) {
  const dots: [number, number][] = [];
  const edges: BoxEdge[] = [];
  rows.forEach((r, i) => {
    const out = r.stats.outliers;
    for (const v of out) if (v >= ext.min && v <= ext.max) dots.push([i, v]);
    const above = out.filter((v) => v > ext.max).length;
    const below = out.filter((v) => v < ext.min).length;
    if (above) edges.push({ i, at: ext.max, count: above, up: true });
    if (below) edges.push({ i, at: ext.min, count: below, up: false });
  });
  return { dots, edges };
}

/** A point on the chart: (group, figure), turned for a horizontal chart. */
type At = (i: number, v: number) => number[];

interface BoxAxes {
  xAxis: Record<string, unknown>;
  yAxis: Record<string, unknown>;
  flat: boolean;
  ext: { min: number; max: number };
}

/** The group axis (every name, wrapped or one per row) and the value axis over the whiskers. */
function boxAxes(t: ChartTheme, input: BoxOptionInput): BoxAxes {
  const flat = boxHorizontal(input);
  const base = categoryAxis(
    t,
    input.rows.map((r) => r.group.label),
  );
  const cat = flat
    ? { ...base, axisLabel: { ...base.axisLabel, ...rowLabels() }, inverse: true }
    : fitCategoryAxis(t, base, { width: input.width, kind: 'named' });
  const groups = { ...cat, axisPointer: { type: 'none' } };
  const ext = boxExtent(input.rows);
  const axis = scaleAxis(t, input.scale);
  // The padded ends aren't round figures: only the ticks inside them are named.
  const values = {
    ...axis,
    min: ext.min,
    max: ext.max,
    axisLabel: { ...axis.axisLabel, showMinLabel: false, showMaxLabel: false },
  };
  return flat
    ? { xAxis: values, yAxis: groups, flat, ext }
    : { xAxis: groups, yAxis: values, flat, ext };
}

/** The group a tooltip is about: a box by its index, a dot or a marker by its value. */
function tipGroup(flat: boolean) {
  return (p: { seriesIndex?: number; dataIndex?: number; data?: unknown }): number => {
    if (p.seriesIndex === 0) return p.dataIndex ?? -1;
    const d = p.data as { value?: number[] } | number[] | undefined;
    const v = Array.isArray(d) ? d : (d?.value ?? []);
    return v[flat ? 1 : 0] ?? -1;
  };
}

function boxTooltip(t: ChartTheme, input: BoxOptionInput, flat: boolean) {
  const groupOf = tipGroup(flat);
  return {
    ...touchTooltip(t),
    trigger: 'item' as const,
    formatter: (p: { seriesIndex?: number; dataIndex?: number; data?: unknown }) => {
      const r = input.rows[groupOf(p)];
      if (!r) return '';
      const lines = boxLines(r.stats, input.words, input.scale);
      return tooltipHtml(
        r.group.longLabel ?? r.group.label,
        lines.map((l) => ({ ...l, swatch: 'transparent' })),
      );
    },
  };
}

/** The "+3" marker at an edge, pointing past it. */
function edgeMarker(t: ChartTheme, e: BoxEdge, o: { at: At; flat: boolean }) {
  const turn = o.flat ? 90 : 0;
  const side = { up: o.flat ? 'right' : 'top', down: o.flat ? 'left' : 'bottom' } as const;
  return {
    value: o.at(e.i, e.at),
    symbolRotate: e.up ? -turn : 180 - turn,
    label: {
      show: true,
      position: e.up ? side.up : side.down,
      distance: 4,
      formatter: `+${e.count}`,
      color: t.foreground,
      fontSize: 11,
      fontFamily: t.font,
    },
  };
}

function boxSeries(t: ChartTheme, input: BoxOptionInput, axes: BoxAxes) {
  const c = t.color(toneFill(input.tone));
  const { dots, edges } = boxOutliers(input.rows, axes.ext);
  const at: At = (i, v) => (axes.flat ? [v, i] : [i, v]);
  return [
    {
      type: 'boxplot',
      boxWidth: [8, 36],
      data: input.rows.map((r) => [
        r.stats.min,
        r.stats.q1,
        r.stats.median,
        r.stats.q3,
        r.stats.max,
      ]),
      itemStyle: { color: t.alpha(c, 0.22), borderColor: c, borderWidth: 1.5 },
      emphasis: { itemStyle: { color: t.alpha(c, 0.35), borderColor: c, borderWidth: 2 } },
    },
    {
      type: 'scatter',
      symbolSize: 6,
      data: dots.map(([i, v]) => at(i, v)),
      itemStyle: { color: t.alpha(c, 0.15), borderColor: c, borderWidth: 1 },
    },
    {
      type: 'scatter',
      symbol: 'triangle',
      symbolSize: 9,
      clip: false,
      data: edges.map((e) => edgeMarker(t, e, { at, flat: axes.flat })),
      itemStyle: { color: c },
    },
  ];
}

export function boxOption(t: ChartTheme, input: BoxOptionInput) {
  const axes = boxAxes(t, input);
  const edges = boxOutliers(input.rows, axes.ext).edges.length > 0;
  return {
    ...motion(t, input.rows.length),
    textStyle: { fontFamily: t.font },
    grid: { ...gridBase(edges ? 20 : 8), right: axes.flat && edges ? 28 : 4 },
    xAxis: axes.xAxis,
    yAxis: axes.yAxis,
    tooltip: boxTooltip(t, input, axes.flat),
    series: boxSeries(t, input, axes),
  };
}
