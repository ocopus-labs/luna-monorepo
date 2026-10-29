/**
 * The `CalendarHeatmap` model (VIZ-5): a figure per business day, laid out
 * as a calendar and measured before drawing.
 *
 * - **Days are the outlet's** (`currency-and-time`): the caller passes day
 *   keys (`YYYY-MM-DD`, from the server's `dateOnlyKeyInTz`), and "today"
 *   is today in the outlet's `timeZone`, never the browser's. All calendar
 *   arithmetic is on day numbers (UTC), so a browser in another zone, or a
 *   DST change there, draws the same calendar.
 * - Two layouts: `weeks` (a column per week, a row per weekday, months named
 *   over their first week: the year at a glance) and `month` (a wall
 *   calendar per month, each day numbered, its figure written in when it
 *   fits).
 * - Colour is one tone at stepped alpha against the highest day. Days after
 *   today are **hatched** ("not yet", archetypes §0.3); a day the outlet was
 *   closed is a dashed outline; a day without a figure (or a zero) is the
 *   quiet grey. Each is named in the scale. A figure that isn't finite or is
 *   below zero is drawn grey and named in the note.
 * - Every weekday row is named (thinned to every other one, from Monday,
 *   when cells are under 14 px: ordered categories may stride, GUIDE.md);
 *   every month is named, pushed right rather than hidden when the first
 *   one is a sliver.
 *
 * Pure data: `test/chart-options-time.test.ts`.
 */
import type { TooltipRow } from '../engine/theme';
import type { ChartAccent } from '../engine/theme-kit';
import {
  inkOn,
  type Px,
  type Scene,
  type SceneFill,
  type SceneMark,
  type SceneText,
  type TextWidth,
} from './scene';
import {
  dayNumber,
  dayText,
  monthDay,
  monthOf,
  monthText,
  weekday,
  weekdayText,
  type DayKey,
  type DayNum,
} from './time';

export interface CalendarDay {
  /** The outlet's business day, `YYYY-MM-DD`. */
  date: DayKey;
  /** The day's figure (one unit per chart). `null` = no figure. */
  value: number | null;
  /** Preformatted ("₹42,300", "118 covers"). */
  display: string;
  /** Short text for a `month` cell when it fits ("₹42K"); default `display`. */
  short?: string;
  /** The outlet was closed (a holiday, a weekly off). */
  closed?: boolean;
}

export type CalendarLayout = 'weeks' | 'month';

export interface CalendarWords {
  future: string;
  closed: string;
  none: string;
}

export interface CalendarInput {
  days: readonly CalendarDay[];
  /** First and last day drawn (default: the first and last day given). */
  from?: DayKey;
  to?: DayKey;
  /** Today's day number in the outlet's timezone (`dayInZone(now, tz)`). */
  today: DayNum;
  /** 1 = weeks start on Monday (India), 0 = Sunday. */
  weekStart: 0 | 1;
  layout: CalendarLayout;
  tone: ChartAccent;
  words: CalendarWords;
  valueLabel: string;
  /** The day to ring (a selected day). */
  selected?: DayKey | null;
}

export const CAL_STEPS = 5;
const GAP: Px = 3;
const MAX_WEEK_CELL: Px = 28;
const MIN_WEEK_CELL: Px = 11;
const MONTH_BAND: Px = 20;
const MIN_MONTH_CELL: Px = 34;
const MAX_MONTH_CELL: Px = 72;
const BLOCK_GAP: Px = 24;

export type DayState = 'future' | 'closed' | 'none' | null;

/** One drawn day, in range order. */
export interface CalendarCell {
  n: DayNum;
  key: DayKey;
  day: CalendarDay | null;
  state: DayState;
  fill: SceneFill;
  /** The read-out and table text ("₹42,300", "Not yet"). */
  text: string;
}

export interface CalendarModel {
  scene: Scene;
  cells: CalendarCell[];
  max: number;
  /** "2026-02-30", "Sun, 4 Oct": rows not drawn (not a day, outside the range, a bad figure). */
  leftOut: string[];
  shows: { future: boolean; closed: boolean; none: boolean };
}

const validFigure = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** Alpha of step 1..CAL_STEPS. */
export function calAlpha(step: number): number {
  return +(0.22 + ((1 - 0.22) * (Math.max(1, step) - 1)) / (CAL_STEPS - 1)).toFixed(3);
}

