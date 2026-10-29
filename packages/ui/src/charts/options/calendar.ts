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
import { inkOn, type Scene, type SceneFill, type SceneMark, type SceneText } from './scene';
import { dayNumber, dayText, monthText, weekday, weekdayText } from './time';

export interface CalendarDay {
  /** The outlet's business day, `YYYY-MM-DD`. */
  date: string;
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
  from?: string;
  to?: string;
  /** Today's day number in the outlet's timezone (`dayInZone(now, tz)`). */
  today: number;
  /** 1 = weeks start on Monday (India), 0 = Sunday. */
  weekStart: 0 | 1;
  layout: CalendarLayout;
  tone: ChartAccent;
  words: CalendarWords;
  valueLabel: string;
  /** The day to ring (a selected day). */
  selected?: string | null;
}

export const CAL_STEPS = 5;
const GAP = 3;
const MAX_WEEK_CELL = 28;
const MIN_WEEK_CELL = 11;
const MONTH_BAND = 20;
const MIN_MONTH_CELL = 34;
const MAX_MONTH_CELL = 72;

export type DayState = 'future' | 'closed' | 'none' | null;

/** One drawn day, in range order. */
export interface CalendarCell {
  n: number;
  key: string;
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
  /** "2026-02-30": rows not drawn (not a day, outside the range, a bad figure). */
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
  first: number;
  last: number;
  byDay: Map<number, CalendarDay>;
  leftOut: string[];
}

/** The days in range, by day number; bad keys and figures named. */
export function calendarRange(input: Pick<CalendarInput, 'days' | 'from' | 'to'>): Range {
  const byDay = new Map<number, CalendarDay>();
  const leftOut: string[] = [];
  for (const d of input.days) {
    const n = dayNumber(d.date);
    if (n === null) {
      leftOut.push(d.date);
      continue;
    }
    if (d.value !== null && !validFigure(d.value)) leftOut.push(dayText(n));
    byDay.set(n, d);
  }
  const keys = [...byDay.keys()];
  const first = (input.from ? dayNumber(input.from) : null) ?? Math.min(...keys);
  const last = (input.to ? dayNumber(input.to) : null) ?? Math.max(...keys);
  for (const n of keys) if (n < first || n > last) leftOut.push(dayText(n));
  return { first, last, byDay, leftOut };
}

function dayState(input: CalendarInput, n: number, day: CalendarDay | undefined): DayState {
  if (n > input.today) return 'future';
  if (day?.closed) return 'closed';
  if (!day || !validFigure(day.value) || day.value === 0) return 'none';
  return null;
}

function stateFill(state: DayState, value: number, max: number, tone: ChartAccent): SceneFill {
  if (state === 'future') return { kind: 'hatch', tone: 'border' };
  if (state === 'closed') return { kind: 'outline' };
  if (state === 'none' || max <= 0) return { kind: 'muted' };
  const step = Math.max(1, Math.min(CAL_STEPS, Math.ceil((value / max) * CAL_STEPS)));
  return { kind: 'tone', tone, alpha: calAlpha(step) };
}

/** Every drawn day with its state, fill and words. */
export function calendarCells(input: CalendarInput, range: Range) {
  const values = [...range.byDay.entries()]
    .filter(([n, d]) => n >= range.first && n <= range.last && n <= input.today && !d.closed)
    .map(([, d]) => d.value)
    .filter(validFigure);
  const max = Math.max(0, ...values);
  const cells: CalendarCell[] = [];
  for (let n = range.first; n <= range.last && cells.length < 800; n++) {
    const day = range.byDay.get(n) ?? null;
    const state = dayState(input, n, day ?? undefined);
    const text =
      state === 'future'
        ? input.words.future
        : state === 'closed'
          ? input.words.closed
          : day && validFigure(day.value)
            ? day.display
            : input.words.none;
    cells.push({
      n,
      key: day?.date ?? '',
      day,
      state,
      fill: stateFill(state, day?.value ?? 0, max, input.tone),
      text,
    });
  }
  return { cells, max };
}

/** Column (week) of a day, counting from the week holding `first`. */
function weekOf(n: number, first: number, weekStart: number): number {
  const start = first - ((weekday(first) - weekStart + 7) % 7);
  return Math.floor((n - start) / 7);
}

