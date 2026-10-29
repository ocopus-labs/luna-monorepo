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
import {
  clipText,
  inkOn,
  type Px,
  type Scene,
  type SceneFill,
  type SceneMark,
  type SceneText,
  type TextInk,
  type TextWidth,
} from './scene';

/** A figure on the chart's one unit (a share, a count, an amount). */
export type Figure = number;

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
  value: Figure | null;
  /** Preformatted for the tooltip, read-out and table ("62% sold · 31 of 50"). */
  display: string;
  /** Short text inside the cell when it fits ("62%"); default `display`. */
  short?: string;
  /** `out`: sold out (soft red); `off`: not sold in this size (hatched). */
  state?: MatrixState;
}

type MaybeCell = MatrixCell | null | undefined;

/** Words for the states, for the legend, tooltip and table. */
export interface MatrixStateLabels {
  out: string;
  off: string;
  none: string;
}

export interface MatrixScaleOptions {
  /** Low end of the ramp (default 0, or the lowest figure when diverging). */
  min?: Figure;
  /** High end of the ramp (default the highest figure). */
  max?: Figure;
  /** A real midpoint (variance: 0, target: 100 %): the ramp diverges around it. */
  midpoint?: Figure;
}

export interface MatrixInput extends MatrixScaleOptions {
  rows: readonly MatrixAxisItem[];
  columns: readonly MatrixAxisItem[];
  /** `cells[row][column]`; a missing cell has no figure. */
  cells: readonly (readonly MaybeCell[])[];
  tone: ChartAccent;
  states: MatrixStateLabels;
  /** Ring this cell (the variant being looked at). */
  selected?: { row: string; column: string } | null;
}

/** Ramp steps of a sequential scale (and on each side of a diverging one, every other). */
export const STEPS = 6;
/** The smallest cell side, so a tap lands on one cell (WCAG 2.5.8: 24 px). */
export const MIN_CELL: Px = 28;
const MAX_CELL: Px = 120;
const ROW_H: Px = 32;
const ROW_H2: Px = 40;
const GAP: Px = 2;
const LABEL_GAP: Px = 8;
/** Longest rotated column name, px (cut with "…" past it; the full name is in the tooltip). */
export const MAX_ROTATED: Px = 150;
const SIN45 = Math.SQRT1_2;

export type ColumnFit = 'line' | 'wrap' | 'rotate';

export interface MatrixScale {
  min: Figure;
  max: Figure;
  midpoint: Figure | null;
}

/** What a cell is: a figure on the ramp, or one of the states. */
export type CellKind = 'value' | 'out' | 'off' | 'none' | 'invalid';

export interface MatrixModel {
  scene: Scene;
  /** Cells in reading order (row by row), for the read-out. */
  order: { r: number; c: number }[];
  fit: ColumnFit;
  scale: MatrixScale;
  /** "M · Maroon": cells whose figure was not drawn (not finite, or below zero). */
  leftOut: string[];
  /** Which states the grid shows (for the legend). */
  shows: { out: boolean; off: boolean; none: boolean };
}

const nameOf = (a: MatrixAxisItem) => a.longLabel ?? a.label;
const finite = (v: unknown): v is Figure => typeof v === 'number' && Number.isFinite(v);

/** What a cell is (a diverging scale may place figures below zero). */
export function cellKind(cell: MaybeCell, diverging: boolean): CellKind {
  if (cell?.state) return cell.state;
  if (!cell || cell.value === null) return 'none';
  if (!finite(cell.value)) return 'invalid';
  return diverging || cell.value >= 0 ? 'value' : 'invalid';
}

/** The ramp's ends: the caller's, else 0 (or the lowest, diverging) to the highest figure. */
export function matrixScale(
  input: Pick<MatrixInput, 'cells' | keyof MatrixScaleOptions>,
): MatrixScale {
  const mid = finite(input.midpoint) ? input.midpoint : null;
  const values = input.cells.flatMap((row) =>
    row.flatMap((c) => (cellKind(c, mid !== null) === 'value' ? [c?.value as Figure] : [])),
  );
  const lo = Math.min(0, ...values);
  const hi = Math.max(0, ...values);
  if (mid === null) return { min: input.min ?? 0, max: input.max ?? hi, midpoint: null };
  // A diverging ramp is symmetric, so equal distances read as equal.
  const reach = Math.max((input.max ?? hi) - mid, mid - (input.min ?? lo), 0);
  return { min: mid - reach, max: mid + reach, midpoint: mid };
}

