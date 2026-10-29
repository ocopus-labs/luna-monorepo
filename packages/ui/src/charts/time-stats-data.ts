/**
 * Literal story data for *Charts/Time and stats* (VIZ-5): real retail and
 * restaurant questions, with the figures preformatted as callers pass them.
 * Deterministic (no `Math.random`, no `Date.now`), so the visual baselines
 * never move.
 */
import { cellMoneyText } from '../page/format';
import type { MatrixAxisItem, MatrixCell } from './options/matrix';

export const rs = (v: number) => cellMoneyText(v, 'INR')?.short ?? '';
export const aed = (v: number) => cellMoneyText(v, 'AED')?.short ?? '';

/** A repeatable pseudo-random in [0, 1) from a seed (story figures). */
export function noise(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

// --- MatrixHeatmap: size × colour sell-through -------------------------------

const axis = (labels: readonly string[], prefix: string): MatrixAxisItem[] =>
  labels.map((label, i) => ({ id: `${prefix}${i}`, label }));

export const KURTA_SIZES = axis(['XS', 'S', 'M', 'L', 'XL', 'XXL'], 'sz');
export const KURTA_COLOURS = axis(
  ['Maroon', 'Bottle green', 'Mustard', 'Ivory', 'Navy', 'Rani pink', 'Peacock blue', 'Black'],
  'col',
);

/** Sold of received, as the product page would get them (sold, on hand). */
function sellThrough(sold: number, received: number): MatrixCell {
  const pct = received > 0 ? Math.round((sold / received) * 100) : 0;
  const onHand = received - sold;
  return {
    value: pct,
    display: `${pct}% sold · ${sold} of ${received}`,
    short: `${pct}%`,
    ...(onHand === 0 && received > 0 ? { state: 'out' as const } : {}),
  };
}

export const KURTA_CELLS: MatrixCell[][] = KURTA_SIZES.map((_, r) =>
  KURTA_COLOURS.map((_, c) => {
    // XS isn't made in Peacock blue or Ivory; XXL not in Rani pink.
    if ((r === 0 && (c === 3 || c === 6)) || (r === 5 && c === 5))
      return { value: null, display: '', state: 'off' as const };
    const received = 12 + Math.round(noise(r * 31 + c) * 30);
    const curve = [0.45, 0.7, 0.9, 0.85, 0.6, 0.35][r] ?? 0.5;
    const sold = Math.min(received, Math.round(received * curve * (0.55 + noise(c * 7 + r) * 0.6)));
    return sellThrough(sold, received);
  }),
);

/** The chain-wide grid for a full-range style: 10 sizes × 20 colours. */
export const WIDE_SIZES = axis(
  ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL', '5XL', '6XL'],
  'wsz',
);
export const WIDE_COLOURS = axis(
  [
    'Maroon',
    'Bottle green',
    'Mustard yellow',
    'Ivory',
    'Navy blue',
    'Rani pink',
    'Peacock blue',
    'Black',
    'Off-white',
    'Rust orange',
    'Lavender',
    'Teal',
    'Wine',
    'Olive',
    'Powder blue',
    'Coral',
    'Charcoal grey',
    'Mint green',
    'Beige',
    'Magenta',
  ],
  'wcol',
);
export const WIDE_CELLS: MatrixCell[][] = WIDE_SIZES.map((_, r) =>
  WIDE_COLOURS.map((_, c) => {
    if (r >= 8 && c % 3 === 1) return { value: null, display: '', state: 'off' as const };
    if (r === 9 && c === 4) return { value: null, display: '' };
    const received = 6 + Math.round(noise(r * 53 + c * 3) * 40);
    const curve = [0.4, 0.65, 0.88, 0.9, 0.7, 0.5, 0.4, 0.3, 0.25, 0.2][r] ?? 0.5;
    const sold = Math.min(received, Math.round(received * curve * (0.5 + noise(c * 11 + r) * 0.7)));
    return sellThrough(sold, received);
  }),
);

/** 20 × 30: SKUs × stores (stock cover in days), the scroll case. */
export const SKU_ROWS = axis(
  Array.from({ length: 20 }, (_, i) => `SKU ${String(i + 101)}`),
  'sku',
);
export const STORE_COLS = axis(
  Array.from({ length: 30 }, (_, i) => `Store ${i + 1}`),
  'st',
);
export const COVER_CELLS: MatrixCell[][] = SKU_ROWS.map((_, r) =>
  STORE_COLS.map((_, c) => {
    const days = Math.round(noise(r * 97 + c * 13) * 45);
    return { value: days, display: `${days} days of cover`, short: String(days) };
  }),
);

/** Outlet × month, sales against plan (variance %, diverging around 0). */
export const OUTLETS = axis(
  [
    'Andheri West',
    'Bandra Linking Road',
    'Thane Viviana Mall',
    'Powai Hiranandani Gardens (food court, 2nd floor)',
    'Lower Parel',
    'Navi Mumbai Vashi',
  ],
  'out',
);
export const MONTHS = axis(['Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct'], 'mon');
export const VARIANCE_CELLS: MatrixCell[][] = OUTLETS.map((_, r) =>
  MONTHS.map((_, c) => {
    const v = Math.round((noise(r * 17 + c * 5) - 0.42) * 40);
    const sign = v > 0 ? '+' : v < 0 ? '−' : '';
    return {
      value: v,
      display: `${sign}${Math.abs(v)}% against plan`,
      short: `${sign}${Math.abs(v)}%`,
    };
  }),
);

/** Long names, AED, a bad figure and a missing one. */
export const DUBAI_ROWS = axis(
  ['Dine-in at the Dubai Marina flagship', 'Delivery partners (Talabat, Deliveroo)', 'Catering'],
  'd',
);
export const DUBAI_COLS = axis(['Breakfast service', 'Lunch', 'Afternoon tea', 'Dinner'], 'dc');
export const DUBAI_CELLS: (MatrixCell | null)[][] = [
  [
    { value: 4_200, display: aed(4_200) },
    { value: 9_800, display: aed(9_800) },
    { value: 2_100, display: aed(2_100) },
    { value: 18_400, display: aed(18_400) },
  ],
  [
    { value: 600, display: aed(600) },
    { value: 7_300, display: aed(7_300) },
    { value: Number.NaN, display: '' },
    { value: 12_900, display: aed(12_900) },
  ],
  [null, { value: 3_400, display: aed(3_400) }, { value: -200, display: aed(-200) }, null],
];
