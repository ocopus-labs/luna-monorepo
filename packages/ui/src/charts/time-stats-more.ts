/**
 * More literal story data for *Charts/Time and stats* (VIZ-5): calendars,
 * schedules, rankings over time, multivariate and stats charts. Every
 * instant is built from the outlet's wall clock in its own timezone
 * (`zonedInstant`), never the browser's; deterministic, so the visual
 * baselines never move.
 */
import type { BoxGroup } from './options/boxplot';
import type { CalendarDay } from './options/calendar';
import type { CandleDatum } from './options/candlestick';
import type { GanttKind, GanttLane, GanttTask } from './options/gantt';
import type { ParallelAxis, ParallelGroup, ParallelItem } from './options/parallel';
import type { PictorialDatum } from './options/pictorial';
import type { TimelineFrame } from './options/timeline';
import { dayKey, dayNumber, weekday, zonedInstant } from './options/time';
import { aed, noise, rs } from './time-stats-data';

/** 14:00 IST on Thu 29 Oct 2026 (08:30 UTC): "now" for every time story. */
export const NOW = Date.UTC(2026, 9, 29, 8, 30);
/** 03:00 UTC on 29 Oct: still Wed 28 Oct in New York, already Thu 29 Oct in Mumbai. */
export const NOW_EARLY = Date.UTC(2026, 9, 29, 3, 0);

// --- CalendarHeatmap: sales by business day ---------------------------------

const day0 = dayNumber('2026-01-01') ?? 0;
const holi = dayNumber('2026-03-04');
const festiveFrom = dayNumber('2026-10-11') ?? 0;
const festiveTo = dayNumber('2026-10-20') ?? 0;

/** A year of a restaurant's net sales: weekends busier, Navratri peak, Holi closed. */
export const YEAR_DAYS: CalendarDay[] = Array.from({ length: 365 }, (_, i) => {
  const n = day0 + i;
  const wd = weekday(n);
  const weekend = wd === 0 || wd === 6 ? 1.45 : wd === 5 ? 1.2 : 1;
  const festive = n >= festiveFrom && n <= festiveTo ? 1.6 : 1;
  const season = 1 + 0.18 * Math.sin((i / 365) * Math.PI * 2 - 1.2);
  const v = Math.round(38_000 * weekend * festive * season * (0.8 + noise(i) * 0.4));
  if (n === holi) return { date: dayKey(n), value: null, display: '', closed: true };
  return { date: dayKey(n), value: v, display: rs(v), short: `₹${Math.round(v / 1000)}K` };
});

/** October only (the store dashboard): a closed Monday and a day without figures. */
export const OCTOBER_DAYS: CalendarDay[] = YEAR_DAYS.filter((d) => d.date.startsWith('2026-10'))
  .map((d) => (d.date === '2026-10-05' ? { ...d, value: null, display: '', closed: true } : d))
  .filter((d) => d.date !== '2026-10-14');

/** A Dubai outlet in AED, with a day below zero and a key that isn't a day. */
export const DUBAI_DAYS: CalendarDay[] = [
  ...YEAR_DAYS.filter((d) => d.date >= '2026-08-01' && d.date <= '2026-10-31').map((d) => {
    if (d.value === null) return d;
    const v = d.date === '2026-09-12' ? -340 : Math.round(d.value / 22);
    return { ...d, value: v, display: aed(v), short: aed(v) };
  }),
  { date: '2026-09-31', value: 1200, display: aed(1200) },
];

// --- GanttChart --------------------------------------------------------------

const IST = 'Asia/Kolkata';
/** An instant from the outlet's wall clock on a day of October 2026. */
export const at = (day: number, h: number, m = 0, tz = IST) =>
  zonedInstant(Date.UTC(2026, 9, day, h, m), tz);