/** The steps of the ramp (for the scale legend). */
export function calendarSteps(tone: ChartAccent): SceneFill[] {
  return Array.from({ length: CAL_STEPS }, (_, i) => ({
    kind: 'tone',
    tone,
    alpha: calAlpha(i + 1),
  }));
}

interface Range {
  first: DayNum;
  last: DayNum;
  byDay: Map<DayNum, CalendarDay>;
  leftOut: string[];
}

/** A day row's problem, if any: not a day, or a figure that can't be drawn. */
function badRow(d: CalendarDay, n: DayNum | null): string | null {
  if (n === null) return d.date;
  return d.value === null || validFigure(d.value) ? null : dayText(n);
}

/** The days in range, by day number; bad keys and figures named. */
export function calendarRange(input: Pick<CalendarInput, 'days' | 'from' | 'to'>): Range {
  const byDay = new Map<DayNum, CalendarDay>();
  const leftOut: string[] = [];
  for (const d of input.days) {
    const n = dayNumber(d.date);
    const bad = badRow(d, n);
    if (bad) leftOut.push(bad);
    if (n !== null) byDay.set(n, d);
  }
  const keys = [...byDay.keys()];
  const first = dayNumber(input.from ?? '') ?? Math.min(...keys);
  const last = dayNumber(input.to ?? '') ?? Math.max(...keys);
  leftOut.push(...keys.filter((n) => n < first || n > last).map(dayText));
  return { first, last, byDay, leftOut };
}

function dayState(today: DayNum, n: DayNum, day: CalendarDay | null): DayState {
  if (n > today) return 'future';
  if (day?.closed) return 'closed';
  const figure = day?.value;
  return validFigure(figure) && figure > 0 ? null : 'none';
}

const STATE_FILL: Record<Exclude<DayState, null>, SceneFill> = {
  future: { kind: 'hatch', tone: 'border' },
  closed: { kind: 'outline' },
  none: { kind: 'muted' },
};

function dayFill(c: Pick<CalendarCell, 'state' | 'day'>, max: number, tone: ChartAccent) {
  if (c.state || max <= 0) return STATE_FILL[c.state ?? 'none'];
  const share = (c.day?.value ?? 0) / max;
  const step = Math.max(1, Math.min(CAL_STEPS, Math.ceil(share * CAL_STEPS)));
  return { kind: 'tone', tone, alpha: calAlpha(step) } satisfies SceneFill;
}

/** The highest drawable figure of a day up to today in range (the top of the ramp). */
function rangeMax(range: Range, today: DayNum): number {
  let max = 0;
  for (const [n, d] of range.byDay) {
    const counted = n >= range.first && n <= Math.min(range.last, today) && !d.closed;
    if (counted && validFigure(d.value)) max = Math.max(max, d.value);
  }
  return max;
}

/** Every drawn day with its state, fill and words. */
export function calendarCells(input: CalendarInput, range: Range) {
  const max = rangeMax(range, input.today);
  const count = Math.max(0, Math.min(800, range.last - range.first + 1));
  const cells = Array.from({ length: count }, (_, i): CalendarCell => {
    const n = range.first + i;
    const day = range.byDay.get(n) ?? null;
    const state = dayState(input.today, n, day);
    const text = state ? input.words[state] : (day?.display ?? input.words.none);
    const fill = dayFill({ state, day }, max, input.tone);
    return { n, key: day?.date ?? '', day, state, fill, text };
  });
  return { cells, max };
}

/** Row (0..6) of a day in a week starting on `weekStart`. */
function rowOf(n: DayNum, weekStart: number): number {
  return (weekday(n) - weekStart + 7) % 7;
}

/** Column (week) of a day, counting from the week holding `first`. */
function weekOf(n: DayNum, first: DayNum, weekStart: number): number {
  return Math.floor((n - (first - rowOf(first, weekStart))) / 7);
}

function tipOf(c: CalendarCell, valueLabel: string): { title: string; rows: TooltipRow[] } {
  return {
    title: dayText(c.n),
    rows: [{ label: valueLabel, value: c.text, swatch: 'transparent' }],
  };
}

/** A day's mark at a box. */
function dayMark(c: CalendarCell, box: Omit<SceneMark, 'fill' | 'tip'>, input: CalendarInput) {
  const ring = !!input.selected && c.key === input.selected;
  return {
    ...box,
    fill: c.fill,
    id: c.key || String(c.n),
    ring,
    tip: tipOf(c, input.valueLabel),
  } satisfies SceneMark;
}

