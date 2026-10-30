import { describe, expect, it, vi } from 'vitest';
import {
  boxExtent,
  boxHorizontal,
  boxLines,
  boxOption,
  boxOutliers,
  boxRows,
  boxStats,
  quantile,
} from '../src/charts/options/boxplot';
import { calendarModel, calAlpha, type CalendarDay } from '../src/charts/options/calendar';
import { candleOption, candleValid, type CandleDatum } from '../src/charts/options/candlestick';
import {
  durationText,
  ganttModel,
  spanText,
  type GanttBar,
  type GanttTask,
} from '../src/charts/options/gantt';
import {
  columnFit,
  matrixModel,
  matrixScale,
  MIN_CELL,
  rampFill,
  rampSteps,
  STEPS,
  type MatrixCell,
} from '../src/charts/options/matrix';
import { parallelOption, parallelRows, type ParallelItem } from '../src/charts/options/parallel';
import { pictorialOption, pictorialRows, symbolSlot } from '../src/charts/options/pictorial';
import { MARKS, sceneFill, sceneOption } from '../src/charts/options/scene';
import {
  matrixMissing,
  matrixPanels,
  scatterMatrixOption,
} from '../src/charts/options/scatter-matrix';
import { sparkBars, sparkPaths, winLoss, winLossCounts } from '../src/charts/options/spark';
import {
  clockText,
  dayInZone,
  dayKey,
  dayNumber,
  timeStep,
  timeTicks,
  validZone,
  zonedInstant,
  zoneOffset,
} from '../src/charts/options/time';
import {
  frameTop,
  timelineMax,
  timelineOption,
  type TimelineFrame,
} from '../src/charts/options/timeline';
import { fakeTheme, type FakeFill } from './fixtures/chart-theme';

/**
 * VIZ-5 (charts-plan §6): the time, multivariate and stats builders and
 * their maths, asserted as data with the DOM-free theme (6 px a character).
 * The pixels are pinned by the visual baselines (*Charts/Time and stats*).
 */

type AnyOption = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const t = fakeTheme();
const tw = t.textWidth;
const IST = 'Asia/Kolkata';
const HOUR = 3_600_000;
const STATES = { out: 'Sold out', off: 'Not sold', none: 'No data' };

describe('time in the outlet’s zone', () => {
  it('day keys are calendar arithmetic, refusing days that do not exist', () => {
    expect(dayKey(dayNumber('2026-10-29') as number)).toBe('2026-10-29');
    expect(dayNumber('2026-02-30')).toBeNull();
    expect(dayNumber('29/10/2026')).toBeNull();
  });

  it('IST is +5:30 all year; London moves an hour on 25 Oct 2026', () => {
    expect(zoneOffset(Date.UTC(2026, 0, 1), IST)).toBe(5.5 * HOUR);
    expect(zoneOffset(Date.UTC(2026, 6, 1), IST)).toBe(5.5 * HOUR);
    expect(zoneOffset(Date.UTC(2026, 9, 24, 12), 'Europe/London')).toBe(HOUR);
    expect(zoneOffset(Date.UTC(2026, 9, 26, 12), 'Europe/London')).toBe(0);
  });

  it("today is the outlet's today, whatever the browser's zone", () => {
    const at = Date.UTC(2026, 9, 29, 3, 0); // 08:30 IST, 23:00 the day before in New York
    expect(dayKey(dayInZone(at, IST))).toBe('2026-10-29');
    expect(dayKey(dayInZone(at, 'America/New_York'))).toBe('2026-10-28');
  });

  it('a wall-clock time becomes the right instant, IST and across a DST change', () => {
    expect(zonedInstant(Date.UTC(2026, 9, 29, 14, 0), IST)).toBe(Date.UTC(2026, 9, 29, 8, 30));
    expect(zonedInstant(Date.UTC(2026, 9, 26, 9, 0), 'Europe/London')).toBe(
      Date.UTC(2026, 9, 26, 9, 0),
    );
    expect(zonedInstant(Date.UTC(2026, 9, 23, 9, 0), 'Europe/London')).toBe(
      Date.UTC(2026, 9, 23, 8, 0),
    );
    expect(clockText(Date.UTC(2026, 9, 29, 8, 30), IST)).toBe('14:00');
  });

  it('hour ticks fall on the outlet’s whole hours, day ticks on its midnights across DST', () => {
    const ticks = timeTicks(
      { start: Date.UTC(2026, 9, 29, 4, 0), end: Date.UTC(2026, 9, 29, 8, 0) },
      HOUR,
      IST,
    );
    expect(ticks.map((x) => clockText(x, IST))).toEqual(['10:00', '11:00', '12:00', '13:00']);
    const days = timeTicks(
      { start: Date.UTC(2026, 9, 23), end: Date.UTC(2026, 9, 28) },
      24 * HOUR,
      'Europe/London',
    );
    expect(days.map((x) => clockText(x, 'Europe/London'))).toEqual(
      Array.from({ length: days.length }, () => '00:00'),
    );
    expect(days).toHaveLength(5);
  });

  it('picks the finest step that keeps ticks apart, and falls back to UTC for a bad zone', () => {
    expect(timeStep(8 * HOUR, { width: 800, gap: 56 })).toBe(HOUR);
    expect(timeStep(8 * HOUR, { width: 200, gap: 56 })).toBe(3 * HOUR);
    expect(validZone('Mars/Olympus')).toBe('UTC');
  });
});

