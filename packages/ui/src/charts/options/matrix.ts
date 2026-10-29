/**
 * The `MatrixHeatmap` model (VIZ-5): a figure per row × column (size ×
 * colour sell-through, outlet × weekday, category × month), laid out in
 * CSS px before drawing so it is readable by construction:
 *
 * - **every row and column is named**: row names on the left (wrapped onto
 *   two lines, cut with "…" only past that); column names on top, on one
 *   line when they fit, wrapped by words onto two lines when every word
 *   fits, else **rotated 45°** with the box grown to hold them. Never hidden
 *   on collision; the full name is in the tooltip and the table;
 * - cells keep at least `MIN_CELL` px (a 20 × 30 grid scrolls sideways
 *   inside its own box rather than shrinking past a tap target);
 * - a cell's figure is written in it only when it fits; the exact figure is
 *   always in the tooltip, the read-out and the table;
 * - colour is a **sequential single-hue ramp** (one tone at stepped alpha),
 *   or **diverging** around a real `midpoint` (variance): `destructive`
 *   below, the tone above, a faint grey at the midpoint;
 * - states the caller names override the ramp, each with its legend entry:
 *   `out` (sold out) soft red, `off` (not sold in this size) hatched, and a
 *   cell without a figure the quiet "no data" grey;
 * - a figure that isn't finite (or is below zero on a sequential scale) is
 *   drawn as "no data" and named in the note under the chart.
 *
 * Pure data: `test/chart-options-time.test.ts`.
 */
import type { TooltipRow } from '../engine/theme';
import type { ChartAccent } from '../engine/theme-kit';
import { wrapLabel } from './labels';
import { inkOn, type Scene, type SceneFill, type SceneMark, type SceneText } from './scene';

export interface MatrixAxisItem {
  id: string;
  /** Axis label ("M", "Maroon"). */
  label: string;
  /** For the tooltip, read-out and table ("Medium", "Maroon (Banarasi)"). */
  longLabel?: string;
}

/** A cell's state, when it isn't a figure on the ramp. */
export type MatrixState = 'out' | 'off';

export interface MatrixCell {
  /** The server figure (one unit per chart). `null` = no figure for this cell. */
  value: number | null;
  /** Preformatted for the tooltip, read-out and table ("62% sold · 31 of 50"). */
  display: string;
  /** Short text inside the cell when it fits ("62%"); default `display`. */
  short?: string;
  /** `out`: sold out (soft red); `off`: not sold in this size (hatched). */
  state?: MatrixState;
}

/** Words for the states, for the legend, tooltip and table. */
export interface MatrixStateLabels {
  out: string;
  off: string;
  none: string;
}

export interface MatrixScaleOptions {
  /** Low end of the ramp (default 0, or the lowest figure when it is below 0 and diverging). */
  min?: number;
  /** High end of the ramp (default the highest figure). */
  max?: number;
  /** A real midpoint (variance: 0, target: 100 %): the ramp diverges around it. */
  midpoint?: number;
}

export interface MatrixInput extends MatrixScaleOptions {
  rows: readonly MatrixAxisItem[];
  columns: readonly MatrixAxisItem[];
  /** `cells[row][column]`; a missing cell has no figure. */
  cells: readonly (readonly (MatrixCell | null | undefined)[])[];
  tone: ChartAccent;
  states: MatrixStateLabels;
  /** Ring this cell (the variant being looked at). */
  selected?: { row: string; column: string } | null;
}

/** Ramp steps of a sequential scale (and on each side of a diverging one). */
export const STEPS = 6;
/** The smallest cell side, so a tap lands on one cell (WCAG 2.5.8: 24 px). */
export const MIN_CELL = 28;
const MAX_CELL = 120;
const ROW_H = 32;
const ROW_H2 = 40;
const GAP = 2;
const LABEL_GAP = 8;
/** Longest rotated column name, px (cut with "…" past it; the full name is in the tooltip). */
export const MAX_ROTATED = 150;
const SIN45 = Math.SQRT1_2;

export type ColumnFit = 'line' | 'wrap' | 'rotate';

export interface MatrixScale {
  min: number;
  max: number;
  midpoint: number | null;
}

export interface MatrixModel {
  scene: Scene;
  /** Cells in reading order (row by row), for the read-out. */
  order: { r: number; c: number }[];
  fit: ColumnFit;
  scale: MatrixScale;
  /** "Maroon, M": cells whose figure was not drawn (not finite, or below zero). */
  leftOut: string[];
  /** Which states the grid shows (for the legend). */
  shows: { out: boolean; off: boolean; none: boolean };
}