export const CHAIRS: GanttLane[] = [
  { id: 'c1', label: 'Chair 1 · Asha' },
  { id: 'c2', label: 'Chair 2 · Ravi' },
  { id: 'c3', label: 'Chair 3 · Meena' },
  { id: 'spa', label: 'Spa room', longLabel: 'Spa room (upstairs)' },
];
export const SALON_KINDS: GanttKind[] = [
  { key: 'hair', label: 'Hair', tone: 3 },
  { key: 'colour', label: 'Colour', tone: 4 },
  { key: 'spa', label: 'Spa', tone: 5 },
  { key: 'break', label: 'Break', tone: 8 },
];

/** A booking or shift on Thu 29 Oct: id, lane, name, kind, "10:00", "10:45". */
type Row = readonly [string, string, string, string, string, string];

/** The instant of an "HH:MM" on a day of October 2026 in a zone. */
function clock(day: number, hhmm: string, tz = IST) {
  const [h, m] = hhmm.split(':').map(Number);
  return at(day, h ?? 0, m ?? 0, tz);
}

function booking(row: Row, extra: Partial<GanttTask> = {}): GanttTask {
  const [id, lane, label, kind, from, to] = row;
  return { id, lane, label, kind, start: clock(29, from), end: clock(29, to), ...extra };
}

export const APPOINTMENTS: GanttTask[] = [
  booking(['a1', 'c1', 'Haircut, Priya', 'hair', '10:00', '10:45']),
  booking(['a2', 'c1', 'Global colour, Neha', 'colour', '11:00', '13:30'], {
    detail: '₹4,800 · advance paid',
  }),
  booking(['a3', 'c1', 'Lunch', 'break', '13:30', '14:00']),
  booking(['a4', 'c1', 'Trim', 'hair', '14:00', '14:20']),
  booking(['a5', 'c1', 'Blow-dry, Ira', 'hair', '14:20', '15:00']),
  booking(['a6', 'c2', 'Beard, Karan', 'hair', '10:30', '11:00']),
  booking(['a7', 'c2', 'Haircut, Dev', 'hair', '11:00', '11:40']),
  booking(['a8', 'c2', 'Highlights, Sana', 'colour', '12:00', '14:30'], { pending: true }),
  booking(['a9', 'c2', 'Haircut, Om', 'hair', '12:30', '13:10']),
  booking(['a10', 'c3', 'Keratin, Fatima', 'colour', '10:00', '13:00']),
  booking(['a11', 'c3', 'Kids cut', 'hair', '15:00', '15:25'], { pending: true }),
  booking(['a12', 'spa', 'Head massage', 'spa', '11:30', '12:15']),
  booking(['a13', 'spa', 'Pedicure, Lata', 'spa', '16:00', '17:00']),
];

export const STAFF: GanttLane[] = [
  { id: 's1', label: 'Arjun (Captain)' },
  { id: 's2', label: 'Fatima (Server)' },
  { id: 's3', label: 'Joseph (Server)' },
  { id: 's4', label: 'Lakshmi (Cashier)' },
  { id: 's5', label: 'Rahul (Kitchen)' },
  { id: 's6', label: 'Suresh (Kitchen)' },
];
export const SHIFT_KINDS: GanttKind[] = [
  { key: 'shift', label: 'Shift', tone: 3 },
  { key: 'break', label: 'Break', tone: 8 },
];

export const SHIFTS: GanttTask[] = [
  booking(['h1', 's1', 'Lunch', 'shift', '11:00', '15:00']),
  booking(['h2', 's1', 'Break', 'break', '15:00', '15:30']),
  booking(['h3', 's1', 'Dinner', 'shift', '18:00', '23:30']),
  booking(['h4', 's2', 'Split, first half', 'shift', '11:00', '19:00']),
  booking(['h5', 's3', 'Dinner', 'shift', '17:00', '23:30']),
  booking(['h6', 's4', 'Day', 'shift', '10:30', '18:30']),
  booking(['h7', 's4', 'Cover, not confirmed', 'shift', '18:30', '23:30'], { pending: true }),
  booking(['h8', 's5', 'Prep and lunch', 'shift', '09:00', '17:00']),
  booking(['h9', 's6', 'Dinner line', 'shift', '16:00', '23:59']),
];