describe('MatrixHeatmap model', () => {
  const rows = ['XS', 'S', 'M'].map((label, i) => ({ id: `r${i}`, label }));
  const columns = ['Maroon', 'Ivory'].map((label, i) => ({ id: `c${i}`, label }));
  const cell = (v: number | null, extra: Partial<MatrixCell> = {}): MatrixCell => ({
    value: v,
    display: v === null ? '' : `${v}%`,
    ...extra,
  });
  const cells = [
    [cell(20), cell(null, { state: 'off' })],
    [cell(80), cell(100, { state: 'out' })],
    [cell(Number.NaN), null],
  ];
  const input = { rows, columns, cells, tone: 3 as const, states: STATES };

  it('a sequential single-hue ramp from 0 to the top figure, states outside it', () => {
    const scale = matrixScale(input);
    expect(scale).toEqual({ min: 0, max: 80, midpoint: null });
    expect(rampFill(80, scale, 3)).toEqual({ kind: 'tone', tone: 3, alpha: 1 });
    expect(rampFill(0, scale, 3)).toEqual({ kind: 'muted' });
    const steps = rampSteps(scale, 3);
    expect(steps).toHaveLength(STEPS);
    expect(new Set(steps.map((s) => (s.kind === 'tone' ? s.tone : '')))).toEqual(new Set([3]));
  });

  it('diverges around a real midpoint: destructive below, the tone above, grey on it', () => {
    const scale = matrixScale({ cells: [[cell(-10), cell(25)]], midpoint: 0 });
    expect(scale).toEqual({ min: -25, max: 25, midpoint: 0 });
    expect(rampFill(-25, scale, 3)).toMatchObject({ tone: 'destructive', alpha: 1 });
    expect(rampFill(25, scale, 3)).toMatchObject({ tone: 3, alpha: 1 });
    expect(rampFill(0, scale, 3)).toEqual({ kind: 'muted' });
    expect(rampSteps(scale, 3)).toHaveLength(STEPS + 1);
  });

  it('every cell is drawn, named row · column, with sold out soft red and not sold hatched', () => {
    const model = matrixModel(input, 640, tw, 'Sell-through');
    expect(model.scene.marks).toHaveLength(6);
    expect(model.order).toHaveLength(6);
    const [a, b, , d] = model.scene.marks;
    expect(a?.tip.title).toBe('XS · Maroon');
    expect(b?.fill).toEqual({ kind: 'hatch', tone: 'border' });
    expect(d?.fill).toEqual({ kind: 'soft', status: 'destructive' });
    expect(model.shows).toEqual({ out: true, off: true, none: true });
    expect(model.leftOut).toEqual(['M · Maroon']);
  });

  it('column names: one line, two wrapped lines, or rotated, never hidden', () => {
    expect(columnFit(tw, ['M', 'L'], 60)).toBe('line');
    expect(columnFit(tw, ['Bottle green', 'Navy blue'], 60)).toBe('wrap');
    expect(columnFit(tw, ['Peacockblue', 'Charcoalgrey'], 40)).toBe('rotate');
  });

  it('10 × 20 fits a 1040 px Section: rotated names, every name drawn, no scroll', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ id: `c${i}`, label: `Colourname${i}` }));
    const sizes = Array.from({ length: 10 }, (_, i) => ({ id: `s${i}`, label: `${i + 1}XL` }));
    const grid = sizes.map(() => many.map(() => cell(50)));
    const model = matrixModel(
      { rows: sizes, columns: many, cells: grid, tone: 3, states: STATES },
      1040,
      tw,
      'Sell-through',
    );
    expect(model.fit).toBe('rotate');
    expect(model.scene.width).toBeLessThanOrEqual(1040);
    const names = model.scene.texts.filter((x) => x.rotate).map((x) => x.text);
    expect(names).toHaveLength(20);
    expect(names.every((n) => !n.endsWith('…'))).toBe(true);
  });

  it('20 × 30 keeps cells a tap wide and grows past the box (it scrolls)', () => {
    const cols = Array.from({ length: 30 }, (_, i) => ({ id: `c${i}`, label: `Store ${i}` }));
    const rs = Array.from({ length: 20 }, (_, i) => ({ id: `r${i}`, label: `SKU ${i}` }));
    const model = matrixModel(
      {
        rows: rs,
        columns: cols,
        cells: rs.map(() => cols.map(() => cell(5))),
        tone: 3,
        states: STATES,
      },
      480,
      tw,
      'Cover',
    );
    expect(model.scene.width).toBeGreaterThan(480);
    expect(Math.min(...model.scene.marks.map((m) => m.w))).toBeGreaterThanOrEqual(MIN_CELL - 2);
  });

  it('a cell figure is written only where it fits; the option has one interactive series', () => {
    const model = matrixModel(input, 640, tw, 'Sell-through');
    expect(model.scene.texts.some((x) => x.text === '80%')).toBe(true);
    const opt = sceneOption(t, model.scene) as AnyOption;
    expect(opt.series).toHaveLength(3);
    expect(opt.series[MARKS].data).toHaveLength(6);
    expect(opt.tooltip.triggerOn).toBe('mousemove|click');
    expect((sceneFill(t, { kind: 'hatch', tone: 'border' }) as unknown as FakeFill).kind).toBe(
      'hatch',
    );
  });
});

