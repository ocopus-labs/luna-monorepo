/**
 * The `GanttChart` model (VIZ-5): who or what is busy when, a lane per
 * person, chair, table or tailor, a bar per shift, booking or job. Laid out
 * in CSS px before drawing, so it is readable by construction:
 *
 * - **time is the outlet's** (`currency-and-time`): ticks fall on the
 *   outlet's whole hours (IST's half-hour offset included) or midnights,
 *   and every time is written in its `timeZone`, never the browser's;
 * - **every bar is named**: inside it when the name fits, else just after
 *   it (or before it at the right edge); a bar whose name would touch the
 *   next one moves to a new row in its lane, so **the lane grows** and two
 *   names never collide. Overlapping bookings (a double-booked chair) stack
 *   the same way, so an overlap is plain to see;
 * - colour follows the bar's `kind` (shift, booking, break), each named in
 *   the legend; `pending` bars (tentative, not confirmed yet) are hatched;
 *   the "now" line is drawn in the page's ink with its time;
 * - a bar without a valid start and end, or in a lane that isn't listed, is
 *   left out and named in the note; a bar running past the range is cut at
 *   the edge (its tooltip and the table keep its real times).
 *
 * Pure data: `test/chart-options-time.test.ts`.
 */
import type { TooltipRow } from '../engine/theme';
import type { ChartAccent } from '../engine/theme-kit';
import { wrapLabel } from './labels';
import type { Scene, SceneMark, SceneRule, SceneText } from './scene';
import { clockText, DAY_MS, dateText, tickText, timeStep, timeTicks } from './time';

export interface GanttLane {
  id: string;
  label: string;
  longLabel?: string;
}

export interface GanttTask {
  id: string;
  /** The lane's id. */
  lane: string;
  /** Its name on the bar ("Haircut, Priya", "Lunch shift"). */
  label: string;
  /** Instants (ms since the epoch, UTC). */
  start: number;
  end: number;
  /** The `kinds` key that colours it. */
  kind?: string;
  /** Not confirmed yet (tentative booking, unpublished shift): hatched. */
  pending?: boolean;
  /** Extra preformatted detail for the tooltip and table ("₹1,200 · Advance paid"). */
  detail?: string;
}

export interface GanttKind {
  key: string;
  label: string;
  tone: ChartAccent;
}

export interface GanttInput {
  lanes: readonly GanttLane[];
  tasks: readonly GanttTask[];
  kinds: readonly GanttKind[];
  /** The outlet's IANA timezone. */
  timeZone: string;
  /** The window drawn (default: the tasks' first start to last end, on whole ticks). */
  range?: { start: number; end: number };
  /** Draw the "now" line here when it falls in the window. */
  now?: number;
  nowLabel: string;
  /** Tone of a bar without a kind. */
  tone: ChartAccent;
}

const AXIS = 26;
const SUB_ROW = 28;
const BAR = 22;
const LANE_PAD = 6;
const LABEL_PAD = 6;
const MIN_BAR = 4;
const NAME_GAP = 6;
const RIGHT = 12;
const MIN_TICK_GAP = 56;

export interface GanttBar {
  task: GanttTask;
  laneIndex: number;
  /** Sub-row within its lane. */
  row: number;
  x1: number;
  x2: number;
  /** Where its name is drawn, and how (`inside` on the bar). */
  name: { x: number; text: string; inside: boolean; align: 'left' | 'right' };
  tone: ChartAccent;
}

export interface GanttModel {
  scene: Scene;
  /** Bars in lane order, then by start (the read-out and the table). */
  bars: GanttBar[];
  range: { start: number; end: number };
  step: number;
  /** "Haircut, Priya (Chair 3)": tasks not drawn and why they were left out. */
  leftOut: string[];
}

const validTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Tasks that can be drawn, and the names of those that can't. */
export function ganttValid(input: Pick<GanttInput, 'lanes' | 'tasks'>) {
  const lanes = new Set(input.lanes.map((l) => l.id));
  const ok: GanttTask[] = [];
  const leftOut: string[] = [];
  for (const t of input.tasks) {
    if (lanes.has(t.lane) && validTime(t.start) && validTime(t.end) && t.end > t.start) ok.push(t);
    else leftOut.push(t.label);
  }
  return { ok, leftOut };
}

/** "10:00–12:30", or with dates when it crosses midnight in the outlet's zone. */
export function spanText(task: Pick<GanttTask, 'start' | 'end'>, tz: string): string {
  const sameDay = dateText(task.start, tz) === dateText(task.end - 1, tz);
  return sameDay
    ? `${clockText(task.start, tz)}–${clockText(task.end, tz)}`
    : `${dateText(task.start, tz)} ${clockText(task.start, tz)} – ${dateText(task.end, tz)} ${clockText(task.end, tz)}`;
}

/** "2 h 30 min". */
export function durationText(ms: number): string {
  const mins = Math.round(ms / 60_000);
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  return (
    [d ? `${d} d` : '', h ? `${h} h` : '', m ? `${m} min` : ''].filter(Boolean).join(' ') || '0 min'
  );
}