const nameOf = (a: MatrixAxisItem) => a.longLabel ?? a.label;

/** A figure the ramp can place. */
function placeable(v: unknown, diverging: boolean): v is number {
  return typeof v === 'number' && Number.isFinite(v) && (diverging || v >= 0);
}

/** The ramp's ends: the caller's, else 0 (or the lowest, diverging) to the highest figure. */
export function matrixScale(input: Pick<MatrixInput, 'cells' | keyof MatrixScaleOptions>) {
  const diverging = typeof input.midpoint === 'number' && Number.isFinite(input.midpoint);
  const values = input.cells.flatMap((row) =>
    row.flatMap((c) => (c && !c.state && placeable(c.value, diverging) ? [c.value] : [])),
  );
  const lo = Math.min(0, ...values);
  const hi = Math.max(0, ...values);
  const scale: MatrixScale = {
    min: input.min ?? (diverging ? lo : 0),
    max: input.max ?? hi,
    midpoint: diverging ? (input.midpoint as number) : null,
  };
  if (scale.midpoint !== null) {
    // A diverging ramp is symmetric, so equal distances read as equal.
    const reach = Math.max(scale.max - scale.midpoint, scale.midpoint - scale.min, 0);
    scale.min = scale.midpoint - reach;
    scale.max = scale.midpoint + reach;
  }
  return scale;
}

/** Alpha of ramp step 1..STEPS: faint to full. */
export function stepAlpha(step: number): number {
  return +(0.18 + ((1 - 0.18) * (Math.max(1, step) - 1)) / (STEPS - 1)).toFixed(3);
}

/** The ramp step (1..STEPS) of a figure between `from` and `to`. */
function stepOf(v: number, from: number, to: number): number {
  const span = to - from;
  if (span <= 0) return STEPS;
  return Math.max(1, Math.min(STEPS, Math.ceil(((v - from) / span) * STEPS)));
}

/** The fill of a figure on the scale (sequential, or either side of the midpoint). */
export function rampFill(v: number, scale: MatrixScale, tone: ChartAccent): SceneFill {
  const { midpoint: mid } = scale;
  if (mid === null) {
    if (v <= scale.min && scale.max > scale.min) return { kind: 'muted' };
    return { kind: 'tone', tone, alpha: stepAlpha(stepOf(v, scale.min, scale.max)) };
  }
  if (v === mid) return { kind: 'muted' };
  const below = v < mid;
  // Each side has half the steps (every other alpha, so the poles stay apart).
  const side = STEPS / 2;
  const reach = below ? mid - scale.min : scale.max - mid;
  const k = Math.max(1, Math.min(side, Math.ceil((Math.abs(v - mid) / (reach || 1)) * side)));
  return { kind: 'tone', tone: below ? 'destructive' : tone, alpha: stepAlpha(k * 2) };
}

/** The ramp's steps as legend swatches, low to high, with the figure each starts at. */
export function rampSteps(scale: MatrixScale, tone: ChartAccent) {
  if (scale.midpoint === null) {
    const span = scale.max - scale.min;
    return Array.from({ length: STEPS }, (_, i) => ({
      fill: { kind: 'tone', tone, alpha: stepAlpha(i + 1) } as SceneFill,
      from: scale.min + (span * i) / STEPS,
    }));
  }
  const mid = scale.midpoint;
  const reach = scale.max - mid;
  const half = STEPS / 2;
  const side = (t: ChartAccent, sign: number) =>
    Array.from({ length: half }, (_, i) => ({
      fill: { kind: 'tone', tone: t, alpha: stepAlpha(i * 2 + 2) } as SceneFill,
      from: mid + (sign * reach * i) / half,
    }));
  return [
    ...side('destructive', -1).reverse(),
    { fill: { kind: 'muted' } as SceneFill, from: mid },
    ...side(tone, 1),
  ];
}

/** How the column names fit their slot: one line, two wrapped lines, or rotated. */
export function columnFit(
  tw: (s: string) => number,
  labels: readonly string[],
  slot: number,
): ColumnFit {
  const room = slot - 6;
  if (labels.every((l) => tw(l) <= room)) return 'line';
  const t = { textWidth: tw } as Parameters<typeof wrapLabel>[0];
  const wraps = labels.every((l) => {
    const lines = wrapLabel(t, { text: l, room, lines: 2 });
    return !lines.some((x) => x.endsWith('…')) && lines.join(' ') === l.trim();
  });
  return wraps ? 'wrap' : 'rotate';
}