describe('CalendarHeatmap model', () => {
  const days: CalendarDay[] = [
    { date: '2026-10-01', value: 100, display: '₹100' },
    { date: '2026-10-02', value: 400, display: '₹400' },
    { date: '2026-10-03', value: null, display: '', closed: true },
    { date: '2026-10-04', value: -5, display: '−₹5' },
    { date: '2026-02-30', value: 10, display: '₹10' },
  ];
  const base = {
    days,
    from: '2026-10-01',
    to: '2026-10-08',
    weekStart: 1 as const,
    tone: 3 as const,
    words: { future: 'Not yet', closed: 'Closed', none: 'No data' },
    valueLabel: 'Net sales',
  };

  it("days after the outlet's today are hatched; closed is an outline; bad rows are named", () => {
    const today = dayNumber('2026-10-05') as number;
    const model = calendarModel({ ...base, today, layout: 'weeks' }, 600, tw);
    expect(model.cells).toHaveLength(8);
    expect(model.max).toBe(400);
    const byKey = (k: string) => model.cells.find((c) => dayKey(c.n) === k);
    expect(byKey('2026-10-02')?.fill).toEqual({ kind: 'tone', tone: 3, alpha: calAlpha(5) });
    expect(byKey('2026-10-03')?.state).toBe('closed');
    expect(byKey('2026-10-04')?.state).toBe('none');
    expect(byKey('2026-10-06')?.state).toBe('future');
    expect(byKey('2026-10-06')?.fill).toEqual({ kind: 'hatch', tone: 'border' });
    expect(model.leftOut).toEqual(['Sun, 4 Oct', '2026-02-30']);
  });

  it('weeks: a column per week, a row per weekday from Monday; every weekday named', () => {
    const today = dayNumber('2026-10-31') as number;
    const model = calendarModel({ ...base, today, layout: 'weeks' }, 600, tw);
    // Thu 1 Oct sits on row 3 (Mon = 0), Mon 5 Oct starts the second column.
    const [first] = model.scene.marks;
    const mon5 = model.scene.marks[4];
    expect(mon5 && first && mon5.x > first.x && mon5.y < first.y).toBe(true);
    const names = model.scene.texts.map((x) => x.text);
    for (const d of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']) expect(names).toContain(d);
    expect(names).toContain('Oct');
  });

  it('month: a wall calendar with day numbers; Sunday-first when asked', () => {
    const today = dayNumber('2026-10-31') as number;
    const model = calendarModel({ ...base, today, layout: 'month', weekStart: 0 }, 560, tw);
    const names = model.scene.texts.map((x) => x.text);
    expect(names).toContain('Oct 2026');
    expect(names.indexOf('Sun')).toBeLessThan(names.indexOf('Mon'));
    expect(names).toContain('8');
  });
});

/** Pairs of bars in one lane row whose bar-and-name spans overlap (there should be none). */
function overlaps(bars: readonly GanttBar[]): string[] {
  const spans = bars.map((b) => {
    const nameFrom = b.name.align === 'right' ? b.name.x - tw(b.name.text) : b.x1;
    const nameTo = b.name.inside ? b.x2 : b.name.x + tw(b.name.text);
    return {
      id: b.task.id,
      key: `${b.laneIndex}:${b.row}`,
      from: Math.min(b.x1, nameFrom),
      to: Math.max(b.x2, nameTo),
    };
  });
  return spans.flatMap((s) =>
    spans
      .filter((o) => o.key === s.key && o.id > s.id && s.to > o.from + 1 && o.to > s.from + 1)
      .map((o) => `${s.id}/${o.id}`),
  );
}

describe('GanttChart model', () => {
  const at = (h: number, m = 0) => zonedInstant(Date.UTC(2026, 9, 29, h, m), IST);
  const lanes = [
    { id: 'a', label: 'Asha' },
    { id: 'b', label: 'Ravi' },
  ];
  /** id, lane, name, from hour, to hour. */
  type Row = readonly [string, string, string, number, number];
  const task = (row: Row, extra: Partial<GanttTask> = {}): GanttTask => ({
    id: row[0],
    lane: row[1],
    label: row[2],
    start: at(row[3]),
    end: at(row[4]),
    ...extra,
  });
  const input = {
    lanes,
    kinds: [],
    timeZone: IST,
    nowLabel: 'Now',
    tone: 3 as const,
    tasks: [
      task(['1', 'a', 'Global colour, Neha', 10, 13]),
      task(['2', 'a', 'Trim', 11, 12]),
      task(['3', 'a', 'Lunch', 13, 14]),
      task(['4', 'b', 'Beard', 10, 11]),
      task(['5', 'b', 'Backwards', 12, 11]),
      task(['6', 'z', 'Nobody', 12, 13]),
    ],
  };

  it('every bar named; overlaps and colliding names stack in a growing lane; bad rows named', () => {
    const model = ganttModel(input, 800, tw);
    expect(model.bars).toHaveLength(4);
    expect(model.leftOut).toEqual(['Backwards', 'Nobody']);
    const rows = model.bars.filter((b) => b.task.lane === 'a').map((b) => b.row);
    expect(rows).toEqual([0, 1, 0]); // Trim overlaps the colour; Lunch touches it
    for (const b of model.bars) expect(b.name.text.length).toBeGreaterThan(0);
    expect(overlaps(model.bars)).toEqual([]);
  });

  it('ticks and times are the outlet’s; the now line is drawn in the window only', () => {
    const now = at(11, 15);
    const model = ganttModel({ ...input, now }, 800, tw);
    const texts = model.scene.texts.map((x) => x.text);
    expect(texts).toContain('10:00');
    expect(texts).toContain('Now 11:15');
    expect(model.scene.rules.some((r) => r.strong)).toBe(true);
    const later = ganttModel({ ...input, now: at(22) }, 800, tw);
    expect(later.scene.rules.some((r) => r.strong)).toBe(false);
    expect(spanText({ start: at(10), end: at(12, 30) }, IST)).toBe('10:00–12:30');
    expect(durationText(150 * 60_000)).toBe('2 h 30 min');
  });

  it('pending bars are hatched in their tone', () => {
    const model = ganttModel(
      { ...input, tasks: [task(['p', 'a', 'Highlights', 10, 12], { pending: true })] },
      800,
      tw,
    );
    expect(model.scene.marks[0]?.fill).toEqual({ kind: 'hatch', tone: 3 });
  });
});

describe('BoxPlot', () => {
  it('quartiles by interpolation; Tukey whiskers; outliers kept apart', () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    const s = boxStats([10, 12, 13, 14, 15, 16, 18, 400, Number.NaN]);
    expect(s?.count).toBe(8);
    expect(s?.median).toBe(14.5);
    expect(s?.max).toBe(18);
    expect(s?.outliers).toEqual([400]);
    expect(boxStats([])).toBeNull();
  });

  it('a group without samples is named; the axis runs over the whiskers; past it is counted', () => {
    const { rows, leftOut } = boxRows([
      { id: 'a', label: 'Andheri', samples: [10, 12, 13, 14, 15, 16, 18, 400] },
      { id: 'b', label: 'Bandra', samples: [] },
    ]);
    expect(leftOut).toEqual(['Bandra']);
    const ext = boxExtent(rows);
    expect(ext.max).toBeLessThan(400);
    expect(boxOutliers(rows, ext).edges).toEqual([{ i: 0, at: ext.max, count: 1, up: true }]);
    const words = {
      max: 'Highest',
      q3: 'Q3',
      median: 'Median',
      q1: 'Q1',
      min: 'Lowest',
      count: 'Bills',
      outliers: 'Outliers',
    };
    expect(boxLines(rows[0]!.stats, words, { kind: 'count' }).at(-1)).toEqual({
      label: 'Outliers',
      value: '1 (400)',
    });
    const opt = boxOption(t, {
      rows,
      words,
      tone: 3,
      orientation: 'vertical',
      width: 600,
    }) as AnyOption;
    expect(opt.series[0].type).toBe('boxplot');
    expect(opt.series[2].data[0].label.formatter).toBe('+1');
    expect(opt.yAxis.max).toBe(ext.max);
  });

  it('lies down when named groups cannot stand', () => {
    const rows = Array.from({ length: 12 }, () => ({
      group: { id: 'x', label: 'x' },
      stats: boxStats([1, 2, 3])!,
    }));
    expect(boxHorizontal({ orientation: 'auto', rows, width: 400 })).toBe(true);
    expect(boxHorizontal({ orientation: 'auto', rows: rows.slice(0, 3), width: 600 })).toBe(false);
  });
});