function clip(tw: (s: string) => number, text: string, room: number): string {
  if (tw(text) <= room) return text;
  let cut = text;
  while (cut.length > 1 && tw(`${cut}…`) > room) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

interface Plot {
  left: number;
  right: number;
  start: number;
  end: number;
}

const xOf = (p: Plot, ms: number) =>
  p.left +
  ((Math.min(p.end, Math.max(p.start, ms)) - p.start) / (p.end - p.start)) * (p.right - p.left);

/** Where a bar's name goes: inside, after it, or before it; the px span it then occupies. */
function placeName(p: Plot, x1: number, x2: number, label: string, tw: (s: string) => number) {
  const w = tw(label);
  if (w + LABEL_PAD * 2 <= x2 - x1)
    return {
      name: { x: x1 + LABEL_PAD, text: label, inside: true, align: 'left' as const },
      from: x1,
      to: x2,
    };
  if (x2 + NAME_GAP + w <= p.right)
    return {
      name: { x: x2 + NAME_GAP, text: label, inside: false, align: 'left' as const },
      from: x1,
      to: x2 + NAME_GAP + w,
    };
  if (x1 - NAME_GAP - w >= p.left)
    return {
      name: { x: x1 - NAME_GAP, text: label, inside: false, align: 'right' as const },
      from: x1 - NAME_GAP - w,
      to: x2,
    };
  // No room either side: the longer side, cut with "…" (the full name is in the tooltip and table).
  const after = p.right - x2 - NAME_GAP;
  const before = x1 - NAME_GAP - p.left;
  if (after >= before) {
    const text = clip(tw, label, Math.max(12, after));
    return {
      name: { x: x2 + NAME_GAP, text, inside: false, align: 'left' as const },
      from: x1,
      to: p.right,
    };
  }
  const text = clip(tw, label, Math.max(12, before));
  return {
    name: { x: x1 - NAME_GAP, text, inside: false, align: 'right' as const },
    from: p.left,
    to: x2,
  };
}

/** The window: the caller's, or the tasks' span widened to whole ticks. */
export function ganttRange(
  input: Pick<GanttInput, 'range' | 'timeZone'>,
  tasks: readonly GanttTask[],
  width: number,
) {
  if (input.range && input.range.end > input.range.start) return input.range;
  const lo = Math.min(...tasks.map((t) => t.start));
  const hi = Math.max(...tasks.map((t) => t.end));
  const step = timeStep(hi - lo, width, MIN_TICK_GAP);
  const pad = Math.max(step, 60 * 60_000);
  const ticks = timeTicks({ start: lo - pad, end: hi + pad }, step, input.timeZone);
  const start = [...ticks].reverse().find((t) => t <= lo) ?? lo;
  const end = ticks.find((t) => t >= hi) ?? hi;
  return { start, end };
}

/** The measured chart for a box `width` px wide. */
export function ganttModel(
  input: GanttInput,
  width: number,
  tw: (s: string) => number,
): GanttModel {
  const { ok, leftOut } = ganttValid(input);
  const laneW = Math.min(
    Math.max(...input.lanes.map((l) => tw(l.label)), 40) + 12,
    Math.round(width * 0.3),
    180,
  );
  const range = ok.length ? ganttRange(input, ok, width - laneW) : { start: 0, end: DAY_MS };
  const p: Plot = { left: laneW, right: width - RIGHT, start: range.start, end: range.end };
  const widest = tw('Thu, 29 Oct') + 16;
  const step = timeStep(
    range.end - range.start,
    p.right - p.left,
    Math.max(MIN_TICK_GAP, step0Gap(range, widest)),
  );
  const kindTone = new Map(input.kinds.map((k) => [k.key, k.tone]));
  const bars: GanttBar[] = [];
  const laneRows: number[] = [];
  input.lanes.forEach((lane, li) => {
    const ends: number[] = [];
    const tasks = ok
      .filter((t) => t.lane === lane.id)
      .sort((a, b) => a.start - b.start || a.end - b.end);
    for (const task of tasks) {
      const x1 = xOf(p, task.start);
      const x2 = Math.max(x1 + MIN_BAR, xOf(p, task.end));
      const placed = placeName(p, x1, x2, task.label, tw);
      // Bars may touch (a shift then its break); a name may not run into the next bar.
      let row = ends.findIndex((e) => e <= placed.from + 0.5);
      if (row < 0) row = ends.length;
      ends[row] = placed.to;
      bars.push({
        task,
        laneIndex: li,
        row,
        x1,
        x2,
        name: placed.name,
        tone: (task.kind && kindTone.get(task.kind)) || input.tone,
      });
    }
    laneRows.push(Math.max(1, ends.length));
  });
  return {
    scene: ganttScene(input, { p, step, bars, laneRows, width, tw }),
    bars,
    range,
    step,
    leftOut,
  };
}

/** Day ticks need room for a date, hour ticks for a clock. */
function step0Gap(range: { start: number; end: number }, dateW: number): number {
  return range.end - range.start > 2 * DAY_MS ? dateW : MIN_TICK_GAP;
}

interface SceneParts {
  p: Plot;
  step: number;
  bars: GanttBar[];
  laneRows: number[];
  width: number;
  tw: (s: string) => number;
}

function laneTops(laneRows: readonly number[]): number[] {
  const tops: number[] = [];
  let y = AXIS;
  for (const n of laneRows) {
    tops.push(y);
    y += n * SUB_ROW + LANE_PAD * 2;
  }
  tops.push(y);
  return tops;
}

function axisParts(input: GanttInput, s: SceneParts, bottom: number) {
  const texts: SceneText[] = [];
  const rules: SceneRule[] = [];
  const ticks = timeTicks({ start: s.p.start, end: s.p.end }, s.step, input.timeZone);
  for (const at of ticks) {
    const x = xOf(s.p, at);
    const text = tickText(at, s.step, input.timeZone);
    const half = s.tw(text) / 2;
    // The edge ticks' labels stay inside the box.
    const cx = Math.min(s.width - half - 2, Math.max(s.p.left + half, x));
    texts.push({ x: cx, y: AXIS - 8, text, ink: 'muted', align: 'center', baseline: 'bottom' });
    rules.push({ x1: x, y1: AXIS - 4, x2: x, y2: bottom, dashed: true });
  }
  return { texts, rules };
}

function nowParts(input: GanttInput, s: SceneParts, bottom: number) {
  if (input.now === undefined || input.now < s.p.start || input.now > s.p.end)
    return { texts: [], rules: [] };
  const x = xOf(s.p, input.now);
  const text = `${input.nowLabel} ${clockText(input.now, input.timeZone)}`;
  const w = s.tw(text);
  const left = x + 4 + w <= s.width;
  return {
    rules: [{ x1: x, y1: AXIS - 2, x2: x, y2: bottom, strong: true }],
    texts: [
      {
        x: left ? x + 4 : x - 4,
        y: bottom - 2,
        text,
        ink: 'foreground' as const,
        align: left ? ('left' as const) : ('right' as const),
        baseline: 'bottom' as const,
        weight: 'bold' as const,
      },
    ],
  };
}

function barTip(input: GanttInput, b: GanttBar): { title: string; rows: TooltipRow[] } {
  const lane = input.lanes[b.laneIndex];
  const kind = input.kinds.find((k) => k.key === b.task.kind);
  const rows: TooltipRow[] = [
    {
      label: lane?.longLabel ?? lane?.label ?? '',
      value: spanText(b.task, input.timeZone),
      swatch: 'transparent',
    },
    {
      label: kind?.label ?? '',
      value: durationText(b.task.end - b.task.start),
      swatch: 'transparent',
    },
  ];
  if (b.task.detail) rows.push({ label: '', value: b.task.detail, swatch: 'transparent' });
  return { title: b.task.label, rows };
}

function ganttScene(input: GanttInput, s: SceneParts): Scene {
  const tops = laneTops(s.laneRows);
  const bottom = tops[tops.length - 1] ?? AXIS;
  const axis = axisParts(input, s, bottom);
  const now = nowParts(input, s, bottom);
  const texts: SceneText[] = [...axis.texts];
  const rules: SceneRule[] = [...axis.rules];
  const t = { textWidth: s.tw } as Parameters<typeof wrapLabel>[0];
  input.lanes.forEach((lane, i) => {
    const top = tops[i] ?? AXIS;
    const lines = wrapLabel(t, { text: lane.label, room: s.p.left - 12 });
    lines.forEach((text, k) =>
      texts.push({
        x: 0,
        y: top + LANE_PAD + BAR / 2 + 2 + k * 14,
        text,
        ink: 'foreground',
        align: 'left',
      }),
    );
    rules.push({ x1: 0, y1: tops[i + 1] ?? bottom, x2: s.width, y2: tops[i + 1] ?? bottom });
  });
  const marks: SceneMark[] = s.bars.map((b) => {
    const y = (tops[b.laneIndex] ?? AXIS) + LANE_PAD + b.row * SUB_ROW + (SUB_ROW - BAR) / 2;
    texts.push({
      x: b.name.x,
      y: y + BAR / 2,
      text: b.name.text,
      ink: b.name.inside && !b.task.pending ? 'onFill' : 'foreground',
      align: b.name.align,
      weight: b.name.inside ? 'bold' : 'normal',
    });
    return {
      x: b.x1,
      y,
      // 1 px of the page between bars that touch.
      w: Math.max(MIN_BAR, b.x2 - b.x1 - 1),
      h: BAR,
      radius: 4,
      id: b.task.id,
      fill: b.task.pending
        ? { kind: 'hatch', tone: b.tone }
        : { kind: 'tone', tone: b.tone, alpha: 1 },
      tip: barTip(input, b),
    };
  });
  return {
    width: s.width,
    height: bottom + 4,
    marks,
    texts: [...texts, ...now.texts],
    rules: [...rules, ...now.rules],
  };
}