/** Alpha of ramp step 1..STEPS: faint to full. */
export function stepAlpha(step: number): number {
  return +(0.18 + ((1 - 0.18) * (Math.max(1, step) - 1)) / (STEPS - 1)).toFixed(3);
}

/** The step (1..steps) of a share of the way along a ramp. */
function stepOf(share: number, steps: number): number {
  return Math.max(1, Math.min(steps, Math.ceil(share * steps)));
}

/** The fill of a figure on a sequential ramp. */
function sequentialFill(v: Figure, scale: MatrixScale, tone: ChartAccent): SceneFill {
  const span = scale.max - scale.min;
  if (span > 0 && v <= scale.min) return { kind: 'muted' };
  const share = span > 0 ? (v - scale.min) / span : 1;
  return { kind: 'tone', tone, alpha: stepAlpha(stepOf(share, STEPS)) };
}

/** Either side of the midpoint, half the steps (every other alpha, so the poles stay apart). */
function divergingFill(v: Figure, scale: MatrixScale, tone: ChartAccent): SceneFill {
  const mid = scale.midpoint ?? 0;
  if (v === mid) return { kind: 'muted' };
  const reach = scale.max - mid || 1;
  const k = stepOf(Math.abs(v - mid) / reach, STEPS / 2);
  return { kind: 'tone', tone: v < mid ? 'destructive' : tone, alpha: stepAlpha(k * 2) };
}

/** The fill of a figure on the scale (sequential, or either side of the midpoint). */
export function rampFill(v: Figure, scale: MatrixScale, tone: ChartAccent): SceneFill {
  return scale.midpoint === null ? sequentialFill(v, scale, tone) : divergingFill(v, scale, tone);
}

const toneStep = (tone: ChartAccent, step: number): SceneFill => ({
  kind: 'tone',
  tone,
  alpha: stepAlpha(step),
});

/** The ramp's steps as legend swatches, low to high. */
export function rampSteps(scale: MatrixScale, tone: ChartAccent): SceneFill[] {
  if (scale.midpoint === null)
    return Array.from({ length: STEPS }, (_, i) => toneStep(tone, i + 1));
  const side = (t: ChartAccent) =>
    Array.from({ length: STEPS / 2 }, (_, i) => toneStep(t, i * 2 + 2));
  return [...side('destructive').reverse(), { kind: 'muted' }, ...side(tone)];
}

/** Every label wraps onto two lines without cutting a word. */
function wrapsWhole(tw: TextWidth, labels: readonly string[], room: Px): boolean {
  const t = { textWidth: tw } as Parameters<typeof wrapLabel>[0];
  return labels.every((l) => wrapLabel(t, { text: l, room, lines: 2 }).join(' ') === l.trim());
}

/** How the column names fit their slot: one line, two wrapped lines, or rotated. */
export function columnFit(tw: TextWidth, labels: readonly string[], slot: Px): ColumnFit {
  const room = slot - 6;
  if (labels.every((l) => tw(l) <= room)) return 'line';
  return wrapsWhole(tw, labels, room) ? 'wrap' : 'rotate';
}

interface Geometry {
  rowW: Px;
  cellW: Px;
  rowH: Px;
  band: Px;
  fit: ColumnFit;
  width: Px;
  rowLines: string[][];
}

const fitCell = (room: Px, slots: number): Px =>
  Math.min(MAX_CELL, Math.max(MIN_CELL, room / slots));

/** The row names' column and their lines. */
function rowColumn(input: MatrixInput, width: Px, tw: TextWidth) {
  const names = input.rows.map((r) => r.label);
  const rowW = Math.min(
    Math.max(32, ...names.map(tw)) + LABEL_GAP,
    Math.max(48, Math.round(width * 0.28)),
    180,
  );
  const t = { textWidth: tw } as Parameters<typeof wrapLabel>[0];
  const rowLines = names.map((l) => wrapLabel(t, { text: l, room: rowW - LABEL_GAP }));
  return { rowW, rowLines, rowH: rowLines.some((l) => l.length > 1) ? ROW_H2 : ROW_H };
}