/** Cut a single line to `room` px with "…". */
function clipTo(tw: (s: string) => number, text: string, room: number): string {
  if (tw(text) <= room) return text;
  let cut = text;
  while (cut.length > 1 && tw(`${cut}…`) > room) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

interface Geometry {
  rowW: number;
  cellW: number;
  rowH: number;
  band: number;
  fit: ColumnFit;
  width: number;
  rowLines: string[][];
}

function geometry(input: MatrixInput, width: number, tw: (s: string) => number): Geometry {
  const rowNames = input.rows.map((r) => r.label);
  const rowW = Math.min(
    Math.max(32, ...rowNames.map(tw)) + LABEL_GAP,
    Math.max(48, Math.round(width * 0.28)),
    180,
  );
  const t = { textWidth: tw } as Parameters<typeof wrapLabel>[0];
  const rowLines = rowNames.map((l) => wrapLabel(t, { text: l, room: rowW - LABEL_GAP }));
  const rowH = rowLines.some((l) => l.length > 1) ? ROW_H2 : ROW_H;
  const n = Math.max(1, input.columns.length);
  const fitCell = (room: number, slots: number) =>
    Math.min(MAX_CELL, Math.max(MIN_CELL, room / slots));
  const labels = input.columns.map((c) => c.label);
  const widest = Math.min(MAX_ROTATED, Math.max(0, ...labels.map(tw)));
  let cellW = fitCell(width - rowW, n);
  const fit = columnFit(tw, labels, cellW);
  // A rotated last name leans past the grid's right edge: the cells give it room.
  if (fit === 'rotate') cellW = fitCell(width - rowW - widest * SIN45, n - 0.5);
  const band = fit === 'line' ? 22 : fit === 'wrap' ? 36 : Math.ceil((widest + 12) * SIN45) + 10;
  const lean = fit === 'rotate' ? Math.max(0, widest * SIN45 - cellW / 2) : 0;
  return {
    rowW,
    cellW,
    rowH,
    band,
    fit,
    width: Math.ceil(rowW + cellW * n + lean),
    rowLines,
  };
}

function columnTexts(input: MatrixInput, g: Geometry, tw: (s: string) => number): SceneText[] {
  const t = { textWidth: tw } as Parameters<typeof wrapLabel>[0];
  return input.columns.flatMap((col, c): SceneText[] => {
    const cx = g.rowW + g.cellW * c + g.cellW / 2;
    if (g.fit === 'rotate') {
      // Reads up to the right from the foot of the band, over its column.
      return [
        {
          x: cx - 2,
          y: g.band - 6,
          text: clipTo(tw, col.label, MAX_ROTATED),
          ink: 'muted' as const,
          rotate: Math.PI / 4,
          align: 'left' as const,
          baseline: 'middle' as const,
        },
      ];
    }
    const lines =
      g.fit === 'wrap' ? wrapLabel(t, { text: col.label, room: g.cellW - 6 }) : [col.label];
    return lines.map((text, i) => ({
      x: cx,
      y: g.band - 6 - (lines.length - 1 - i) * 14,
      text,
      ink: 'muted' as const,
      align: 'center' as const,
      baseline: 'bottom' as const,
    }));
  });
}

function rowTexts(g: Geometry): SceneText[] {
  return g.rowLines.flatMap((lines, r) => {
    const mid = g.band + g.rowH * r + g.rowH / 2;
    return lines.map((text, i) => ({
      x: g.rowW - LABEL_GAP,
      y: mid + (i - (lines.length - 1) / 2) * 14,
      text,
      ink: 'muted' as const,
      align: 'right' as const,
    }));
  });
}

interface CellLook {
  fill: SceneFill;
  word: string | null;
  invalid: boolean;
  state: 'out' | 'off' | 'none' | null;
}

function cellLook(input: MatrixInput, scale: MatrixScale, cell: MatrixCell | null | undefined) {
  const diverging = scale.midpoint !== null;
  if (cell?.state === 'out')
    return {
      fill: { kind: 'soft', status: 'destructive' },
      word: input.states.out,
      invalid: false,
      state: 'out',
    } satisfies CellLook;
  if (cell?.state === 'off')
    return {
      fill: { kind: 'hatch', tone: 'border' },
      word: input.states.off,
      invalid: false,
      state: 'off',
    } satisfies CellLook;
  if (!cell || cell.value === null)
    return {
      fill: { kind: 'muted' },
      word: input.states.none,
      invalid: false,
      state: 'none',
    } satisfies CellLook;
  if (!placeable(cell.value, diverging))
    return {
      fill: { kind: 'muted' },
      word: input.states.none,
      invalid: true,
      state: 'none',
    } satisfies CellLook;
  return {
    fill: rampFill(cell.value, scale, input.tone),
    word: null,
    invalid: false,
    state: null,
  } satisfies CellLook;
}

/** The text inside a cell: its short figure (or state word) when it fits, else nothing. */
function cellText(
  tw: (s: string) => number,
  box: { x: number; y: number; w: number; h: number },
  look: CellLook,
  cell: MatrixCell | null | undefined,
): SceneText | null {
  const text = look.state === 'none' ? null : (look.word ?? cell?.short ?? cell?.display ?? null);
  if (!text || box.h < 16 || tw(text) + 6 > box.w) return null;
  const ink =
    look.state === 'out'
      ? ('softInk' as const)
      : look.state === 'off'
        ? ('muted' as const)
        : look.fill.kind === 'tone'
          ? inkOn(look.fill.alpha)
          : ('foreground' as const);
  return {
    x: box.x + box.w / 2,
    y: box.y + box.h / 2,
    text,
    ink,
    align: 'center',
    status: 'destructive',
    weight: look.state === null ? 'bold' : 'normal',
  };
}

/** The tooltip rows of a cell: its figure (or state) in the caller's words. */
function cellTip(look: CellLook, cell: MatrixCell | null | undefined, valueLabel: string) {
  const rows: TooltipRow[] = [
    { label: valueLabel, value: look.word ?? cell?.display ?? '', swatch: 'transparent' },
  ];
  if (look.state && cell?.display && look.word !== cell.display)
    rows.push({ label: '', value: cell.display, swatch: 'transparent' });
  return rows;
}

/** The measured grid for a box `width` px wide (it may come out wider: then it scrolls). */
export function matrixModel(
  input: MatrixInput,
  width: number,
  tw: (s: string) => number,
  valueLabel: string,
): MatrixModel {
  const scale = matrixScale(input);
  const g = geometry(input, width, tw);
  const marks: SceneMark[] = [];
  const texts: SceneText[] = [...columnTexts(input, g, tw), ...rowTexts(g)];
  const order: { r: number; c: number }[] = [];
  const leftOut: string[] = [];
  const shows = { out: false, off: false, none: false };
  input.rows.forEach((row, r) => {
    input.columns.forEach((col, c) => {
      const cell = input.cells[r]?.[c];
      const look = cellLook(input, scale, cell);
      if (look.state) shows[look.state] = true;
      if (look.invalid) leftOut.push(`${nameOf(row)} · ${nameOf(col)}`);
      const box = {
        x: g.rowW + g.cellW * c + GAP / 2,
        y: g.band + g.rowH * r + GAP / 2,
        w: g.cellW - GAP,
        h: g.rowH - GAP,
      };
      const sel = input.selected?.row === row.id && input.selected?.column === col.id;
      marks.push({
        ...box,
        fill: look.fill,
        id: `${row.id}|${col.id}`,
        ring: sel,
        tip: { title: `${nameOf(row)} · ${nameOf(col)}`, rows: cellTip(look, cell, valueLabel) },
      });
      const text = cellText(tw, box, look, cell);
      if (text) texts.push(text);
      order.push({ r, c });
    });
  });
  return {
    scene: { width: g.width, height: g.band + g.rowH * input.rows.length, marks, texts, rules: [] },
    order,
    fit: g.fit,
    scale,
    leftOut,
    shows,
  };
}

/** The read-out and table word of one cell: its figure, or its state. */
export function matrixCellText(
  cell: MatrixCell | null | undefined,
  states: MatrixStateLabels,
): string {
  if (cell?.state === 'out') return cell.display ? `${states.out} · ${cell.display}` : states.out;
  if (cell?.state === 'off') return states.off;
  if (!cell || cell.value === null || !Number.isFinite(cell.value)) return states.none;
  return cell.display;
}
