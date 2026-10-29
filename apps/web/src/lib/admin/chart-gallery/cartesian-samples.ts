import { cellMoneyText } from '@ocopus/ui';
import type {
  ChartSeries,
  RangeDatum,
  ScatterGroup,
  ScatterPoint,
  SeriesDatum,
  WaterfallStep,
} from '@ocopus/ui/charts';

/**
 * Sample data for the gallery's cartesian family (VIZ-2), adapted from
 * *Charts/Cartesian*. Literal and deterministic: a three-outlet Mumbai chain.
 */

export const INR = { kind: 'money', currency: 'INR' } as const;
export const COUNT = { kind: 'count' } as const;
export const MINUTES = { kind: 'number', format: (v: number) => `${v} min` } as const;
export const rs = (v: number) => cellMoneyText(v, 'INR')?.short ?? '';
const signed = (v: number) => `${v < 0 ? '−' : '+'}${rs(Math.abs(v))}`;

const wobble = (i: number, k = 1) => Math.sin(i * 1.7 + k) * 0.5 + Math.cos(i * 0.6 * k) * 0.5;

function day(i: number) {
  const d = new Date(Date.UTC(2026, 9, 1 + i));
  const opts = { day: 'numeric', month: 'short', timeZone: 'UTC' } as const;
  return {
    label: d.toLocaleDateString('en-IN', opts),
    long: d.toLocaleDateString('en-IN', { ...opts, weekday: 'short' }),
    weekend: [0, 6].includes(d.getUTCDay()),
  };
}

interface SeriesBase {
  key: string;
  base: number;
}

function salesDays(n: number, keys: SeriesBase[], forecastFrom = n): SeriesDatum[] {
  return Array.from({ length: n }, (_, i) => {
    const d = day(i);
    const values: Record<string, number> = {};
    const display: Record<string, string> = {};
    keys.forEach(({ key, base }, k) => {
      const v = Math.round(base * (d.weekend ? 1.35 : 1) * (1 + 0.18 * wobble(i, k + 1)));
      values[key] = v;
      display[key] = rs(v);
    });
    return {
      id: `d${i}`,
      label: d.label,
      longLabel: d.long,
      values,
      display,
      forecast: i >= forecastFrom,
    };
  });
}

export const OUTLETS: ChartSeries[] = [
  { key: 'andheri', label: 'Andheri', tone: 1 },
  { key: 'bandra', label: 'Bandra', tone: 2 },
  { key: 'powai', label: 'Powai', tone: 3 },
];
export const OUTLET_DAYS = salesDays(14, [
  { key: 'andheri', base: 48000 },
  { key: 'bandra', base: 36000 },
  { key: 'powai', base: 21000 },
]);

export const COVERS: SeriesDatum[] = Array.from({ length: 13 }, (_, i) => {
  const h = i + 11;
  const v = h >= 12 && h <= 14 ? 38 + i * 2 : h >= 19 && h <= 22 ? 52 - (h - 19) * 4 : 14 + i;
  return {
    id: `h${h}`,
    label: `${h}:00`,
    longLabel: `${h}:00 to ${h + 1}:00`,
    values: { covers: v },
    display: { covers: `${v} covers` },
    forecast: h >= 21,
  };
});

export const CHANNELS: ChartSeries[] = [
  { key: 'dine', label: 'Dine-in', tone: 1 },
  { key: 'take', label: 'Takeaway', tone: 5 },
  { key: 'online', label: 'Online', tone: 3 },
];
export const CHANNEL_DAYS = salesDays(
  14,
  [
    { key: 'dine', base: 42000 },
    { key: 'take', base: 9000 },
    { key: 'online', base: 17000 },
  ],
  11,
);

export const MODES: ChartSeries[] = [
  { key: 'upi', label: 'UPI', tone: 1 },
  { key: 'card', label: 'Card', tone: 3 },
  { key: 'cash', label: 'Cash', tone: 5 },
];
export const MODE_WEEKS: SeriesDatum[] = [
  'W36',
  'W37',
  'W38',
  'W39',
  'W40',
  'W41',
  'W42',
  'W43',
].map((w, i) => {
  const upi = 5_20_000 + i * 24_000;
  const card = 2_60_000 - i * 6_000;
  const cash = 1_90_000 - i * 11_000;
  return {
    id: w,
    label: w,
    longLabel: `Week ${w.slice(1)}`,
    values: { upi, card, cash },
    display: { upi: rs(upi), card: rs(card), cash: rs(cash) },
  };
});

export const NET_DAYS: SeriesDatum[] = salesDays(21, [{ key: 'net', base: 52000 }]).map(
  (d, i, all) => {
    const window = all.slice(Math.max(0, i - 6), i + 1);
    let sum = 0;
    for (const w of window) sum += w.values.net ?? 0;
    const avg = Math.round(sum / window.length);
    return { ...d, values: { ...d.values, avg }, display: { ...d.display, avg: rs(avg) } };
  },
);

