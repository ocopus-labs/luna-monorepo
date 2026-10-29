/**
 * The `ScatterMatrix` option (VIZ-5): every pair of 3 to 5 measures as its
 * own small scatter (price × margin, price × sell-through, margin ×
 * sell-through …), so a relation between any two shows at a glance. Only
 * the lower triangle is drawn (each pair once, no mirror image). Readable
 * by construction:
 *
 * - each panel's measures are named along the bottom row (x) and the left
 *   column (y), wrapped into the panel, never hidden; the ticks are only
 *   the two ends of each measure, so small panels stay quiet;
 * - dots are coloured by `group` (each in the legend), `highlight` items
 *   in lime on top (named in the legend);
 * - an item missing a figure is drawn in the panels it can be and named in
 *   the note.
 *
 * Pure data (`test/chart-options-time.test.ts`); draws with `scatter`.
 */
import { tooltipHtml, type ChartTheme, type TooltipRow } from '../engine/theme';
import { labelBase, toneFill, type ChartAccent } from '../engine/theme-kit';
import { touchTooltip } from './cartesian';
import { wrapLabel } from './labels';
import type { ParallelAxis, ParallelGroup, ParallelItem } from './parallel';
import { scaleTick, type ValueScale } from './scale';
import { introMotion } from './shared';

export const MAX_MEASURES = 5;
const LEFT = 64;
const BOTTOM = 48;
const GAP = 24;

/** One drawn panel: x measure `j`, y measure `i` (i > j). */
export interface MatrixPanel {
  i: number;
  j: number;
  left: number;
  top: number;
  size: number;
}

/** The lower-triangle panels of `n` measures in a `width` × `height` box. */
export function matrixPanels(n: number, width: number, height: number): MatrixPanel[] {
  const k = Math.max(1, n - 1);
  const size = Math.max(
    40,
    Math.min((width - LEFT - GAP * (k - 1)) / k, (height - BOTTOM - GAP * (k - 1) - 8) / k),
  );
  const panels: MatrixPanel[] = [];
  for (let i = 1; i < n; i++)
    for (let j = 0; j < i; j++)
      panels.push({ i, j, left: LEFT + j * (size + GAP), top: 8 + (i - 1) * (size + GAP), size });
  return panels;
}

/** Items missing a figure on any measure. */
export function matrixMissing(items: readonly ParallelItem[], axes: readonly ParallelAxis[]) {
  return items
    .filter((it) =>
      axes.some((a) => typeof it.values[a.key] !== 'number' || !Number.isFinite(it.values[a.key])),
    )
    .map((it) => it.label);
}

export interface ScatterMatrixInput {
  axes: readonly ParallelAxis[];
  items: readonly ParallelItem[];
  groups: readonly ParallelGroup[];
  highlight: readonly string[];
  tone: ChartAccent;
}

/** A measure's lowest and highest figure, and the axis padded around them. */
function extent(items: readonly ParallelItem[], key: string) {
  const v = items
    .map((i) => i.values[key])
    .filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
  if (!v.length) return { lo: 0, hi: 1, axis: [0, 1] as [number, number] };
  const lo = Math.min(...v);
  const hi = Math.max(...v);
  const pad = (hi - lo || Math.abs(hi) || 1) * 0.08;
  return { lo, hi, axis: [lo - pad, hi + pad] as [number, number] };
}

type Extent = ReturnType<typeof extent>;

/** The end labels lean into their panel (a flipped axis swaps its ends). */
function endAlign(side: 'x' | 'y', flipped: boolean) {
  const [lo, hi] = flipped ? ['end', 'start'] : ['start', 'end'];
  if (side === 'x')
    return {
      alignMinLabel: lo === 'start' ? ('left' as const) : ('right' as const),
      alignMaxLabel: hi === 'end' ? ('right' as const) : ('left' as const),
    };
  return {
    verticalAlignMinLabel: lo === 'start' ? ('bottom' as const) : ('top' as const),
    verticalAlignMaxLabel: hi === 'end' ? ('top' as const) : ('bottom' as const),
  };
}