const BAND: Record<Exclude<ColumnFit, 'rotate'>, Px> = { line: 22, wrap: 36 };

function geometry(input: MatrixInput, width: Px, tw: TextWidth): Geometry {
  const rows = rowColumn(input, width, tw);
  const n = Math.max(1, input.columns.length);
  const labels = input.columns.map((c) => c.label);
  const widest = Math.min(MAX_ROTATED, Math.max(0, ...labels.map(tw)));
  const first = fitCell(width - rows.rowW, n);
  const fit = columnFit(tw, labels, first);
  if (fit !== 'rotate')
    return { ...rows, cellW: first, band: BAND[fit], fit, width: Math.ceil(rows.rowW + first * n) };
  // A rotated last name leans past the grid's right edge: the cells give it room.
  const cellW = fitCell(width - rows.rowW - widest * SIN45, n - 0.5);
  const lean = Math.max(0, widest * SIN45 - cellW / 2);
  return {
    ...rows,
    cellW,
    band: Math.ceil((widest + 12) * SIN45) + 10,
    fit,
    width: Math.ceil(rows.rowW + cellW * n + lean),
  };
}

/** A column's name: rotated 45° reading up to the right, or one or two centred lines. */
function columnText(col: MatrixAxisItem, cx: Px, g: Geometry, tw: TextWidth): SceneText[] {
  if (g.fit === 'rotate')
    return [
      {
        x: cx - 2,
        y: g.band - 6,
        text: clipText(tw, col.label, MAX_ROTATED),
        ink: 'muted',
        rotate: Math.PI / 4,
        align: 'left',
      },
    ];
  const t = { textWidth: tw } as Parameters<typeof wrapLabel>[0];
  const lines =
    g.fit === 'wrap' ? wrapLabel(t, { text: col.label, room: g.cellW - 6 }) : [col.label];
  return lines.map((text, i) => ({
    x: cx,
    y: g.band - 6 - (lines.length - 1 - i) * 14,
    text,
    ink: 'muted',
    align: 'center',
    baseline: 'bottom',
  }));
}

function rowTexts(g: Geometry): SceneText[] {
  return g.rowLines.flatMap((lines, r) => {
    const mid = g.band + g.rowH * r + g.rowH / 2;
    return lines.map((text, i): SceneText => ({
      x: g.rowW - LABEL_GAP,
      y: mid + (i - (lines.length - 1) / 2) * 14,
      text,
      ink: 'muted',
      align: 'right',
    }));
  });
}

/** The fill of each state. */
const STATE_FILL: Record<Exclude<CellKind, 'value'>, SceneFill> = {
  out: { kind: 'soft', status: 'destructive' },
  off: { kind: 'hatch', tone: 'border' },
  none: { kind: 'muted' },
  invalid: { kind: 'muted' },
};

/** The ink of a state's word inside its cell. */
const STATE_INK: Record<'out' | 'off', TextInk> = { out: 'softInk', off: 'muted' };

interface Box {
  x: Px;
  y: Px;
  w: Px;
  h: Px;
}

interface CellCtx {
  input: MatrixInput;
  scale: MatrixScale;
  tw: TextWidth;
  valueLabel: string;
}

function cellFill(kind: CellKind, cell: MaybeCell, ctx: CellCtx): SceneFill {
  return kind === 'value'
    ? rampFill(cell?.value as Figure, ctx.scale, ctx.input.tone)
    : STATE_FILL[kind];
}

/** What a cell may say inside it: its short figure, a state word, or nothing. */
function cellWord(kind: CellKind, cell: MaybeCell, states: MatrixStateLabels): string {
  if (kind === 'value') return cell?.short ?? cell?.display ?? '';
  return kind === 'out' || kind === 'off' ? states[kind] : '';
}

