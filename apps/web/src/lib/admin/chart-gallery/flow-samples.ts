/**
 * Literal data for the gallery's flow family, from the VIZ-4 stories
 * (`packages/ui/src/charts/Flow.stories.svelte`): deterministic, callers'
 * strings preformatted.
 */
import { cellMoneyText } from '@ocopus/ui';
import type {
  ChartSeries,
  FlowLink,
  FlowNode,
  NetworkGroup,
  NetworkNode,
  SeriesDatum,
  TreeDatum,
} from '@ocopus/ui/charts';

const rs = (v: number) => cellMoneyText(v, 'INR')?.short ?? '';
/** A link as a row: from, to, figure, and whether it is still pending. */
type LinkRow = readonly [source: string, target: string, value: number, pending?: boolean];
const links = (rows: readonly LinkRow[], fmt: (v: number) => string = rs): FlowLink[] =>
  rows.map(([source, target, value, pending]) => ({
    source,
    target,
    value,
    display: fmt(value),
    ...(pending ? { pending } : {}),
  }));

export const CHANNELS: FlowNode[] = [
  { id: 'dine', label: 'Dine-in' },
  { id: 'take', label: 'Takeaway' },
  { id: 'qr', label: 'Table QR' },
  { id: 'online', label: 'Online ordering' },
  { id: 'agg', label: 'Aggregators' },
  { id: 'upi', label: 'UPI' },
  { id: 'card', label: 'Card' },
  { id: 'cash', label: 'Cash' },
  { id: 'wallet', label: 'Wallets' },
  { id: 'credit', label: 'On account' },
  { id: 'payout', label: 'Aggregator payout' },
];

export const CHANNEL_FLOWS: FlowLink[] = links([
  ['dine', 'upi', 1_42_300],
  ['dine', 'card', 98_400],
  ['dine', 'cash', 61_200],
  ['dine', 'credit', 12_800],
  ['take', 'upi', 38_600],
  ['take', 'cash', 21_900],
  ['take', 'card', 6_400],
  ['qr', 'upi', 54_100],
  ['qr', 'card', 17_300],
  ['qr', 'wallet', 4_200],
  ['online', 'upi', 29_800],
  ['online', 'card', 11_600],
  ['online', 'wallet', 6_900],
  ['agg', 'payout', 88_700],
]);

/** HQ distribution centre → hubs → stores, with stock in transit (hatched). */
export const STOCK_NODES: FlowNode[] = [
  { id: 'dc', label: 'HQ distribution centre, Bhiwandi' },
  { id: 'hub-n', label: 'North hub' },
  { id: 'hub-s', label: 'South hub' },
  { id: 's1', label: 'Andheri West', tone: 1 },
  { id: 's2', label: 'Bandra Linking Road', tone: 2 },
  { id: 's3', label: 'Thane Viviana Mall', tone: 3 },
  { id: 's4', label: 'Powai Hiranandani', tone: 4 },
  { id: 's5', label: 'Lower Parel', tone: 5 },
  { id: 's6', label: 'Navi Mumbai Vashi', tone: 6 },
];

export const STOCK_FLOWS: FlowLink[] = links([
  ['dc', 'hub-n', 9_40_000],
  ['dc', 'hub-s', 6_10_000],
  ['hub-n', 's1', 3_20_000],
  ['hub-n', 's2', 2_80_000],
  ['hub-n', 's4', 1_90_000, true],
  ['hub-n', 's3', 1_50_000],
  ['hub-s', 's5', 3_40_000],
  ['hub-s', 's6', 1_20_000, true],
  ['hub-s', 's6', 1_50_000],
  ['dc', 's3', 60_000],
]);

type DishRow = readonly [id: string, label: string, value: number];
const dish = ([id, label, value]: DishRow): TreeDatum => ({ id, label, value, display: rs(value) });
const group = ([id, label]: readonly [string, string], children: TreeDatum[]): TreeDatum => ({
  id,
  label,
  children,
});

/** The menu as a tree: sections → categories → dishes, this month's sales. */
export const MENU: TreeDatum = group(
  ['menu', 'Dinner menu'],
  [
    group(
      ['mains', 'Mains'],
      [
        group(
          ['curries', 'Curries'],
          [
            dish(['bc', 'Butter chicken', 62_400]),
            dish(['dm', 'Dal makhani', 38_100]),
            dish(['mk', 'Malai kofta', 22_300]),
            dish(['rj', 'Rogan josh', 19_800]),
          ],
        ),
        group(
          ['biryani', 'Biryani'],
          [
            dish(['cb', 'Chicken biryani', 71_200]),
            dish(['vb', 'Veg biryani', 24_600]),
            dish(['mb', 'Mutton biryani', 18_900]),
          ],
        ),
      ],
    ),
    group(
      ['starters', 'Starters'],
      [
        dish(['pt', 'Paneer tikka', 34_800]),
        dish(['ct', 'Chicken tikka', 29_100]),
        dish(['hb', 'Hara bhara kebab', 8_400]),
      ],
    ),
    group(
      ['breads', 'Breads'],
      [dish(['gn', 'Garlic naan', 21_600]), dish(['tr', 'Tandoori roti', 9_200])],
    ),
    group(
      ['drinks', 'Drinks'],
      [
        dish(['lassi', 'Sweet lassi', 7_400]),
        dish(['soda', 'Fresh lime soda', 6_900]),
        { id: 'chai', label: 'Masala chai (not on the POS yet)' },
      ],
    ),
  ],
);