const dayNames = (weekStart: number) =>
  Array.from({ length: 7 }, (_, r) => weekdayText((r + weekStart) % 7));

/** The weekday names down the left: every row, or every other one under 14 px cells. */
function weekdayTexts(input: CalendarInput, g: { labelW: Px; pitch: Px; side: Px }) {
  const every = g.side < 14 ? 2 : 1;
  return dayNames(input.weekStart).flatMap((text, r): SceneText[] =>
    r % every
      ? []
      : [
          {
            x: g.labelW - 8,
            y: MONTH_BAND + r * g.pitch + g.side / 2,
            text,
            ink: 'muted',
            align: 'right',
          },
        ],
  );
}

/** Months over the week holding their first day, pushed right past the one before. */
function monthTexts(cells: readonly CalendarCell[], g: WeekGrid, tw: TextWidth) {
  const first = cells[0]?.n ?? 0;
  const last = cells[cells.length - 1]?.n ?? first;
  const spansYears = monthOf(first).slice(0, 4) !== monthOf(last).slice(0, 4);
  const starts = cells.filter((c, i) => i === 0 || monthDay(c.n) === 1);
  let room = g.labelW;
  const texts = starts.map((c, i): SceneText => {
    const january = monthOf(c.n).endsWith('-01');
    const text = monthText(c.n, spansYears && (january || i === 0));
    const x = Math.max(room, g.x(c.n));
    room = x + tw(text) + 8;
    return { x, y: MONTH_BAND - 6, text, ink: 'muted', baseline: 'bottom' };
  });
  return { texts, right: room };
}

interface WeekGrid {
  labelW: Px;
  side: Px;
  pitch: Px;
  weeks: number;
  x: (n: DayNum) => Px;
  y: (n: DayNum) => Px;
}

function weekGrid(input: CalendarInput, cells: readonly CalendarCell[], width: Px, tw: TextWidth) {
  const first = cells[0]?.n ?? 0;
  const weeks = weekOf(cells[cells.length - 1]?.n ?? first, first, input.weekStart) + 1;
  const labelW = Math.max(...dayNames(input.weekStart).map(tw)) + 8;
  const fit = Math.floor((width - labelW) / weeks) - GAP;
  const side = Math.max(MIN_WEEK_CELL, Math.min(MAX_WEEK_CELL, fit));
  const pitch = side + GAP;
  return {
    labelW,
    side,
    pitch,
    weeks,
    x: (n: DayNum) => labelW + weekOf(n, first, input.weekStart) * pitch,
    y: (n: DayNum) => MONTH_BAND + rowOf(n, input.weekStart) * pitch,
  } satisfies WeekGrid;
}

/** The `weeks` layout: a column per week, a row per weekday. */
function weeksScene(input: CalendarInput, cells: CalendarCell[], width: Px, tw: TextWidth): Scene {
  const g = weekGrid(input, cells, width, tw);
  const months = monthTexts(cells, g, tw);
  const marks = cells.map((c) =>
    dayMark(c, { x: g.x(c.n), y: g.y(c.n), w: g.side, h: g.side, radius: 2 }, input),
  );
  return {
    width: Math.ceil(Math.max(months.right, g.labelW + g.weeks * g.pitch)),
    height: MONTH_BAND + 7 * g.pitch,
    marks,
    texts: [...weekdayTexts(input, g), ...months.texts],
    rules: [],
  };
}

interface MonthBlock {
  /** Day number of the block's first drawn day. */
  start: DayNum;
  cells: CalendarCell[];
}

function monthBlocks(cells: readonly CalendarCell[]): MonthBlock[] {
  const blocks = new Map<string, MonthBlock>();
  for (const c of cells) {
    const key = monthOf(c.n);
    const block = blocks.get(key) ?? { start: c.n, cells: [] };
    block.cells.push(c);
    blocks.set(key, block);
  }
  return [...blocks.values()];
}

interface Box {
  x: Px;
  y: Px;
  w: Px;
  h: Px;
}

/** A month cell's day number (top left) and its figure (bottom) when it fits. */
function monthCellTexts(c: CalendarCell, box: Box, tw: TextWidth): SceneText[] {
  const ink = c.fill.kind === 'tone' ? inkOn(c.fill.alpha) : 'muted';
  const dom: SceneText = {
    x: box.x + 4,
    y: box.y + 3,
    text: String(monthDay(c.n)),
    ink,
    baseline: 'top',
    size: 11,
  };
  const figure = c.state ? '' : (c.day?.short ?? c.day?.display ?? '');
  const fits = figure !== '' && box.h >= 30 && tw(figure) + 8 <= box.w;
  if (!fits) return [dom];
  return [
    dom,
    {
      x: box.x + box.w / 2,
      y: box.y + box.h - 4,
      text: figure,
      ink,
      align: 'center',
      baseline: 'bottom',
      weight: 'bold',
    },
  ];
}

