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
import {
  clipText,
  type Px,
  type Scene,
  type SceneMark,
  type SceneRule,
  type SceneText,
  type TextWidth,
} from './scene';
import {
  clockText,
  DAY_MS,
  dateText,
  tickText,
  timeStep,
  timeTicks,
  type Instant,
  type Millis,
  type TimeRange,
  type ZoneId,
} from './time';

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
  start: Instant;
  end: Instant;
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
  timeZone: ZoneId;
  /** The window drawn (default: the tasks' first start to last end, on whole ticks). */
  range?: TimeRange;
  /** Draw the "now" line here when it falls in the window. */
  now?: Instant;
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

/** Where a bar's name is drawn, and how (`inside` on the bar). */
export interface BarName {
  x: Px;
  text: string;
  inside: boolean;
  align: 'left' | 'right';
}

export interface GanttBar {
  task: GanttTask;
  laneIndex: number;
  /** Sub-row within its lane. */
  row: number;
  x1: Px;
  x2: Px;
  name: BarName;
  tone: ChartAccent;
}

export interface GanttModel {
  scene: Scene;
  /** Bars in lane order, then by start (the read-out and the table). */
  bars: GanttBar[];
  range: TimeRange;
  step: Millis;
  /** Tasks not drawn (no valid start and end, or no lane). */
  leftOut: string[];
}

const validTime = (v: unknown): v is Instant => typeof v === 'number' && Number.isFinite(v);

/** A task with a lane, a finite start and an end after it. */
function drawable(t: GanttTask, lanes: ReadonlySet<string>): boolean {
  const timed = validTime(t.start) && validTime(t.end);
  return timed && t.end > t.start && lanes.has(t.lane);
}

/** Tasks that can be drawn, and the names of those that can't. */
export function ganttValid(input: Pick<GanttInput, 'lanes' | 'tasks'>) {
  const lanes = new Set(input.lanes.map((l) => l.id));
  return {
    ok: input.tasks.filter((t) => drawable(t, lanes)),
    leftOut: input.tasks.filter((t) => !drawable(t, lanes)).map((t) => t.label),
  };
}

/** "10:00–12:30", or with dates when it crosses midnight in the outlet's zone. */
export function spanText(task: Pick<GanttTask, 'start' | 'end'>, tz: ZoneId): string {
  const from = clockText(task.start, tz);
  const to = clockText(task.end, tz);
  if (dateText(task.start, tz) === dateText(task.end - 1, tz)) return `${from}–${to}`;
  return `${dateText(task.start, tz)} ${from} – ${dateText(task.end, tz)} ${to}`;
}

/** "2 h 30 min". */
export function durationText(span: Millis): string {
  const mins = Math.round(span / 60_000);
  const parts = [
    [Math.floor(mins / 1440), 'd'],
    [Math.floor((mins % 1440) / 60), 'h'],
    [mins % 60, 'min'],
  ] as const;
  return (
    parts
      .filter(([n]) => n > 0)
      .map(([n, unit]) => `${n} ${unit}`)
      .join(' ') || '0 min'
  );
}

/** The plot: its px edges and the window it shows. */
interface Plot extends TimeRange {
  left: Px;
  right: Px;
}

const xOf = (p: Plot, ms: Instant): Px =>
  p.left +
  ((Math.min(p.end, Math.max(p.start, ms)) - p.start) / (p.end - p.start)) * (p.right - p.left);

/** A bar's px span and its name. */
interface BarSpan {
  x1: Px;
  x2: Px;
  label: string;
}

/** A placed name and the px span the bar and its name take together. */
interface Placed {
  name: BarName;
  from: Px;
  to: Px;
}

const after = (b: BarSpan, text: string, to: Px): Placed => ({
  name: { x: b.x2 + NAME_GAP, text, inside: false, align: 'left' },
  from: b.x1,
  to,
});
const before = (b: BarSpan, text: string, from: Px): Placed => ({
  name: { x: b.x1 - NAME_GAP, text, inside: false, align: 'right' },
  from,
  to: b.x2,
});

/** No room either side: the longer side, cut with "…" (the full name is in the tooltip and table). */
function squeezed(p: Plot, b: BarSpan, tw: TextWidth): Placed {
  const right = p.right - b.x2 - NAME_GAP;
  const left = b.x1 - NAME_GAP - p.left;
  return right >= left
    ? after(b, clipText(tw, b.label, Math.max(12, right)), p.right)
    : before(b, clipText(tw, b.label, Math.max(12, left)), p.left);
}