describe('Candlestick', () => {
  /** id, open, close, low, high. */
  type Ohlc = readonly [string, number | null, number | null, number, number];
  const d = ([id, open, close, low, high]: Ohlc): CandleDatum => ({
    id,
    label: id,
    open,
    close,
    low,
    high,
    display: { open: `${open}`, close: `${close}`, low: `${low}`, high: `${high}` },
  });

  it('rose is filled, fell an outline; figures that do not hold together are a gap', () => {
    expect(candleValid(d(['a', 10, 12, 9, 13]))).toBe(true);
    expect(candleValid(d(['b', 10, 12, 11, 13]))).toBe(false);
    expect(candleValid(d(['c', 10, null, 9, 13]))).toBe(false);
    const opt = candleOption(t, {
      data: [d(['a', 10, 12, 9, 13]), d(['b', 10, 12, 11, 13])],
      words: { open: 'Open', close: 'Close', low: 'Low', high: 'High', rose: 'Rose', fell: 'Fell' },
      riseTone: 'destructive',
      fallTone: 3,
      width: 600,
    }) as AnyOption;
    expect(opt.series[0].data).toEqual([[10, 12, 9, 13], '-']);
    expect(opt.series[0].itemStyle.color0).toBe(t.background);
    expect(opt.series[0].itemStyle.borderColor0).toBe(t.color('var(--chart-3)'));
  });
});

