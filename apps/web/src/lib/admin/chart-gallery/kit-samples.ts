import { cellMoneyText } from '@ocopus/ui';
import type {
  BarListItem,
  ComparisonDatum,
  HeatmapAxisItem,
  HeatmapCell,
  StackedSegment,
  TrendDatum,
} from '@ocopus/ui/charts';

/**
 * Sample data for the gallery's dashboard kit (VIZ-1), adapted from
 * *Analytics/Chart kit*: one restaurant's trading day and week.
 */

const rs = (v: number) => cellMoneyText(v, 'INR')?.short ?? '';
const hh = (h: number) => String(h).padStart(2, '0');
export const thousands = (v: number) => `₹${Math.round(v / 1000)}k`;

const NET = [41000, 38000, 45000, 50000, 43000, 48000, 21000];
const PREV = [39000, 40000, 42000, 47000, 45000, 44000, 46000];
export const TREND: TrendDatum[] = [4, 5, 6, 7, 8, 9, 10].map((d, i) => ({
  id: `d${d}`,
  label: `${d} Oct`,
  value: NET[i] ?? 0,
  ghost: PREV[i] ?? 0,
  display: { value: rs(NET[i] ?? 0), ghost: rs(PREV[i] ?? 0) },
}));

const TODAY = [3, 6, 9, 18, 22, 11, 0];
const LAST = [4, 5, 11, 15, 25, 19, 9];
export const HOUR_ORDERS: ComparisonDatum[] = [9, 10, 11, 12, 13, 14, 15].map((h, i) => ({
  id: `h-${h}`,
  label: `${hh(h)}:00`,
  value: TODAY[i] ?? 0,
  ghost: LAST[i] ?? 0,
  pending: h === 14,
  display: { value: `${TODAY[i]} orders`, ghost: `${LAST[i]} orders` },
}));

const ITEMS: [string, number, string][] = [
  ['Butter chicken', 53_200, '142 sold'],
  ['Paneer tikka', 41_800, '131 sold'],
  ['Dal makhani', 29_100, '112 sold'],
  ['Chicken biryani', 26_400, '88 sold'],
  ['Garlic naan', 15_200, '254 sold'],
];
export const ITEMS_TOTAL = 1_92_400;
export const TOP_ITEMS: BarListItem[] = ITEMS.map(([label, value, hint], i) => ({
  id: `i${i}`,
  label,
  value,
  display: rs(value),
  hint,
  tone: 1,
}));

export const PAYMENT_TOTAL = 48_250;
export const PAYMENT_MIX: StackedSegment[] = [
  { id: 'upi', label: 'UPI', value: 23_160, display: rs(23_160), tone: 1 },
  { id: 'card', label: 'Card', value: 13_990, display: rs(13_990), tone: 3 },
  { id: 'cash', label: 'Cash', value: 9_750, display: rs(9_750), tone: 5 },
  { id: 'due', label: 'Awaiting', value: 1_350, display: rs(1_350), tone: 2, pending: true },
];

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const HEAT_HOURS = Array.from({ length: 14 }, (_, i) => i + 9);
const shape = (h: number) =>
  h >= 12 && h <= 14 ? 3 : h >= 19 && h <= 21 ? 4 : h === 9 || h === 22 ? 0.5 : 1;

export const HEAT_ROWS: HeatmapAxisItem[] = DAYS.map((d, i) => ({
  id: d,
  label: d,
  longLabel: LONG[i],
}));
export const HEAT_COLUMNS: HeatmapAxisItem[] = HEAT_HOURS.map((h) => ({
  id: `h-${h}`,
  label: hh(h),
  longLabel: `${hh(h)}:00`,
}));
export const HEAT_CELLS: HeatmapCell[][] = DAYS.map((_, d) =>
  HEAT_HOURS.map((h) => {
    const n = Math.round(shape(h) * (d >= 4 ? 2.2 : 1.3) * (1 + ((d * 7 + h) % 3) / 4));
    return { value: n, display: `${n} ${n === 1 ? 'order' : 'orders'}` };
  }),
);

export const SPARK = [31, 28, 40, 36, 44, 39, 52, 47, 41, 38, 45, 50, 43, 48];