/** Where a bar's name goes: inside, after it, or before it. */
function placeName(p: Plot, b: BarSpan, tw: TextWidth): Placed {
  const w = tw(b.label);
  if (w + LABEL_PAD * 2 <= b.x2 - b.x1)
    return {
      name: { x: b.x1 + LABEL_PAD, text: b.label, inside: true, align: 'left' },
      from: b.x1,
      to: b.x2,
    };
  if (b.x2 + NAME_GAP + w <= p.right) return after(b, b.label, b.x2 + NAME_GAP + w);
  if (b.x1 - NAME_GAP - w >= p.left) return before(b, b.label, b.x1 - NAME_GAP - w);
  return squeezed(p, b, tw);
}

/** The window: the caller's, or the tasks' span widened to whole ticks. */
export function ganttRange(
  input: Pick<GanttInput, 'range' | 'timeZone'>,
  tasks: readonly GanttTask[],
  width: Px,
): TimeRange {
  if (input.range && input.range.end > input.range.start) return input.range;
  const lo = Math.min(...tasks.map((t) => t.start));
  const hi = Math.max(...tasks.map((t) => t.end));
  const step = timeStep(hi - lo, { width, gap: MIN_TICK_GAP });
  const pad = Math.max(step, 60 * 60_000);
  const ticks = timeTicks({ start: lo - pad, end: hi + pad }, step, input.timeZone);
  return {
    start: [...ticks].reverse().find((t) => t <= lo) ?? lo,
    end: ticks.find((t) => t >= hi) ?? hi,
  };
}

/** One lane's bars, each in the first sub-row its bar and name fit (rows grow the lane). */
function laneBars(lane: { tasks: GanttTask[]; index: number }, p: Plot, tw: TextWidth) {
  const ends: Px[] = [];
  const bars = lane.tasks.map((task) => {
    const x1 = xOf(p, task.start);
    const x2 = Math.max(x1 + MIN_BAR, xOf(p, task.end));
    const placed = placeName(p, { x1, x2, label: task.label }, tw);
    // Bars may touch (a shift then its break); a name may not run into the next bar.
    const free = ends.findIndex((e) => e <= placed.from + 0.5);
    const row = free < 0 ? ends.length : free;
    ends[row] = placed.to;
    return { task, laneIndex: lane.index, row, x1, x2, name: placed.name };
  });
  return { bars, rows: Math.max(1, ends.length) };
}

/** The lane names' column: the widest name, at most 30 % of the box or 180 px. */
function laneWidth(input: GanttInput, width: Px, tw: TextWidth): Px {
  const widest = Math.max(40, ...input.lanes.map((l) => tw(l.label)));
  return Math.min(widest + 12, Math.round(width * 0.3), 180);
}

/** The tick step: room for a date when the window runs past two days, else a clock. */
function ganttStep(range: TimeRange, plot: Px, tw: TextWidth): Millis {
  const multiDay = range.end - range.start > 2 * DAY_MS;
  const gap = multiDay ? Math.max(MIN_TICK_GAP, tw('Thu, 29 Oct') + 16) : MIN_TICK_GAP;
  return timeStep(range.end - range.start, { width: plot, gap });
}

/** The measured chart for a box `width` px wide. */
export function ganttModel(input: GanttInput, width: Px, tw: TextWidth): GanttModel {
  const { ok, leftOut } = ganttValid(input);
  const laneW = laneWidth(input, width, tw);
  const range = ok.length ? ganttRange(input, ok, width - laneW) : { start: 0, end: DAY_MS };
  const p: Plot = { ...range, left: laneW, right: width - RIGHT };
  const step = ganttStep(range, p.right - p.left, tw);
  const toneOf = new Map(input.kinds.map((k) => [k.key, k.tone]));
  const lanes = input.lanes.map((lane, index) => {
    const tasks = ok
      .filter((t) => t.lane === lane.id)
      .sort((a, b) => a.start - b.start || a.end - b.end);
    return laneBars({ tasks, index }, p, tw);
  });
  const bars: GanttBar[] = lanes.flatMap((l) =>
    l.bars.map((b) => ({ ...b, tone: toneOf.get(b.task.kind ?? '') ?? input.tone })),
  );
  const laneRows = lanes.map((l) => l.rows);
  const scene = ganttScene(input, { p, step, bars, laneRows, width, tw });
  return { scene, bars, range, step, leftOut };
}

interface SceneParts {
  p: Plot;
  step: Millis;
  bars: GanttBar[];
  laneRows: number[];
  width: Px;
  tw: TextWidth;
}

/** The top of every lane, and the bottom of the last. */
function laneTops(laneRows: readonly number[]): Px[] {
  const tops: Px[] = [AXIS];
  for (const n of laneRows) tops.push((tops[tops.length - 1] ?? AXIS) + n * SUB_ROW + LANE_PAD * 2);
  return tops;
}