/** Row (0..6) of a day in a week starting on `weekStart`. */
function rowOf(n: number, weekStart: number): number {
  return (weekday(n) - weekStart + 7) % 7;
}

function tipOf(c: CalendarCell, valueLabel: string): { title: string; rows: TooltipRow[] } {
  return {
    title: dayText(c.n),
    rows: [{ label: valueLabel, value: c.text, swatch: 'transparent' }],
  };
}

/** The `weeks` layout: a column per week, a row per weekday. */
function weeksScene(
  input: CalendarInput,
  cells: CalendarCell[],
  width: number,
  tw: (s: string) => number,
) {
  const first = cells[0]?.n ?? 0;
  const lastN = cells[cells.length - 1]?.n ?? first;
  const weeks = weekOf(lastN, first, input.weekStart) + 1;
  const dayNames = Array.from({ length: 7 }, (_, r) => weekdayText((r + input.weekStart) % 7));
  const labelW = Math.max(...dayNames.map(tw)) + 8;
  const side = Math.max(
    MIN_WEEK_CELL,
    Math.min(MAX_WEEK_CELL, Math.floor((width - labelW) / weeks) - GAP),
  );
  const pitch = side + GAP;
  const top = MONTH_BAND;
  const texts: SceneText[] = [];
  // Weekday names: every row, or every other from the first when cells are small.
  const every = side < 14 ? 2 : 1;
  dayNames.forEach((name, r) => {
    if (r % every) return;
    texts.push({
      x: labelW - 8,
      y: top + r * pitch + side / 2,
      text: name,
      ink: 'muted',
      align: 'right',
    });
  });
  // Months over the week holding their first day, pushed right past the one before.
  let room = labelW;
  const spansYears = monthText(first, true).slice(-4) !== monthText(lastN, true).slice(-4);
  for (const c of cells) {
    const d = new Date(c.n * 86_400_000).getUTCDate();
    if (d !== 1 && c !== cells[0]) continue;
    const isJan = new Date(c.n * 86_400_000).getUTCMonth() === 0;
    const text = monthText(c.n, spansYears && (isJan || c === cells[0]));
    const x = Math.max(room, labelW + weekOf(c.n, first, input.weekStart) * pitch);
    texts.push({ x, y: top - 6, text, ink: 'muted', baseline: 'bottom' });
    room = x + tw(text) + 8;
  }
  const marks: SceneMark[] = cells.map((c) => ({
    x: labelW + weekOf(c.n, first, input.weekStart) * pitch,
    y: top + rowOf(c.n, input.weekStart) * pitch,
    w: side,
    h: side,
    radius: 2,
    fill: c.fill,
    id: c.key || String(c.n),
    ring: !!input.selected && c.key === input.selected,
    tip: tipOf(c, input.valueLabel),
  }));
  return {
    width: Math.ceil(Math.max(room, labelW + weeks * pitch)),
    height: top + 7 * pitch,
    marks,
    texts,
    rules: [],
  } satisfies Scene;
}

interface MonthBlock {
  /** Day number of the month's 1st (or the range's first day). */
  start: number;
  cells: CalendarCell[];
}

function monthBlocks(cells: CalendarCell[]): MonthBlock[] {
  const blocks: MonthBlock[] = [];
  for (const c of cells) {
    const d = new Date(c.n * 86_400_000);
    const last = blocks[blocks.length - 1];
    const same =
      last &&
      new Date(last.start * 86_400_000).getUTCMonth() === d.getUTCMonth() &&
      new Date(last.start * 86_400_000).getUTCFullYear() === d.getUTCFullYear();
    if (same) last.cells.push(c);
    else blocks.push({ start: c.n, cells: [c] });
  }
  return blocks;
}

