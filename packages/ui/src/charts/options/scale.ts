/**
 * What a value axis measures, and how its ticks read (VIZ-2). Pure data.
 *
 * - `money`: the outlet's own currency (`business.currency`), never an
 *   assumed ₹. Ticks use the summary form of `moneyText`: whole units below
 *   one lakh, compact from ₹1L (₹1.5L, ₹2.4Cr; AED 150K, $1.3M).
 * - `count`: whole things (orders, covers, pieces). Ticks are integers
 *   (`minInterval: 1`), so a quiet hour never reads "1, 1, 1, 0, 0".
 * - `percent`: values already in 0–100; ticks "40%".
 * - `number`: anything else, optionally with the caller's formatter.
 */
import { moneyText } from '../../page/format';
import { valueAxis, type ChartTheme } from '../engine/theme';

export type ValueScale =
  | { kind: 'money'; currency: string }
  | { kind: 'count' }
  | { kind: 'percent' }
  | { kind: 'number'; format?: (value: number) => string };

const count = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const plain = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });

/** The tick label of a value on this scale. */
export function scaleTick(scale: ValueScale): (value: number) => string {
  switch (scale.kind) {
    case 'money':
      return (v) => moneyText(v, scale.currency)?.short ?? '';
    case 'count':
      return (v) => count.format(v);
    case 'percent':
      return (v) => `${plain.format(v)}%`;
    default:
      return scale.format ?? ((v) => plain.format(v));
  }
}

/**
 * The EvilCharts value axis for a scale. `formatTick` (the older prop on
 * BarChart / ComparisonBars / TrendChart) wins over the scale's labels; a
 * count scale still keeps its integer ticks.
 */
export function scaleAxis(
  t: ChartTheme,
  scale: ValueScale | undefined,
  formatTick?: (value: number) => string,
) {
  const axis = valueAxis(t, formatTick ?? (scale ? scaleTick(scale) : undefined));
  if (scale?.kind === 'count') return { ...axis, minInterval: 1 };
  if (scale?.kind === 'percent')
    return { ...axis, max: (e: { max: number }) => Math.max(100, e.max) };
  return axis;
}