const DISH_ROWS: [string, number, number, string][] = [
  ['Paneer tikka', 320, 41, 'grill'],
  ['Chicken 65', 290, 88, 'grill'],
  ['Tandoori roti', 40, 310, 'bread'],
  ['Butter naan', 60, 266, 'bread'],
  ['Dal makhani', 260, 112, 'curry'],
  ['Butter chicken', 380, 140, 'curry'],
  ['Malai kofta', 300, 36, 'curry'],
  ['Mutton seekh', 420, 22, 'grill'],
  ['Garlic naan', 80, 190, 'bread'],
  ['Palak paneer', 280, 64, 'curry'],
  ['Fish tikka', 460, 18, 'grill'],
  ['Laccha paratha', 70, 120, 'bread'],
];
export const DISHES: ScatterPoint[] = DISH_ROWS.map(([label, price, sold, group], i) => ({
  id: `dish${i}`,
  label,
  x: price,
  y: sold,
  size: price * sold,
  group,
  display: { x: rs(price), y: `${sold} sold`, size: rs(price * sold) },
}));
export const DISH_GROUPS: ScatterGroup[] = [
  { key: 'grill', label: 'Tandoor', tone: 1 },
  { key: 'curry', label: 'Curries', tone: 3 },
  { key: 'bread', label: 'Breads', tone: 5 },
];

type StepRow = readonly [
  id: string,
  label: string,
  value: number,
  running: number,
  pending?: boolean,
];
const step = ([id, label, value, running, pending]: StepRow): WaterfallStep => ({
  id,
  label,
  value,
  display: signed(value),
  runningDisplay: rs(running),
  ...(pending ? { pending } : {}),
});
export const GROSS_TO_NET: WaterfallStep[] = [
  { id: 'gross', label: 'Gross', value: 18_42_000, total: true, display: rs(18_42_000) },
  step(['disc', 'Discounts', -1_12_400, 17_29_600]),
  step(['comp', 'Comps', -38_200, 16_91_400]),
  step(['refund', 'Refunds', -21_900, 16_69_500]),
  step(['svc', 'Service charge', 84_300, 17_53_800]),
  step(['tips', 'Tips', 26_100, 17_79_900, true]),
  { id: 'net', label: 'Net', value: 17_79_900, total: true, display: rs(17_79_900) },
];

export const BILL_RANGE: RangeDatum[] = Array.from({ length: 14 }, (_, i) => {
  const d = day(i);
  const low = Math.round(90 + 40 * wobble(i));
  const high = Math.round((d.weekend ? 4200 : 2600) * (1 + 0.15 * wobble(i, 2)));
  const mid = Math.round((d.weekend ? 640 : 480) * (1 + 0.1 * wobble(i, 3)));
  return {
    id: `r${i}`,
    label: d.label,
    longLabel: d.long,
    low,
    high,
    mid,
    display: { low: rs(low), high: rs(high), mid: rs(mid) },
  };
});

const STATION_ROWS: [string, number, number, number][] = [
  ['Tandoor', 6, 21, 11],
  ['Curries', 4, 16, 8],
  ['Chinese', 5, 19, 9],
  ['Desserts', 2, 7, 3],
  ['Bar', 1, 9, 4],
];
export const STATIONS: RangeDatum[] = STATION_ROWS.map(([label, low, high, mid]) => ({
  id: label,
  label,
  low,
  high,
  mid,
  display: { low: `${low} min`, high: `${high} min`, mid: `${mid} min` },
}));

const single = (key: string, rows: [string, number][], fmt: (v: number) => string): SeriesDatum[] =>
  rows.map(([label, v]) => ({
    id: label,
    label,
    values: { [key]: v },
    display: { [key]: fmt(v) },
  }));

export const TOP_DISHES = single(
  'sales',
  [
    ['Butter chicken', 53_200],
    ['Paneer tikka', 41_800],
    ['Dal makhani', 29_100],
    ['Chicken biryani', 26_400],
    ['Garlic naan', 15_200],
    ['Masala chai', 9_600],
  ],
  rs,
);

export const VARIANCE = single(
  'kg',
  [
    ['Basmati rice', 4.2],
    ['Paneer', -2.8],
    ['Chicken', -6.5],
    ['Onion', 1.4],
    ['Cream', -1.1],
    ['Ghee', 0.6],
  ],
  (v) => `${v > 0 ? '+' : '−'}${Math.abs(v)} kg`,
);
export const KG = {
  kind: 'number',
  format: (v: number) => `${v < 0 ? '−' : ''}${Math.abs(v)} kg`,
} as const;
