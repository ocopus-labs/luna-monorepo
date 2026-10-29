/**
 * The `PictorialBar` option (VIZ-5): small counts people read as things,
 * one symbol per unit (a person per staff member on the floor, a plate per
 * ten covers), against a target drawn as **hatched** symbols ("not yet":
 * the staff still needed, archetypes §0.3). Readable by construction:
 *
 * - a row per category, every row named on the left (never hidden) with
 *   its figure after the symbols ("6 of 8");
 * - one symbol is exactly `unit` (said under the chart), each symbol slot is
 *   measured from the box so the symbols are counted, not estimated; a part
 *   of a unit is a clipped symbol;
 * - past `MAX_SYMBOLS` units a row can't be counted any more: use a
 *   `BarChart`; the caller's `unit` should keep rows under it.
 *
 * Pure data (`test/chart-options-time.test.ts`); draws with `stats`
 * (pictorialBar).
 */
import { gridBase, motion, tooltipHtml, type ChartTheme } from '../engine/theme';
import { labelBase, toneFill, type ChartAccent } from '../engine/theme-kit';
import { touchTooltip } from './cartesian';
import { rowNameAxis } from './labels';
import { axisIndex } from './shared';

export interface PictorialDatum {
  id: string;
  label: string;
  longLabel?: string;
  /** The figure (staff on shift, covers). */
  value: number;
  /** The figure it should reach (staff needed): the gap is hatched. */
  target?: number;
  /** Preformatted ("6 of 8 on the floor"). */
  display: string;
}

export type PictorialSymbol = 'person' | 'plate' | 'square' | 'bag';

/** Symbols as SVG paths on a 24 × 24 box (filled shapes, no stroke). */
export const SYMBOLS: Record<PictorialSymbol, string> = {
  person: 'path://M12 2a4.5 4.5 0 1 1 0 9a4.5 4.5 0 0 1 0-9zM3 22c0-5 4-8.5 9-8.5s9 3.5 9 8.5z',
  plate: 'path://M12 2a10 10 0 1 1 0 20a10 10 0 0 1 0-20zm0 4a6 6 0 1 0 0 12a6 6 0 0 0 0-12z',
  square: 'path://M5 2h14a3 3 0 0 1 3 3v14a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3V5a3 3 0 0 1 3-3z',
  bag: 'path://M8 7V6a4 4 0 0 1 8 0v1h3.5l1 15h-17l1-15zM10 7h4V6a2 2 0 0 0-4 0z',
};

/** Most symbols a row may hold and still be counted. */
export const MAX_SYMBOLS = 40;
const VALUE_ROOM = 96;
const LABEL_ROOM = 140;

const units = (v: number | undefined, unit: number) =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v / unit : 0;

/** Rows that can be drawn, and the names of those that can't (no figure, below zero). */
export function pictorialRows(data: readonly PictorialDatum[]) {
  const ok = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  return {
    rows: data.filter((d) => ok(d.value) && (d.target === undefined || ok(d.target))),
    leftOut: data.filter((d) => !ok(d.value) || (d.target !== undefined && !ok(d.target))),
  };
}

/** The slot of one unit, px: the plot shared by the fullest row. */
export function symbolSlot(width: number, maxUnits: number, labelW: number): number {
  const plot = Math.max(40, width - labelW - VALUE_ROOM);
  return Math.max(6, Math.min(28, plot / Math.max(1, Math.ceil(maxUnits))));
}

export interface PictorialOptionInput {
  rows: readonly PictorialDatum[];
  unit: number;
  symbol: PictorialSymbol;
  tone: ChartAccent;
  valueLabel: string;
  targetLabel: string;
  width: number;
  rowHeight: number;
}

/** How the symbols sit: the names' room, a unit's slot, the symbol size and the axis top. */
function symbolLayout(t: ChartTheme, input: PictorialOptionInput) {
  const counts = input.rows.map((d) =>
    Math.max(units(d.value, input.unit), units(d.target, input.unit)),
  );
  const maxUnits = Math.max(1, ...counts);
  const widest = Math.max(24, ...input.rows.map((d) => t.textWidth(d.label)));
  const labelW = Math.min(LABEL_ROOM, widest + 20);
  const slot = symbolSlot(input.width, maxUnits, labelW);
  const axisMax = Math.ceil(maxUnits);
  return { labelW, slot, size: Math.min(slot - 2, input.rowHeight - 10), axisMax };
}

type SymbolLayout = ReturnType<typeof symbolLayout>;

/** The hatched target symbols (with the figure after them) and the solid figure on top. */
function symbolSeries(t: ChartTheme, input: PictorialOptionInput, l: SymbolLayout) {
  const { rows, unit } = input;
  const c = t.color(toneFill(input.tone));
  const common = {
    type: 'pictorialBar',
    symbol: SYMBOLS[input.symbol],
    symbolSize: [l.size, l.size],
    symbolMargin: l.slot - l.size,
    symbolRepeat: true,
    symbolClip: true,
    symbolPosition: 'start',
    symbolOffset: [(l.slot - l.size) / 2, 0],
    barCategoryGap: '20%',
  };
  return [
    {
      ...common,
      name: input.targetLabel,
      z: 1,
      silent: true,
      data: rows.map((d) => units(Math.max(d.target ?? 0, d.value), unit)),
      itemStyle: { color: t.hatch(c, { base: 0.08, stripe: 0.55 }) },
      // The figure goes after the longer of the two, so it never sits on a symbol.
      label: {
        show: true,
        position: 'right',
        distance: 8,
        formatter: (p: { dataIndex: number }) => rows[p.dataIndex]?.display ?? '',
        ...labelBase(t),
        color: t.foreground,
      },
    },
    {
      ...common,
      name: input.valueLabel,
      z: 2,
      barGap: '-100%',
      data: rows.map((d) => units(d.value, unit)),
      itemStyle: { color: c },
    },
  ];
}

export function pictorialOption(t: ChartTheme, input: PictorialOptionInput) {
  const { rows } = input;
  const l = symbolLayout(t, input);
  const c = t.color(toneFill(input.tone));
  return {
    ...motion(t, rows.length),
    textStyle: { fontFamily: t.font },
    grid: {
      ...gridBase(),
      left: l.labelW,
      right: input.width - l.labelW - l.slot * l.axisMax,
      outerBoundsMode: 'none',
    },
    xAxis: { type: 'value', show: false, min: 0, max: l.axisMax },
    yAxis: rowNameAxis(
      t,
      rows.map((d) => d.label),
      l.labelW,
    ),
    tooltip: {
      ...touchTooltip(t),
      trigger: 'axis' as const,
      axisPointer: { type: 'none' },
      formatter: (items: unknown) => {
        const d = rows[axisIndex(items)];
        if (!d) return '';
        const row = { label: input.valueLabel, value: d.display, swatch: c };
        return tooltipHtml(d.longLabel ?? d.label, [row]);
      },
    },
    series: symbolSeries(t, input, l),
  };
}