function axisFor(
  t: ChartTheme,
  a: ParallelAxis,
  ext: Extent,
  o: { show: boolean; name: string; gridIndex: number; side: 'x' | 'y' },
) {
  const tick = a.scale
    ? scaleTick(a.scale as ValueScale)
    : (v: number) => String(Math.round(v * 100) / 100);
  return {
    type: 'value' as const,
    gridIndex: o.gridIndex,
    min: ext.axis[0],
    max: ext.axis[1],
    // Lower is better: flipped, so up and right are better in every panel.
    inverse: !!a.invert,
    axisLine: { show: true, lineStyle: { color: t.alpha(t.border, 0.9) } },
    axisTick: { show: false },
    splitLine: { show: false },
    axisLabel: {
      show: o.show,
      ...labelBase(t),
      fontSize: 11,
      hideOverlap: false,
      showMinLabel: true,
      showMaxLabel: true,
      // Only the lowest and highest figure are worth reading in a small panel,
      // each kept inside its panel so neighbours never touch.
      customValues: ext.hi > ext.lo ? [ext.lo, ext.hi] : [ext.lo],
      ...endAlign(o.side, !!a.invert),
      formatter: tick,
    },
    name: o.show ? o.name : '',
    nameLocation: 'middle' as const,
    nameGap: o.side === 'x' ? 22 : 40,
    nameRotate: o.side === 'y' ? 90 : 0,
    nameTextStyle: { ...labelBase(t), color: t.foreground, lineHeight: 14 },
  };
}

/** Colours by group, lime for highlights (drawn last, on top). */
function dotStyle(t: ChartTheme, input: ScatterMatrixInput) {
  const tone = new Map(input.groups.map((g) => [g.key, g.tone]));
  const hl = new Set(input.highlight);
  const colourOf = (it: ParallelItem) =>
    hl.has(it.id)
      ? t.color(toneFill('primary'))
      : t.color(toneFill(tone.get(it.group ?? '') ?? input.tone));
  const ordered = [...input.items].sort((a, b) => Number(hl.has(a.id)) - Number(hl.has(b.id)));
  return { colourOf, ordered, hl };
}

const figure = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** One item's dot in one panel ("-" when it lacks either figure). */
function dot(it: ParallelItem, keys: { x: string; y: string }) {
  const x = it.values[keys.x];
  const y = it.values[keys.y];
  return figure(x) && figure(y) ? [x, y] : ['-', '-'];
}

/** Every panel's axes: names only on the bottom row (x) and the left column (y). */
function panelAxes(
  t: ChartTheme,
  axes: readonly ParallelAxis[],
  o: { panels: MatrixPanel[]; exts: Extent[] },
) {
  const n = axes.length;
  const name = (a: ParallelAxis, room: number) =>
    wrapLabel(t, { text: a.label, room: Math.max(40, room) }).join('\n');
  const side = (p: MatrixPanel, g: number, which: 'x' | 'y') => {
    const k = which === 'x' ? p.j : p.i;
    const a = axes[k] as ParallelAxis;
    const show = which === 'x' ? p.i === n - 1 : p.j === 0;
    const ext = o.exts[k] ?? extent([], '');
    return axisFor(t, a, ext, { show, name: name(a, p.size), gridIndex: g, side: which });
  };
  return {
    xAxis: o.panels.map((p, g) => side(p, g, 'x')),
    yAxis: o.panels.map((p, g) => side(p, g, 'y')),
  };
}

export function scatterMatrixOption(
  t: ChartTheme,
  input: ScatterMatrixInput,
  size: { width: number; height: number },
) {
  const axes = input.axes.slice(0, MAX_MEASURES);
  const panels = matrixPanels(axes.length, size.width, size.height);
  const exts = axes.map((a) => extent(input.items, a.key));
  const { colourOf, ordered, hl } = dotStyle(t, input);
  const tip = (it: ParallelItem) =>
    tooltipHtml(
      it.label,
      axes.map((a): TooltipRow => ({
        label: a.label,
        value: it.display[a.key] ?? '',
        swatch: colourOf(it),
      })),
    );
  return {
    ...introMotion(t),
    tooltip: {
      ...touchTooltip(t),
      trigger: 'item' as const,
      formatter: (p: { dataIndex?: number }) => {
        const it = ordered[p.dataIndex ?? -1];
        return it ? tip(it) : '';
      },
    },
    grid: panels.map((p) => ({ left: p.left, top: p.top, width: p.size, height: p.size })),
    ...panelAxes(t, axes, { panels, exts }),
    series: panels.map((p, g) => ({
      type: 'scatter',
      xAxisIndex: g,
      yAxisIndex: g,
      symbolSize: (_: unknown, q: { dataIndex: number }) =>
        hl.has(ordered[q.dataIndex]?.id ?? '') ? 9 : 7,
      data: ordered.map((it) => ({
        value: dot(it, { x: axes[p.j]?.key ?? '', y: axes[p.i]?.key ?? '' }),
        itemStyle: {
          color: t.alpha(colourOf(it), hl.has(it.id) ? 1 : 0.7),
          borderColor: t.background,
          borderWidth: 1,
        },
      })),
      emphasis: { scale: 1.4 },
    })),
  };
}