/** A tailor's alterations across a London week that crosses the DST change (25 Oct). */
export const LONDON = 'Europe/London';
export const TAILORS: GanttLane[] = [
  { id: 't1', label: 'Imran' },
  { id: 't2', label: 'Grace' },
];

/** An alteration: id, tailor, name, then "23 10:00" and "24 16:00" (day of October, London clock). */
type Job = readonly [string, string, string, string, string];

function job(row: Job, extra: Partial<GanttTask> = {}): GanttTask {
  const [id, lane, label, from, to] = row;
  const when = (s: string) => {
    const [day, hhmm] = s.split(' ');
    return clock(Number(day), hhmm ?? '00:00', LONDON);
  };
  return { id, lane, label, kind: 'alt', start: when(from), end: when(to), ...extra };
}

export const ALTERATIONS: GanttTask[] = [
  job(['x1', 't1', 'Sherwani hem, order 1182', '23 10:00', '24 16:00']),
  job(['x2', 't1', 'Lehenga fitting', '25 11:00', '26 13:00']),
  job(['x3', 't1', 'Blazer sleeves', '27 09:00', '27 17:00'], { pending: true }),
  job(['x4', 't2', 'Saree blouse, order 1190', '23 12:00', '25 18:00']),
  job(['x5', 't2', 'Trouser taper', '26 09:30', '26 12:00']),
  job(['x6', 't2', 'Dates the wrong way round', '27 12:00', '27 09:00']),
  job(['x7', 't9', 'Kurta (no tailor set)', '27 12:00', '27 15:00']),
];

// --- TimelineChart: top dishes month by month -------------------------------

const DISHES = [
  'Butter chicken',
  'Paneer tikka',
  'Dal makhani',
  'Chicken biryani',
  'Masala dosa',
  'Chole bhature',
  'Veg biryani',
  'Malai kofta',
  'Mutton rogan josh',
  'Gulab jamun',
  'Kesar phirni (festive special)',
];
const MONTH_NAMES = ['Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct'];

function dishTrend(d: number, f: number): number {
  if (d === 10) return f >= 5 ? 3.2 : 0.2;
  if (d === 4) return 1 + f * 0.12;
  return 1 - d * 0.06;
}

export const DISH_FRAMES: TimelineFrame[] = MONTH_NAMES.map((mo, f) => ({
  id: mo,
  label: mo,
  longLabel: `${mo} 2026`,
  items: DISHES.map((name, d) => {
    const v = Math.round(420 * dishTrend(d, f) * (0.75 + noise(f * 13 + d) * 0.5));
    return { id: `d${d}`, label: name, value: v, display: `${v} sold` };
  }),
}));

// --- ParallelChart / ScatterMatrix: outlets and styles ----------------------

export const OUTLET_AXES: ParallelAxis[] = [
  { key: 'sales', label: 'Net sales', scale: { kind: 'money', currency: 'INR' } },
  { key: 'bill', label: 'Average bill', scale: { kind: 'money', currency: 'INR' } },
  { key: 'covers', label: 'Covers a day', scale: { kind: 'count' } },
  { key: 'food', label: 'Food cost (lower is better)', scale: { kind: 'percent' }, invert: true },
  { key: 'rating', label: 'Guest rating', scale: { kind: 'number', format: (v) => v.toFixed(1) } },
];
export const FORMATS: ParallelGroup[] = [
  { key: 'mall', label: 'Mall', tone: 3 },
  { key: 'street', label: 'High street', tone: 5 },
  { key: 'airport', label: 'Airport', tone: 7 },
];
const OUTLET_NAMES = [
  ['Andheri West', 'street'],
  ['Bandra Linking Road', 'street'],
  ['Thane Viviana Mall', 'mall'],
  ['Powai Hiranandani', 'street'],
  ['Lower Parel Palladium', 'mall'],
  ['Navi Mumbai Vashi', 'mall'],
  ['T2 Departures', 'airport'],
  ['T1 Food court', 'airport'],
  ['Borivali', 'street'],
  ['Malad Infiniti Mall', 'mall'],
] as const;

