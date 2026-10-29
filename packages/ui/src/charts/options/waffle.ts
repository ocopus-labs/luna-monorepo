/**
 * The `WaffleChart` option (VIZ-3): a 10 × 10 grid, each square 1 % of the
 * total, filled part by part in reading order (biggest first, "Other"
 * last). Shares people can count ("38 of 100 bills were UPI"), friendlier
 * than a pie for one or two parts that matter. Every part gets at least one
 * square, so a part the legend names is always on the grid. A pending part
 * is hatched. Drawn with the `custom` series (no axes): one rounded square
 * per cell, 2 px apart. Pure data (`test/chart-options-parts.test.ts`).
 */
import type { ChartTheme } from '../engine/theme';
import { sliceFill, sliceTooltip } from './pie';
import type { PartSlice } from './parts';

export const WAFFLE_SIDE = 10;
const CELLS = WAFFLE_SIDE * WAFFLE_SIDE;
const GAP = 2;

/**
 * Squares per part, adding up to 100: largest remainder, then every part
 * with a share gets at least one (taken from the biggest).
 */
export function waffleCounts(slices: readonly Pick<PartSlice, 'share'>[]): number[] {
  const raw = slices.map((s) => s.share * CELLS);
  const counts = raw.map(Math.floor);
  let left = CELLS - counts.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, rest: r - Math.floor(r) }))
    .sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    counts[i] = (counts[i] ?? 0) + 1;
    left -= 1;
  }
  for (let i = 0; i < counts.length; i++) {
    if ((counts[i] ?? 0) > 0 || (slices[i]?.share ?? 0) <= 0) continue;
    const big = counts.indexOf(Math.max(...counts));
    counts[big] = (counts[big] ?? 0) - 1;
    counts[i] = 1;
  }
  return counts;
}

/** The part index of each of the 100 cells, in reading order. */
export function waffleCells(counts: readonly number[]): number[] {
  return counts.flatMap((n, part) => Array.from({ length: n }, () => part));
}

/** Where cell `i` sits in a `w × h` box: a square grid centred horizontally. */
export function cellRect(i: number, w: number, h: number) {
  const side = Math.max(0, Math.min(w, h));
  const cell = (side - GAP * (WAFFLE_SIDE - 1)) / WAFFLE_SIDE;
  const x0 = (w - side) / 2;
  const col = i % WAFFLE_SIDE;
  const row = Math.floor(i / WAFFLE_SIDE);
  return { x: x0 + col * (cell + GAP), y: row * (cell + GAP), width: cell, height: cell };
}

interface RenderApi {
  getWidth(): number;
  getHeight(): number;
}

export interface WaffleOptionInput {
  slices: readonly PartSlice[];
  valueLabel?: string;
}

export function waffleOption(t: ChartTheme, input: WaffleOptionInput) {
  const cells = waffleCells(waffleCounts(input.slices));
  const fills = input.slices.map((s) => sliceFill(t, s));
  return {
    ...(t.motion
      ? { animationDuration: 400, animationEasing: 'cubicOut' as const }
      : { animation: false }),
    textStyle: { fontFamily: t.font },
    tooltip: sliceTooltip(t, input.slices, input.valueLabel),
    series: [
      {
        type: 'custom',
        coordinateSystem: 'none',
        data: cells.map((part, i) => ({ id: input.slices[part]?.id ?? '', value: [i, part] })),
        renderItem: (params: { dataIndex: number }, api: RenderApi) => {
          const part = cells[params.dataIndex] ?? 0;
          return {
            type: 'rect',
            shape: { ...cellRect(params.dataIndex, api.getWidth(), api.getHeight()), r: 2 },
            style: { fill: fills[part] },
            emphasis: { style: { stroke: t.foreground, lineWidth: 1 } },
          };
        },
      },
    ],
  };
}
