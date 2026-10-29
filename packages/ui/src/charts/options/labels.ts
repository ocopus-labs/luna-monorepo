/**
 * Category labels that never vanish at random (VIZ-2 review). ECharts'
 * default `hideOverlap` drops alternate labels when they collide, so a
 * waterfall loses half its step names. Instead, from the measured label
 * widths and the room per category:
 *
 * - **every label fits**: all shown on one line (`interval: 0`);
 * - **named categories** (steps, stations, dishes): all shown, wrapped by
 *   words onto two lines in the slot, and cut with "…" only past that (the
 *   full name is in the tooltip and the table); when even two lines can't fit
 *   (`slot < MIN_SLOT`) the chart should go horizontal (`namedFits`);
 * - **ordered categories** (days, hours, weeks): a regular stride (every
 *   2nd, 3rd …) from the first, so the reader can still count along the
 *   axis. Nothing is hidden by collision.
 *
 * Pure data; widths come from `ChartTheme.textWidth`.
 */
import { categoryAxis, type ChartTheme } from '../engine/theme';

export type CategoryKind = 'named' | 'ordered';

/** Below this many px per category a named label can't be read: go horizontal. */
export const MIN_SLOT = 44;
/** Room the value axis labels take on the left, roughly (the grid contains them). */
const VALUE_AXIS = 56;
const GAP = 8;

/** A category axis's room: the chart box width and how many categories share it. */
export interface AxisRoom {
  width: number;
  count: number;
}

/** How to fit labels: the box width and what the categories are. */
export interface LabelFit {
  width: number;
  kind: CategoryKind;
}

/** A label to wrap into `lines` lines (default 2) of `room` px. */
export interface WrapRequest {
  text: string;
  room: number;
  lines?: number;
}

/** Px per category, or Infinity when the size isn't known yet (server, first frame). */
export function slotWidth(room: AxisRoom): number {
  if (room.width <= 0 || room.count <= 0) return Infinity;
  return Math.max(0, room.width - VALUE_AXIS) / room.count;
}

/** Whether named labels can be read vertically (else draw the chart horizontally). */
export function namedFits(room: AxisRoom): boolean {
  return slotWidth(room) >= MIN_SLOT;
}

/**
 * A label wrapped by words into at most `lines` lines of `room` px; what
 * doesn't fit ends in "…" (the full name is in the tooltip and the table).
 */
export function wrapLabel(t: ChartTheme, req: WrapRequest): string[] {
  const { room, lines = 2 } = req;
  const words = req.text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let i = 0;
  // Fill each line but the last with as many words as fit; the last takes the rest.
  while (i < words.length && out.length < lines - 1) {
    let line = words[i++] ?? '';
    while (i < words.length && t.textWidth(`${line} ${words[i]}`) <= room) line += ` ${words[i++]}`;
    out.push(line);
  }
  if (i < words.length) out.push(words.slice(i).join(' '));
  return out.map((text) => clip(t, { text, room }));
}

/** Cuts a line to `room` px with "…" (a single over-long word too). */
function clip(t: ChartTheme, req: WrapRequest): string {
  if (t.textWidth(req.text) <= req.room) return req.text;
  let cut = req.text;
  while (cut.length > 1 && t.textWidth(`${cut}…`) > req.room) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

/** The longest label's width at the axis font. */
function widest(t: ChartTheme, labels: readonly string[]): number {
  return Math.max(0, ...labels.map((l) => t.textWidth(l)));
}

/**
 * `axisLabel` settings for a horizontal category axis of `labels` in a box
 * `fit.width` px wide. Spread over `categoryAxis(…).axisLabel`.
 */
export function categoryLabels(t: ChartTheme, labels: readonly string[], fit: LabelFit) {
  const slot = slotWidth({ width: fit.width, count: labels.length });
  const need = widest(t, labels) + GAP;
  if (need <= slot) return { interval: 0, hideOverlap: false };
  if (fit.kind === 'named') {
    const room = Math.max(24, Math.floor(slot - GAP));
    return {
      interval: 0,
      hideOverlap: false,
      lineHeight: 14,
      formatter: (text: string) => wrapLabel(t, { text, room }).join('\n'),
    };
  }
  const stride = Math.max(1, Math.ceil(need / slot));
  return { interval: stride - 1, hideOverlap: false };
}

/** `axisLabel` for the vertical category axis of a horizontal chart: every row named. */
export function rowLabels() {
  return { interval: 0, hideOverlap: false };
}

/** A category axis (from `categoryAxis`) with its labels fitted to the box. */
export function fitCategoryAxis<A extends { data: string[]; axisLabel: object }>(
  t: ChartTheme,
  axis: A,
  fit: LabelFit,
): A {
  return { ...axis, axisLabel: { ...axis.axisLabel, ...categoryLabels(t, axis.data, fit) } };
}

/**
 * The vertical axis of a horizontal ranking (VIZ-5 timeline, pictorial
 * rows): every name on the left, top to bottom, wrapped by words into
 * `room` px (never hidden), with no pointer.
 */
export function rowNameAxis(t: ChartTheme, labels: readonly string[], room: number) {
  const cat = categoryAxis(t, labels);
  return {
    ...cat,
    inverse: true,
    axisLabel: {
      ...cat.axisLabel,
      ...rowLabels(),
      width: room - 12,
      overflow: 'break',
      lineHeight: 14,
    },
    axisPointer: { type: 'none' },
  };
}