export const OUTLET_ITEMS: ParallelItem[] = OUTLET_NAMES.map(([name, group], i) => {
  const air = group === 'airport';
  const sales = Math.round(900_000 + noise(i) * 1_400_000 + (air ? 600_000 : 0));
  const bill = Math.round(420 + noise(i + 40) * 380 + (air ? 260 : 0));
  const covers = Math.round(sales / bill / 30);
  const food = Math.round((28 + noise(i + 80) * 9) * 10) / 10;
  const rating = Math.round((3.6 + noise(i + 120) * 1.2) * 10) / 10;
  return {
    id: `o${i}`,
    label: name,
    group,
    values: { sales, bill, covers, food, rating },
    display: {
      sales: rs(sales),
      bill: rs(bill),
      covers: `${covers}`,
      food: `${food}%`,
      rating: rating.toFixed(1),
    },
  };
});

/** One outlet without a rating yet (just opened). */
export const OUTLET_ITEMS_GAP: ParallelItem[] = [
  ...OUTLET_ITEMS,
  {
    id: 'onew',
    label: 'Ghatkopar (opened 20 Oct)',
    group: 'street',
    values: { sales: 210_000, bill: 510, covers: 41, food: 33, rating: null },
    display: { sales: rs(210_000), bill: rs(510), covers: '41', food: '33%', rating: '' },
  },
];

export const STYLE_AXES: ParallelAxis[] = [
  { key: 'price', label: 'Price', scale: { kind: 'money', currency: 'INR' } },
  { key: 'margin', label: 'Margin', scale: { kind: 'percent' } },
  { key: 'sell', label: 'Sell-through', scale: { kind: 'percent' } },
  { key: 'returns', label: 'Returns', scale: { kind: 'percent' } },
];
export const CATEGORIES: ParallelGroup[] = [
  { key: 'kurta', label: 'Kurtas', tone: 3 },
  { key: 'saree', label: 'Sarees', tone: 4 },
  { key: 'western', label: 'Western', tone: 5 },
];
const KINDS = ['kurta', 'saree', 'western'] as const;
const KIND_NAME = { kurta: 'Kurta', saree: 'Saree', western: 'Top' } as const;

export const STYLE_ITEMS: ParallelItem[] = Array.from({ length: 36 }, (_, i) => {
  const group = KINDS[i % 3] ?? 'kurta';
  const price = Math.round((group === 'saree' ? 2400 : 900) + noise(i) * 3200);
  const margin = Math.round(30 + noise(i + 7) * 30 - price / 400);
  const sell = Math.round(Math.min(98, 35 + (60 - price / 120) * (0.5 + noise(i + 3))));
  const returns = Math.round(2 + noise(i + 11) * 10 + (group === 'western' ? 4 : 0));
  return {
    id: `st${i}`,
    label: `${KIND_NAME[group]} ${1000 + i}`,
    group,
    values: { price, margin, sell, returns },
    display: { price: rs(price), margin: `${margin}%`, sell: `${sell}%`, returns: `${returns}%` },
  };
});

// --- BoxPlot: bill size spread ----------------------------------------------

/** Bills as a long-tailed spread around a typical bill, plus a few party bills. */
function bills(seed: number, typical: number, n: number, parties: number): number[] {
  const out = Array.from({ length: n }, (_, i) =>
    Math.round(typical * Math.exp((noise(seed * 1000 + i) - 0.5) * 1.1)),
  );
  for (let p = 0; p < parties; p++) out.push(Math.round(typical * (4 + noise(seed + p) * 5)));
  return out;
}