describe('PictorialBar', () => {
  it('a symbol per unit; the gap to the target hatched; bad rows named', () => {
    const data = [
      { id: 'a', label: 'Lunch', value: 4, target: 5, display: '4 of 5' },
      { id: 'b', label: 'Bar', value: Number.NaN, display: '' },
    ];
    const { rows, leftOut } = pictorialRows(data);
    expect(leftOut.map((x) => x.label)).toEqual(['Bar']);
    const opt = pictorialOption(t, {
      rows,
      unit: 1,
      symbol: 'person',
      tone: 3,
      valueLabel: 'On the floor',
      targetLabel: 'Needed',
      width: 600,
      rowHeight: 36,
    }) as AnyOption;
    expect(opt.series[0].data).toEqual([5]);
    expect((opt.series[0].itemStyle.color as FakeFill).kind).toBe('hatch');
    expect(opt.series[1].data).toEqual([4]);
    expect(opt.xAxis.max).toBe(5);
    expect(symbolSlot(600, 5, 100)).toBeLessThanOrEqual(28);
  });
});

describe('ParallelChart and ScatterMatrix', () => {
  const axes = [
    { key: 'a', label: 'Sales' },
    { key: 'b', label: 'Food cost (lower is better)', invert: true },
    { key: 'c', label: 'Rating' },
  ];
  const item = (id: string, a: number | null, group = 'g'): ParallelItem => ({
    id,
    label: id,
    group,
    values: { a, b: 30, c: 4 },
    display: { a: `${a}`, b: '30%', c: '4' },
  });

  it('every axis named, a flipped one named at its top; lines without a figure named', () => {
    const { rows, leftOut } = parallelRows([item('x', 1), item('y', null)], axes);
    expect(leftOut).toEqual(['y']);
    const opt = parallelOption(t, {
      axes,
      rows,
      groups: [{ key: 'g', label: 'Mall', tone: 3 }],
      highlight: ['x'],
      tone: 3,
      width: 600,
    }) as AnyOption;
    expect(opt.parallelAxis.map((p: AnyOption) => p.name.replace(/\n/g, ' '))).toEqual(
      axes.map((a) => a.label),
    );
    expect(opt.parallelAxis[1].inverse).toBe(true);
    expect(opt.parallelAxis[1].nameLocation).toBe('start');
    expect(opt.series[0].data[0].lineStyle.color).toBe(t.color('var(--primary)'));
  });

  it('the lower triangle: each pair once, measures named on the outer row and column', () => {
    expect(matrixPanels(4, 600, 600)).toHaveLength(6);
    expect(matrixMissing([item('x', 1), item('y', null)], axes)).toEqual(['y']);
    const opt = scatterMatrixOption(
      t,
      { axes, items: [item('x', 1), item('z', 3)], groups: [], highlight: [], tone: 3 },
      { width: 600, height: 500 },
    ) as AnyOption;
    expect(opt.grid).toHaveLength(3);
    expect(
      opt.xAxis.filter((x: AnyOption) => x.name).map((x: AnyOption) => x.name.replace(/\n/g, ' ')),
    ).toEqual(['Sales', 'Food cost (lower is better)']);
    expect(opt.xAxis[0].axisLabel.customValues).toEqual([1, 3]);
  });
});