const CATS = [
  'Biryani',
  'Curries',
  'Starters',
  'Breads',
  'Desserts',
  'Beverages',
  'Thali',
  'Chaat',
];
export const SEASON_SERIES: ChartSeries[] = CATS.map((label, i) => ({
  key: `c${i}`,
  label,
  tone: (i + 1) as ChartSeries['tone'],
}));

const wave = (i: number, w: number) =>
  Math.round(
    (22_000 / (1 + i * 0.45)) * (1 + 0.35 * Math.sin((w + i * 2) / 2.5)) +
      (w > 9 && i === 4 ? 9_000 : 0),
  );

function seasonWeek(w: number): SeriesDatum {
  const values: Record<string, number> = {};
  const display: Record<string, string> = {};
  SEASON_SERIES.forEach((s, i) => {
    values[s.key] = wave(i, w);
    display[s.key] = rs(wave(i, w));
  });
  return {
    id: `w${w}`,
    label: `W${w + 1}`,
    longLabel: `Week ${w + 1} of the season`,
    values,
    display,
  };
}

/** Category sales over a season: 8 categories × 16 weeks. */
export const SEASON: SeriesDatum[] = Array.from({ length: 16 }, (_, w) => seasonWeek(w));

/** Stock transfers between outlets, both ways. */
export const OUTLETS: FlowNode[] = [
  { id: 'and', label: 'Andheri' },
  { id: 'ban', label: 'Bandra' },
  { id: 'pow', label: 'Powai' },
  { id: 'tha', label: 'Thane' },
  { id: 'vas', label: 'Vashi' },
];

export const TRANSFERS: FlowLink[] = links([
  ['and', 'ban', 84_000],
  ['ban', 'and', 22_000],
  ['and', 'pow', 41_000],
  ['pow', 'tha', 36_000],
  ['tha', 'and', 18_500],
  ['vas', 'tha', 52_000],
  ['tha', 'vas', 9_800],
  ['ban', 'pow', 12_400],
  ['pow', 'vas', 6_300],
]);

/** Basket affinity: dishes ordered in the same bill. */
export const GROUPS: NetworkGroup[] = [
  { id: 'main', label: 'Mains', tone: 1 },
  { id: 'side', label: 'Sides and breads', tone: 3 },
  { id: 'drink', label: 'Drinks', tone: 5 },
  { id: 'sweet', label: 'Desserts', tone: 2 },
];

type NodeRow = readonly [id: string, label: string, value: number, group: string];
const node = ([id, label, value, group]: NodeRow): NetworkNode => ({
  id,
  label,
  value,
  display: `${value} orders`,
  group,
});

export const DISHES: NetworkNode[] = [
  node(['cb', 'Chicken biryani', 412, 'main']),
  node(['bc', 'Butter chicken', 386, 'main']),
  node(['dm', 'Dal makhani', 244, 'main']),
  node(['pt', 'Paneer tikka', 198, 'main']),
  node(['gn', 'Garlic naan', 402, 'side']),
  node(['raita', 'Raita', 226, 'side']),
  node(['jr', 'Jeera rice', 140, 'side']),
  node(['salad', 'Onion salad', 96, 'side']),
  node(['lassi', 'Sweet lassi', 132, 'drink']),
  node(['soda', 'Fresh lime soda', 118, 'drink']),
  node(['coke', 'Coke', 154, 'drink']),
  node(['gj', 'Gulab jamun', 88, 'sweet']),
  node(['kulfi', 'Kulfi', 61, 'sweet']),
];

export const TOGETHER: FlowLink[] = links(
  [
    ['cb', 'raita', 182],
    ['bc', 'gn', 241],
    ['dm', 'gn', 156],
    ['dm', 'jr', 74],
    ['bc', 'jr', 61],
    ['cb', 'coke', 96],
    ['cb', 'salad', 52],
    ['pt', 'lassi', 48],
    ['pt', 'soda', 41],
    ['bc', 'lassi', 39],
    ['gn', 'raita', 22],
    ['cb', 'gj', 34],
    ['bc', 'gj', 28],
    ['dm', 'kulfi', 19],
    ['pt', 'gn', 57],
    ['soda', 'salad', 12],
  ],
  (v) => `${v} bills`,
);