export const BILL_GROUPS: BoxGroup[] = [
  { id: 'b1', label: 'Andheri West', samples: bills(1, 640, 180, 3) },
  { id: 'b2', label: 'Bandra Linking Road', samples: bills(2, 880, 160, 5) },
  { id: 'b3', label: 'Thane Viviana Mall', samples: bills(3, 520, 220, 1) },
  { id: 'b4', label: 'T2 Departures', samples: bills(4, 1_150, 140, 0) },
  { id: 'b5', label: 'Powai Hiranandani', samples: bills(5, 700, 90, 2) },
];
export const WEEKDAY_GROUPS: BoxGroup[] = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(
  (d, i) => ({ id: d, label: d, samples: bills(10 + i, i >= 5 ? 820 : 600, 120, i === 5 ? 6 : 1) }),
);
/** The server's own five figures (AED), and a group without bills. */
export const DUBAI_GROUPS: BoxGroup[] = [
  {
    id: 'd1',
    label: 'Dine-in at the Dubai Marina flagship',
    stats: { min: 45, q1: 120, median: 185, q3: 260, max: 470, outliers: [880, 1240], count: 412 },
  },
  {
    id: 'd2',
    label: 'Delivery partners (Talabat, Deliveroo)',
    stats: { min: 30, q1: 64, median: 92, q3: 130, max: 228, outliers: [], count: 980 },
  },
  { id: 'd3', label: 'Private dining', samples: [] },
];

// --- Candlestick: tomato purchase price per kg, by week ----------------------

const weekLabel = (n: number) =>
  new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short' }).format(
    n * 86_400_000,
  );

export const TOMATO_WEEKS: CandleDatum[] = Array.from({ length: 16 }, (_, w) => {
  const base = 28 + w * 2.2 + Math.sin(w / 2) * 6;
  const open = Math.round(base + (noise(w) - 0.5) * 6);
  const close = Math.round(base + (noise(w + 50) - 0.45) * 8);
  const low = Math.min(open, close) - Math.round(noise(w + 9) * 5);
  const high = Math.max(open, close) + Math.round(noise(w + 19) * 7);
  const n = day0 + 182 + w * 7;
  return {
    id: dayKey(n),
    label: weekLabel(n),
    longLabel: `Week of ${weekLabel(n)}`,
    open,
    close,
    low,
    high,
    display: { open: rs(open), close: rs(close), low: rs(low), high: rs(high) },
  };
});

/** A week whose low is above its high, and one without a closing price. */
export const TOMATO_GAP: CandleDatum[] = TOMATO_WEEKS.map((d, i) => {
  if (i === 6) return { ...d, low: (d.high ?? 0) + 5 };
  if (i === 9) return { ...d, close: null };
  return d;
});

// --- PictorialBar ------------------------------------------------------------

export const FLOOR_STAFF: PictorialDatum[] = [
  { id: 'h11', label: '11:00–13:00', value: 4, target: 5, display: '4 of 5' },
  { id: 'h13', label: '13:00–15:00', value: 7, target: 7, display: '7 of 7' },
  { id: 'h15', label: '15:00–18:00', value: 3, target: 3, display: '3 of 3' },
  { id: 'h18', label: '18:00–20:00', value: 6, target: 8, display: '6 of 8' },
  { id: 'h20', label: '20:00–23:00', value: 8, target: 10, display: '8 of 10' },
];
export const COVERS_BY_TABLE: PictorialDatum[] = [
  { id: 't2', label: 'Tables for 2', value: 140, display: '140 covers' },
  { id: 't4', label: 'Tables for 4', value: 265, display: '265 covers' },
  { id: 't6', label: 'Tables for 6', value: 96, display: '96 covers' },
  {
    id: 'tb',
    label: 'Banquet (private dining room, first floor)',
    value: 45,
    display: '45 covers',
  },
  { id: 'tx', label: 'Bar counter', value: Number.NaN, display: '' },
];
