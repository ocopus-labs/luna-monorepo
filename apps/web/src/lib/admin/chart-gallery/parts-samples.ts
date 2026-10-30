import { cellMoneyText } from '@ocopus/ui';
import type { FunnelStep, PartDatum, RoseDatum, TreemapItem } from '@ocopus/ui/charts';

/**
 * Sample data for the gallery's part-of-whole and radial families (VIZ-3),
 * adapted from *Charts/Part of whole* and *Charts/Radial and KPI*.
 */

export const INR = { kind: 'money', currency: 'INR' } as const;
export const COUNT = { kind: 'count' } as const;
export const rs = (v: number) => cellMoneyText(v, 'INR')?.short ?? '';

const part = (id: string, label: string, value: number): PartDatum => ({
  id,
  label,
  value,
  display: rs(value),
});

export const PAYMENTS: PartDatum[] = [
  { ...part('upi', 'UPI', 52_340), tone: 1 },
  { ...part('card', 'Card', 31_860), tone: 3 },
  { ...part('cash', 'Cash', 18_420), tone: 5 },
  { ...part('wallet', 'Wallets', 4_210), tone: 2 },
  { ...part('credit', 'On account', 1_960), tone: 7 },
];

const CATEGORY_NAMES = [
  'Biryani',
  'Starters',
  'Tandoor',
  'Curries',
  'Breads',
  'Beverages',
  'Desserts',
  'Rice',
  'Soups',
  'Salads',
  'Chaat',
  'Rolls',
  'Thali',
  'Combos',
];
/** 14 categories: the donut keeps 6 and folds the rest into "Other". */
export const CATEGORIES: PartDatum[] = CATEGORY_NAMES.map((n, i) =>
  part(`c${i}`, n, Math.round(64_000 / (1 + i * 0.85))),
);

const orders = (id: string, label: string, value: number, tone: PartDatum['tone']): PartDatum => ({
  id,
  label,
  value,
  display: `${value} orders`,
  tone,
});
export const SOURCES: PartDatum[] = [
  orders('pos', 'Counter (POS)', 412, 1),
  orders('qr', 'Table QR', 268, 3),
  orders('web', 'Online ordering', 141, 5),
  orders('agg', 'Aggregators', 96, 2),
];

export const SETTLED: PartDatum[] = [
  { ...part('paid', 'Paid', 1_84_200), tone: 1 },
  { ...part('due', 'Due on account (pending)', 38_600), tone: 1, pending: true },
  { ...part('upi', 'UPI to verify (pending)', 9_400), tone: 2, pending: true },
];

const guests = (id: string, label: string, value: number): FunnelStep => ({
  id,
  label,
  value,
  display: `${value.toLocaleString('en-IN')} guests`,
});
export const FUNNEL: FunnelStep[] = [
  guests('view', 'Opened the menu', 4_820),
  guests('item', 'Opened a dish', 2_930),
  guests('cart', 'Added to cart', 1_412),
  guests('check', 'Reached checkout', 806),
  guests('paid', 'Paid', 611),
];

type Leaf = [id: string, label: string, value: number];
const group = (
  id: string,
  label: string,
  tone: TreemapItem['tone'],
  leaves: Leaf[],
): TreemapItem => ({
  id,
  label,
  tone,
  children: leaves.map(([lid, l, v]) => ({ id: lid, label: l, value: v, display: rs(v) })),
});

export const STOCK: TreemapItem[] = [
  group('dairy', 'Dairy', 1, [
    ['paneer', 'Paneer', 84_200],
    ['cream', 'Fresh cream', 41_300],
    ['butter', 'Butter', 36_900],
    ['ghee', 'Ghee', 29_400],
    ['curd', 'Curd', 6_200],
  ]),
  group('meat', 'Meat and seafood', 3, [
    ['chicken', 'Chicken (curry cut)', 1_12_400],
    ['mutton', 'Mutton', 96_800],
    ['prawns', 'Prawns', 38_200],
    ['fish', 'Surmai', 22_600],
  ]),
  group('dry', 'Dry store', 5, [
    ['rice', 'Basmati rice', 72_500],
    ['oil', 'Cooking oil', 44_100],
    ['spice', 'Whole spices', 26_700],
    ['atta', 'Atta', 18_300],
    ['dal', 'Dal', 12_900],
  ]),
  group('veg', 'Vegetables', 2, [
    ['onion', 'Onion', 14_800],
    ['tomato', 'Tomato', 9_600],
    ['potato', 'Potato', 6_100],
  ]),
  group('bev', 'Beverages', 7, [
    ['soda', 'Soft drinks', 21_400],
    ['water', 'Packaged water', 7_800],
  ]),
];

export const SALES_TREE: TreemapItem[] = [
  group('main', 'Mains', 1, [
    ['bc', 'Butter chicken', 62_400],
    ['dm', 'Dal makhani', 38_100],
    ['mk', 'Malai kofta', 22_300],
    ['rj', 'Rogan josh', 19_800],
  ]),
  group('bir', 'Biryani', 3, [
    ['cb', 'Chicken biryani', 71_200],
    ['vb', 'Veg biryani', 24_600],
    ['mb', 'Mutton biryani', 18_900],
  ]),
  group('start', 'Starters', 5, [
    ['pt', 'Paneer tikka', 34_800],
    ['ct', 'Chicken tikka', 29_100],
    ['hb', 'Hara bhara kebab', 8_400],
  ]),
  group('bread', 'Breads', 2, [
    ['gn', 'Garlic naan', 21_600],
    ['tr', 'Tandoori roti', 9_200],
    ['lp', 'Laccha paratha', 6_800],
  ]),
  group('drinks', 'Beverages', 7, [
    ['ls', 'Fresh lime soda', 12_400],
    ['la', 'Sweet lassi', 7_900],
  ]),
];

export const HOURS: RoseDatum[] = Array.from({ length: 24 }, (_, h) => {
  const lunch = Math.exp(-((h - 13) ** 2) / 3);
  const dinner = Math.exp(-((h - 20.5) ** 2) / 3.5);
  const v = h >= 2 && h <= 6 ? 0 : Math.round(4 + 52 * lunch + 74 * dinner);
  return {
    id: `h${h}`,
    label: String(h),
    longLabel: `${h}:00 to ${h + 1}:00`,
    value: v,
    display: `${v} orders`,
  };
});
