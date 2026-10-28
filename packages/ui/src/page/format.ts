/**
 * Number display for page summaries (UI-1 draft; docs/frontend/design/archetypes.md §3).
 *
 * Figures are always `en-IN` (Western digits, lakh grouping) in every UI
 * language. A KPI shows the compact form when the exact one would be long
 * (₹18,41,206.50 → ₹18.4L) and keeps the exact value for the tooltip and for
 * assistive tech: a number is never cut with an ellipsis.
 *
 * Pure functions over server figures (decimal strings or numbers); nothing
 * is summed here.
 */

const LAKH = 1_00_000;
const CRORE = 1_00_00_000;

export interface MoneyText {
  /** What the page shows ("₹18.4L", "₹98,450"). */
  short: string;
  /** The exact amount ("₹18,41,206.50"). */
  exact: string;
  /** True when `short` drops information (the tooltip is worth showing). */
  compacted: boolean;
  zero: boolean;
  negative: boolean;
}

function toNumber(value: number | string | null | undefined): number | null {
  // `null`, `undefined` and '' all mean "no figure" (Number('') would be 0).
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function symbolFor(currency: string): string {
  if (currency === 'INR') return '₹';
  const part = new Intl.NumberFormat('en-IN', { style: 'currency', currency })
    .formatToParts(0)
    .find((p) => p.type === 'currency');
  return part?.value ?? `${currency} `;
}

/** One decimal under 100 units of the suffix, none above (₹18.4L, ₹184L → ₹1.8Cr). */
function scaled(abs: number, unit: number, suffix: string): string {
  const v = abs / unit;
  const digits = v < 100 ? 1 : 0;
  const text = v.toFixed(digits).replace(/\.0$/, '');
  return `${text}${suffix}`;
}

/**
 * Money for a figure slot. `compactFrom` is the amount from which the short
 * form is used (default one lakh): below it the page shows whole rupees
 * ("₹98,450"), paise only when the amount has them and `paise` is set.
 */
export function moneyText(
  value: number | string | null | undefined,
  currency = 'INR',
  { compactFrom = LAKH, paise = false }: { compactFrom?: number; paise?: boolean } = {},
): MoneyText | null {
  const n = toNumber(value);
  if (n === null) return null;
  const abs = Math.abs(n);
  const sign = n < 0 ? '−' : '';
  const sym = symbolFor(currency);
  const exact = `${sign}${sym}${abs.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  let short: string;
  if (abs >= compactFrom && abs >= CRORE) short = `${sign}${sym}${scaled(abs, CRORE, 'Cr')}`;
  else if (abs >= compactFrom && abs >= LAKH) short = `${sign}${sym}${scaled(abs, LAKH, 'L')}`;
  else {
    const hasPaise = Math.round(abs * 100) % 100 !== 0;
    short = `${sign}${sym}${abs.toLocaleString('en-IN', {
      minimumFractionDigits: paise && hasPaise ? 2 : 0,
      maximumFractionDigits: paise && hasPaise ? 2 : 0,
    })}`;
  }
  return { short, exact, compacted: short !== exact, zero: n === 0, negative: n < 0 };
}

/** A count in en-IN grouping ("1,812"). */
export function countText(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : value.toLocaleString('en-IN');
}

/** True when every figure is zero or absent: the caller shows an empty state, not zeros. */
export function allZero(values: ReadonlyArray<number | string | null | undefined>): boolean {
  return values.every((v) => {
    const n = toNumber(v);
    return n === null || n === 0;
  });
}