/** The ink of a cell's word: the page colour on a strong fill, a state's own ink. */
function cellInk(kind: CellKind, fill: SceneFill): TextInk {
  if (kind === 'out' || kind === 'off') return STATE_INK[kind];
  return inkOn(fill.kind === 'tone' ? fill.alpha : 0);
}

/** The text inside a cell: its short figure (or state word) when it fits, else nothing. */
function cellText(kind: CellKind, cell: MaybeCell, box: Box, ctx: CellCtx): SceneText | null {
  const text = cellWord(kind, cell, ctx.input.states);
  const fits = text !== '' && box.h >= 16 && ctx.tw(text) + 6 <= box.w;
  if (!fits) return null;
  const isValue = kind === 'value';
  const ink = cellInk(kind, cellFill(kind, cell, ctx));
  return {
    x: box.x + box.w / 2,
    y: box.y + box.h / 2,
    text,
    ink,
    align: 'center',
    status: 'destructive',
    weight: isValue ? 'bold' : 'normal',
  };
}

/** The read-out, table and tooltip word of one cell: its figure, or its state. */
export function matrixCellText(cell: MaybeCell, states: MatrixStateLabels): string {
  const kind = cellKind(cell, true);
  if (kind === 'value') return cell?.display ?? '';
  if (kind === 'out') return cell?.display ? `${states.out} · ${cell.display}` : states.out;
  return kind === 'off' ? states.off : states.none;
}

function cellTip(kind: CellKind, cell: MaybeCell, ctx: CellCtx): TooltipRow[] {
  const word = kind === 'invalid' ? ctx.input.states.none : matrixCellText(cell, ctx.input.states);
  return [{ label: ctx.valueLabel, value: word, swatch: 'transparent' }];
}

/** One cell: its mark, its text (when it fits) and its kind. */
function cellParts(at: { r: number; c: number }, g: Geometry, ctx: CellCtx) {
  const row = ctx.input.rows[at.r] as MatrixAxisItem;
  const col = ctx.input.columns[at.c] as MatrixAxisItem;
  const cell = ctx.input.cells[at.r]?.[at.c];
  const kind = cellKind(cell, ctx.scale.midpoint !== null);
  const box: Box = {
    x: g.rowW + g.cellW * at.c + GAP / 2,
    y: g.band + g.rowH * at.r + GAP / 2,
    w: g.cellW - GAP,
    h: g.rowH - GAP,
  };
  const sel = ctx.input.selected;
  const mark: SceneMark = {
    ...box,
    fill: cellFill(kind, cell, ctx),
    id: `${row.id}|${col.id}`,
    ring: sel?.row === row.id && sel?.column === col.id,
    tip: { title: `${nameOf(row)} · ${nameOf(col)}`, rows: cellTip(kind, cell, ctx) },
  };
  return { mark, text: cellText(kind, cell, box, ctx), kind, name: mark.tip.title };
}

/** The measured grid for a box `width` px wide (it may come out wider: then it scrolls). */
export function matrixModel(
  input: MatrixInput,
  width: Px,
  tw: TextWidth,
  valueLabel: string,
): MatrixModel {
  const ctx: CellCtx = { input, scale: matrixScale(input), tw, valueLabel };
  const g = geometry(input, width, tw);
  const order = input.rows.flatMap((_, r) => input.columns.map((__, c) => ({ r, c })));
  const cells = order.map((at) => cellParts(at, g, ctx));
  const kinds = new Set(cells.map((x) => x.kind));
  const columns = input.columns.flatMap((col, c) =>
    columnText(col, g.rowW + g.cellW * c + g.cellW / 2, g, tw),
  );
  return {
    scene: {
      width: g.width,
      height: g.band + g.rowH * input.rows.length,
      marks: cells.map((x) => x.mark),
      texts: [...columns, ...rowTexts(g), ...cells.flatMap((x) => (x.text ? [x.text] : []))],
      rules: [],
    },
    order,
    fit: g.fit,
    scale: ctx.scale,
    leftOut: cells.filter((x) => x.kind === 'invalid').map((x) => x.name),
    shows: {
      out: kinds.has('out'),
      off: kinds.has('off'),
      none: kinds.has('none') || kinds.has('invalid'),
    },
  };
}