function monthCellTexts(
  c: CalendarCell,
  box: { x: number; y: number; w: number; h: number },
  tw: (s: string) => number,
): SceneText[] {
  const dom = new Date(c.n * 86_400_000).getUTCDate();
  const strong = c.fill.kind === 'tone' ? inkOn(c.fill.alpha) : ('muted' as const);
  const out: SceneText[] = [
    { x: box.x + 4, y: box.y + 3, text: String(dom), ink: strong, baseline: 'top', size: 11 },
  ];
  const figure = c.state === null ? (c.day?.short ?? c.day?.display ?? '') : '';
  if (figure && box.h >= 30 && tw(figure) + 8 <= box.w)
    out.push({
      x: box.x + box.w / 2,
      y: box.y + box.h - 4,
      text: figure,
      ink: strong,
      align: 'center',
      baseline: 'bottom',
      weight: 'bold',
    });
  return out;
}

/** The `month` layout: a wall calendar per month, side by side, wrapping to new lines. */
function monthScene(
  input: CalendarInput,
  cells: CalendarCell[],
  width: number,
  tw: (s: string) => number,
) {
  const blocks = monthBlocks(cells);
  const blockGap = 24;
  const perLine = Math.max(
    1,
    Math.min(
      blocks.length,
      Math.floor((width + blockGap) / (7 * (MIN_MONTH_CELL + GAP) + blockGap)),
    ),
  );
  const cellW = Math.max(
    MIN_MONTH_CELL,
    Math.min(MAX_MONTH_CELL, Math.floor((width - blockGap * (perLine - 1)) / perLine / 7) - GAP),
  );
  const cellH = Math.max(30, Math.round(cellW * 0.72));
  const blockW = 7 * (cellW + GAP);
  const head = MONTH_BAND + 18;
  const blockH = head + 6 * (cellH + GAP);
  const marks: SceneMark[] = [];
  const texts: SceneText[] = [];
  const dayNames = Array.from({ length: 7 }, (_, r) => weekdayText((r + input.weekStart) % 7));
  blocks.forEach((b, i) => {
    const x0 = (i % perLine) * (blockW + blockGap);
    const y0 = Math.floor(i / perLine) * (blockH + 12);
    texts.push({
      x: x0,
      y: y0 + 2,
      text: monthText(b.start, true),
      ink: 'foreground',
      baseline: 'top',
      weight: 'bold',
    });
    dayNames.forEach((name, r) =>
      texts.push({
        x: x0 + r * (cellW + GAP) + cellW / 2,
        y: y0 + head - 4,
        text: name,
        ink: 'muted',
        align: 'center',
        baseline: 'bottom',
        size: 11,
      }),
    );
    const firstOfMonth = b.start - (new Date(b.start * 86_400_000).getUTCDate() - 1);
    const lead = rowOf(firstOfMonth, input.weekStart);
    for (const c of b.cells) {
      const slot = lead + (c.n - firstOfMonth);
      const box = {
        x: x0 + (slot % 7) * (cellW + GAP),
        y: y0 + head + Math.floor(slot / 7) * (cellH + GAP),
        w: cellW,
        h: cellH,
      };
      marks.push({
        ...box,
        fill: c.fill,
        id: c.key || String(c.n),
        ring: !!input.selected && c.key === input.selected,
        tip: tipOf(c, input.valueLabel),
      });
      texts.push(...monthCellTexts(c, box, tw));
    }
  });
  const lines = Math.ceil(blocks.length / perLine);
  return {
    width: Math.ceil(perLine * blockW + (perLine - 1) * blockGap),
    height: lines * blockH + (lines - 1) * 12,
    marks,
    texts,
    rules: [],
  } satisfies Scene;
}

/** The measured calendar for a box `width` px wide. */
export function calendarModel(
  input: CalendarInput,
  width: number,
  tw: (s: string) => number,
): CalendarModel {
  const range = calendarRange(input);
  const ok =
    Number.isFinite(range.first) && Number.isFinite(range.last) && range.last >= range.first;
  const { cells, max } = ok ? calendarCells(input, range) : { cells: [], max: 0 };
  const scene = !cells.length
    ? { width, height: 0, marks: [], texts: [], rules: [] }
    : input.layout === 'month'
      ? monthScene(input, cells, width, tw)
      : weeksScene(input, cells, width, tw);
  const shows = {
    future: cells.some((c) => c.state === 'future'),
    closed: cells.some((c) => c.state === 'closed'),
    none: cells.some((c) => c.state === 'none'),
  };
  return { scene, cells, max, leftOut: range.leftOut, shows };
}