interface Layer {
  texts: SceneText[];
  rules: SceneRule[];
}

/** Tick labels (kept inside the box at the edges) and dashed rules down the lanes. */
function axisParts(input: GanttInput, s: SceneParts, bottom: Px): Layer {
  const ticks = timeTicks({ start: s.p.start, end: s.p.end }, s.step, input.timeZone);
  const texts = ticks.map((at): SceneText => {
    const text = tickText(at, s.step, input.timeZone);
    const half = s.tw(text) / 2;
    const x = Math.min(s.width - half - 2, Math.max(s.p.left + half, xOf(s.p, at)));
    return { x, y: AXIS - 8, text, ink: 'muted', align: 'center', baseline: 'bottom' };
  });
  const rules = ticks.map((at): SceneRule => {
    const x = xOf(s.p, at);
    return { x1: x, y1: AXIS - 4, x2: x, y2: bottom, dashed: true };
  });
  return { texts, rules };
}

/** The "now" line in the page's ink with the outlet's clock, when now is in the window. */
function nowParts(input: GanttInput, s: SceneParts, bottom: Px): Layer {
  const now = input.now;
  const inside = now !== undefined && now >= s.p.start && now <= s.p.end;
  if (!inside) return { texts: [], rules: [] };
  const x = xOf(s.p, now);
  const text = `${input.nowLabel} ${clockText(now, input.timeZone)}`;
  const right = x + 4 + s.tw(text) <= s.width;
  return {
    rules: [{ x1: x, y1: AXIS - 2, x2: x, y2: bottom, strong: true }],
    texts: [
      {
        x: right ? x + 4 : x - 4,
        y: bottom - 2,
        text,
        ink: 'foreground',
        align: right ? 'left' : 'right',
        baseline: 'bottom',
        weight: 'bold',
      },
    ],
  };
}

function barTip(input: GanttInput, b: GanttBar): { title: string; rows: TooltipRow[] } {
  const lane = input.lanes[b.laneIndex];
  const kind = input.kinds.find((k) => k.key === b.task.kind);
  const row = (label: string, value: string): TooltipRow => ({
    label,
    value,
    swatch: 'transparent',
  });
  const rows = [
    row(lane?.longLabel ?? lane?.label ?? '', spanText(b.task, input.timeZone)),
    row(kind?.label ?? '', durationText(b.task.end - b.task.start)),
  ];
  if (b.task.detail) rows.push(row('', b.task.detail));
  return { title: b.task.label, rows };
}

/** Lane names (wrapped into their column) and the hairline under each lane. */
function laneParts(input: GanttInput, s: SceneParts, tops: readonly Px[]): Layer {
  const t = { textWidth: s.tw } as Parameters<typeof wrapLabel>[0];
  const texts = input.lanes.flatMap((lane, i) =>
    wrapLabel(t, { text: lane.label, room: s.p.left - 12 }).map((text, k): SceneText => ({
      x: 0,
      y: (tops[i] ?? AXIS) + LANE_PAD + BAR / 2 + 2 + k * 14,
      text,
      ink: 'foreground',
      align: 'left',
    })),
  );
  const rules = input.lanes.map((_, i): SceneRule => {
    const y = tops[i + 1] ?? AXIS;
    return { x1: 0, y1: y, x2: s.width, y2: y };
  });
  return { texts, rules };
}

/** A bar's mark and its name. */
function barParts(input: GanttInput, b: GanttBar, tops: readonly Px[]) {
  const y = (tops[b.laneIndex] ?? AXIS) + LANE_PAD + b.row * SUB_ROW + (SUB_ROW - BAR) / 2;
  const onBar = b.name.inside && !b.task.pending;
  const text: SceneText = {
    x: b.name.x,
    y: y + BAR / 2,
    text: b.name.text,
    ink: onBar ? 'onFill' : 'foreground',
    align: b.name.align,
    weight: b.name.inside ? 'bold' : 'normal',
  };
  const mark: SceneMark = {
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
  return { mark, text };
}

function ganttScene(input: GanttInput, s: SceneParts): Scene {
  const tops = laneTops(s.laneRows);
  const bottom = tops[tops.length - 1] ?? AXIS;
  const layers = [axisParts(input, s, bottom), laneParts(input, s, tops)];
  const bars = s.bars.map((b) => barParts(input, b, tops));
  const now = nowParts(input, s, bottom);
  return {
    width: s.width,
    height: bottom + 4,
    marks: bars.map((b) => b.mark),
    texts: [...layers.flatMap((l) => l.texts), ...bars.map((b) => b.text), ...now.texts],
    rules: [...layers.flatMap((l) => l.rules), ...now.rules],
  };
}
