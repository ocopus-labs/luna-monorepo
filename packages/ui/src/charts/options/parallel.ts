/**
 * The `ParallelChart` option (VIZ-5): many items across 3 to 7 measures at
 * once (outlets by sales, average bill, covers, food cost and rating;
 * styles by price, margin, sell-through and returns), one line per item
 * crossing an axis per measure. Readable by construction:
 *
 * - every axis is named over its top, wrapped by words into its slot (never
 *   hidden), and runs from its own low to high figure (measures are not one
 *   unit); a lower-is-better measure is flipped (`invert`) so up is always
 *   better, said in its name;
 * - lines are coloured by their `group` (each in the legend) at half
 *   strength, so crossings stay readable; `highlight` items are drawn in
 *   lime on top and named in the legend (lime marks only what matters);
 * - an item missing a figure is left out and named in the note; past
 *   `MAX_LINES` lines the chart says so: rank them (`BarChart`) instead.
 *
 * Pure data (`test/chart-options-time.test.ts`); draws with `multi`.
 */
import { tooltipHtml, type ChartTheme, type TooltipRow } from '../engine/theme';
import { labelBase, toneFill, type ChartAccent } from '../engine/theme-kit';
import { touchTooltip } from './cartesian';
import { wrapLabel } from './labels';
import { scaleTick, type ValueScale } from './scale';
import { introMotion } from './shared';

export interface ParallelAxis {
  key: string;
  label: string;
  scale?: ValueScale;
  /** Lower is better (food cost, returns): the axis is flipped so up is better. */
  invert?: boolean;
}

export interface ParallelItem {
  id: string;
  label: string;
  values: Record<string, number | null>;
  /** Preformatted per axis key. */
  display: Record<string, string>;
  /** The `groups` key that colours it. */
  group?: string;
}

export interface ParallelGroup {
  key: string;
  label: string;
  tone: ChartAccent;
}

export const MAX_LINES = 60;
const TOP = 44;

/** Items with a figure on every axis, and the names of those without. */
export function parallelRows(items: readonly ParallelItem[], axes: readonly ParallelAxis[]) {
  const ok = (i: ParallelItem) =>
    axes.every((a) => typeof i.values[a.key] === 'number' && Number.isFinite(i.values[a.key]));
  return { rows: items.filter(ok), leftOut: items.filter((i) => !ok(i)).map((i) => i.label) };
}

export interface ParallelOptionInput {
  axes: readonly ParallelAxis[];
  rows: readonly ParallelItem[];
  groups: readonly ParallelGroup[];
  highlight: readonly string[];
  tone: ChartAccent;
  width: number;
}

function axisNames(t: ChartTheme, axes: readonly ParallelAxis[], width: number) {
  const slot = axes.length > 1 ? (width - 80) / (axes.length - 1) : width;
  const room = Math.max(48, Math.min(160, slot - 12));
  return axes.map((a) => wrapLabel(t, { text: a.label, room }).join('\n'));
}

/** One axis per measure: named over its top end (also when flipped), its own figures. */
function parallelAxis(t: ChartTheme, a: ParallelAxis, o: { dim: number; name: string }) {
  const tick = a.scale ? scaleTick(a.scale) : undefined;
  return {
    dim: o.dim,
    name: o.name,
    // The name sits over the top end, also on a flipped axis (where the top is its start).
    nameLocation: a.invert ? ('start' as const) : ('end' as const),
    nameGap: 12,
    nameTextStyle: { ...labelBase(t), color: t.foreground, lineHeight: 14 },
    inverse: !!a.invert,
    scale: true,
    axisLine: { lineStyle: { color: t.alpha(t.border, 0.9) } },
    axisTick: { show: false },
    splitLine: { show: false },
    axisLabel: { ...labelBase(t), hideOverlap: false, ...(tick ? { formatter: tick } : {}) },
    areaSelectStyle: { width: 16, color: t.alpha(t.muted, 0.15), borderColor: t.muted, opacity: 1 },
  };
}

/** Lines in their group's tone at half strength; highlights in lime, drawn last. */
function lineStyle(t: ChartTheme, input: ParallelOptionInput) {
  const tone = new Map(input.groups.map((g) => [g.key, g.tone]));
  const hl = new Set(input.highlight);
  const colourOf = (i: ParallelItem) =>
    hl.has(i.id)
      ? t.color(toneFill('primary'))
      : t.alpha(t.color(toneFill(tone.get(i.group ?? '') ?? input.tone)), 0.55);
  const ordered = [...input.rows].sort((a, b) => Number(hl.has(a.id)) - Number(hl.has(b.id)));
  return { colourOf, ordered, hl };
}

export function parallelOption(t: ChartTheme, input: ParallelOptionInput) {
  const names = axisNames(t, input.axes, input.width);
  const { colourOf, ordered, hl } = lineStyle(t, input);
  const tip = (i: ParallelItem) =>
    tooltipHtml(
      i.label,
      input.axes.map((a): TooltipRow => ({
        label: a.label,
        value: i.display[a.key] ?? '',
        swatch: colourOf(i),
      })),
    );
  return {
    ...introMotion(t),
    tooltip: {
      ...touchTooltip(t),
      trigger: 'item' as const,
      formatter: (p: { dataIndex?: number }) => {
        const i = ordered[p.dataIndex ?? -1];
        return i ? tip(i) : '';
      },
    },
    parallel: {
      left: 40,
      right: 40,
      top: TOP,
      bottom: 16,
      parallelAxisDefault: { realtime: true },
    },
    parallelAxis: input.axes.map((a, dim) => parallelAxis(t, a, { dim, name: names[dim] ?? '' })),
    series: [
      {
        type: 'parallel',
        smooth: false,
        inactiveOpacity: 0.08,
        activeOpacity: 1,
        emphasis: { lineStyle: { width: 3, opacity: 1 } },
        data: ordered.map((i) => ({
          name: i.label,
          value: input.axes.map((a) => i.values[a.key] as number),
          lineStyle: { color: colourOf(i), width: hl.has(i.id) ? 2.5 : 1.5, opacity: 1 },
        })),
      },
    ],
  };
}