interface MonthGrid {
  perLine: number;
  cellW: Px;
  cellH: Px;
  blockW: Px;
  blockH: Px;
  head: Px;
}

function monthGrid(blocks: number, width: Px): MonthGrid {
  const fitting = Math.floor((width + BLOCK_GAP) / (7 * (MIN_MONTH_CELL + GAP) + BLOCK_GAP));
  const perLine = Math.max(1, Math.min(blocks, fitting));
  const room = Math.floor((width - BLOCK_GAP * (perLine - 1)) / perLine / 7) - GAP;
  const cellW = Math.max(MIN_MONTH_CELL, Math.min(MAX_MONTH_CELL, room));
  const cellH = Math.max(30, Math.round(cellW * 0.72));
  const head = MONTH_BAND + 18;
  return {
    perLine,
    cellW,
    cellH,
    blockW: 7 * (cellW + GAP),
    blockH: head + 6 * (cellH + GAP),
    head,
  };
}

/** One month: its name, the weekday header, and every day in its week slot. */
function monthBlock(
  b: MonthBlock,
  i: number,
  g: MonthGrid,
  ctx: { input: CalendarInput; tw: TextWidth },
) {
  const x0 = (i % g.perLine) * (g.blockW + BLOCK_GAP);
  const y0 = Math.floor(i / g.perLine) * (g.blockH + 12);
  const lead = rowOf(b.start - (monthDay(b.start) - 1), ctx.input.weekStart);
  const header: SceneText[] = [
    {
      x: x0,
      y: y0 + 2,
      text: monthText(b.start, true),
      ink: 'foreground',
      baseline: 'top',
      weight: 'bold',
    },
    ...dayNames(ctx.input.weekStart).map((text, r): SceneText => ({
      x: x0 + r * (g.cellW + GAP) + g.cellW / 2,
      y: y0 + g.head - 4,
      text,
      ink: 'muted',
      align: 'center',
      baseline: 'bottom',
      size: 11,
    })),
  ];
  const days = b.cells.map((c) => {
    const slot = lead + monthDay(c.n) - 1;
    const box = {
      x: x0 + (slot % 7) * (g.cellW + GAP),
      y: y0 + g.head + Math.floor(slot / 7) * (g.cellH + GAP),
      w: g.cellW,
      h: g.cellH,
    };
    return { mark: dayMark(c, box, ctx.input), texts: monthCellTexts(c, box, ctx.tw) };
  });
  return { marks: days.map((d) => d.mark), texts: [...header, ...days.flatMap((d) => d.texts)] };
}

/** The `month` layout: a wall calendar per month, side by side, wrapping to new lines. */
function monthScene(input: CalendarInput, cells: CalendarCell[], width: Px, tw: TextWidth): Scene {
  const blocks = monthBlocks(cells);
  const g = monthGrid(blocks.length, width);
  const drawn = blocks.map((b, i) => monthBlock(b, i, g, { input, tw }));
  const lines = Math.ceil(blocks.length / g.perLine);
  return {
    width: Math.ceil(g.perLine * g.blockW + (g.perLine - 1) * BLOCK_GAP),
    height: lines * g.blockH + (lines - 1) * 12,
    marks: drawn.flatMap((d) => d.marks),
    texts: drawn.flatMap((d) => d.texts),
    rules: [],
  };
}

const LAYOUTS: Record<CalendarLayout, typeof weeksScene> = { weeks: weeksScene, month: monthScene };

/** The measured calendar for a box `width` px wide. */
export function calendarModel(input: CalendarInput, width: Px, tw: TextWidth): CalendarModel {
  const range = calendarRange(input);
  const { cells, max } = calendarCells(input, range);
  const scene = cells.length
    ? LAYOUTS[input.layout](input, cells, width, tw)
    : { width, height: 0, marks: [], texts: [], rules: [] };
  const states = new Set(cells.map((c) => c.state));
  return {
    scene,
    cells,
    max,
    leftOut: range.leftOut,
    shows: { future: states.has('future'), closed: states.has('closed'), none: states.has('none') },
  };
}