describe('TimelineChart', () => {
  const frame = (id: string, values: number[]): TimelineFrame => ({
    id,
    label: id,
    items: values.map((v, i) => ({ id: `i${i}`, label: `Dish ${i}`, value: v, display: `${v}` })),
  });

  it('each period shows its top items on one axis shared by every period', () => {
    const frames = [frame('Apr', [5, 9, 1]), frame('May', [20, 2, Number.NaN])];
    expect(frameTop(frames[0], 2).map((i) => i.id)).toEqual(['i1', 'i0']);
    expect(timelineMax(frames, 2)).toBe(20);
    const opt = timelineOption(t, {
      frames,
      index: 0,
      max: 2,
      tone: 3,
      highlight: ['i0'],
      valueLabel: 'Sold',
      width: 600,
    }) as AnyOption;
    expect(opt.xAxis.max).toBe(20);
    expect(opt.timeline.data).toEqual(['Apr', 'May']);
    expect(opt.timeline.autoPlay).toBe(false);
    expect(opt.series[0].data[1].itemStyle.color).toBe(t.color('var(--primary)'));
  });
});

describe('Kpi-slot sparks', () => {
  it('a missing figure breaks the line; the area closes to the floor', () => {
    const p = sparkPaths([1, 2, null, 4, 5], 100, 30);
    expect(p.line.match(/M/g)).toHaveLength(2);
    expect(p.last).toEqual({ x: 100, y: 2 });
    expect(sparkPaths([1], 100, 30).line).toBe('');
  });

  it('pending bars are the last ones; the highlight is the last complete one', () => {
    const bars = sparkBars([1, 2, 3, -1, 4], { pending: 1 });
    expect(bars.map((b) => b.pending)).toEqual([false, false, false, false, true]);
    expect(bars.findIndex((b) => b.highlight)).toBe(3);
    expect(bars[3]?.below).toBe(true);
  });

  it('win/loss counts up, down and periods with a figure', () => {
    const marks = winLoss([3, -1, 0, null, 2], 0);
    expect(marks).toEqual(['up', 'down', 'even', 'none', 'up']);
    expect(winLossCounts(marks)).toEqual({ up: 2, down: 1, total: 4 });
  });
});

describe('validZone (VIZ-7 perf)', () => {
  it('checks a zone once, then answers from memory (a year calendar asks ~730 times)', () => {
    const spy = vi.spyOn(Intl, 'DateTimeFormat');
    try {
      for (let i = 0; i < 50; i++) {
        expect(validZone('America/Sao_Paulo')).toBe('America/Sao_Paulo');
        expect(validZone('Not/A_Zone')).toBe('UTC');
      }
      expect(spy.mock.calls.length).toBeLessThanOrEqual(2);
    } finally {
      spy.mockRestore();
    }
  });
});
