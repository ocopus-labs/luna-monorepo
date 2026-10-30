/**
 * Number display for page parts (UI-2; docs/frontend/design/archetypes.md §3, §4).
 *
 * - Figures are always `en-IN` digits and grouping in every UI language.
 * - Money is in the outlet's own currency: every helper takes the ISO code
 *   (`business.currency`), there is no ₹ default.
 * - Summaries (`moneyText`) show a compact form from one lakh (INR: ₹18.4L,
 *   ₹3.4Cr; other currencies: 184.1K, 1.8M, 2.1B) and keep the exact value
 *   for the tooltip and assistive tech. A number is never cut with an ellipsis.
 * - Tables (`cellMoneyText`) always show whole units ("₹74,02,044"), never the
 *   compact form: a column has room and is compared digit by digit.
 *
 * Pure functions over server figures (decimal strings or numbers); nothing is
 * summed or converted here.
 */
import { m } from '@ocopus/i18n/messages';

const LAKH = 1_00_000;
/** A no-break space between a currency code and its digits ("AED 98,000"). */
const NBSP = String.fromCharCode(0xa0);
const CRORE = 1_00_00_000;

export interface MoneyText {
  /** What the page shows ("₹18.4L", "₹98,450"). */
  short: string;
  /** The exact amount in the currency's own minor units ("₹18,41,206.50"). */
  exact: string;
  /** True when `short` drops information (the tooltip is worth showing). */
  compacted: boolean;
  zero: boolean;
  negative: boolean;
}

export interface MoneyTextOptions {
  /** The amount from which the compact form is used (default one lakh; `Infinity` = never). */
  compactFrom?: number;
  /** Show minor units (paise, cents) in `short` when the amount has them. */
  minor?: boolean;
}

/** `null`, `undefined`, '' and non-numbers all mean "no figure" (Number('') would be 0). */
export function toNumber(value: number | string | null | undefined): number | null {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

const formatters = new Map<string, Intl.NumberFormat>();
function currencyFormat(currency: string): Intl.NumberFormat {
  let f = formatters.get(currency);
  if (!f) {
    f = new Intl.NumberFormat('en-IN', { style: 'currency', currency });
    formatters.set(currency, f);
  }
  return f;
}

const numberFormats = new Map<string, Intl.NumberFormat>();
/**
 * A cached en-IN number formatter for these options (VIZ-7):
 * `toLocaleString('en-IN', options)` builds a new formatter on every call,
 * and a table or a year of chart days formats hundreds of amounts.
 */
function numberFormat(options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = JSON.stringify(options);
  let f = numberFormats.get(key);
  if (!f) {
    f = new Intl.NumberFormat('en-IN', options);
    numberFormats.set(key, f);
  }
  return f;
}

/** The currency's sign as the page writes it ("₹", "$", "AED "). */
export function currencySymbol(currency: string): string {
  if (currency === 'INR') return '₹';
  const part = currencyFormat(currency)
    .formatToParts(0)
    .find((p) => p.type === 'currency')?.value;
  if (!part) return `${currency}${NBSP}`;
  // A code or a word ("AED", "KWD") needs a space before the digits; a sign doesn't.
  return /\p{L}$/u.test(part) ? `${part}${NBSP}` : part;
}

/** Minor digits the currency uses (INR/USD 2, JPY 0, KWD 3). */
export function minorDigits(currency: string): number {
  return currencyFormat(currency).resolvedOptions().maximumFractionDigits ?? 2;
}

/** One decimal under 100 units of the suffix, none above (₹18.4L, ₹184L → ₹1.8Cr). */
function scaled(abs: number, unit: number, suffix: string): string {
  const v = abs / unit;
  const digits = v < 100 ? 1 : 0;
  const text = v.toFixed(digits).replace(/\.0$/, '');
  return `${text}${suffix}`;
}

/** INR in lakh and crore; every other currency in thousands, millions, billions. */
function compact(abs: number, currency: string): string | null {
  if (currency === 'INR') {
    if (abs >= CRORE) return scaled(abs, CRORE, 'Cr');
    if (abs >= LAKH) return scaled(abs, LAKH, 'L');
    return null;
  }
  if (abs >= 1e9) return scaled(abs, 1e9, 'B');
  if (abs >= 1e6) return scaled(abs, 1e6, 'M');
  if (abs >= 1e3) return scaled(abs, 1e3, 'K');
  return null;
}

/**
 * Money for a summary figure. Below `compactFrom` (one lakh by default) the
 * page shows whole units ("₹98,450"), minor units only when the amount has
 * them and `minor` is set.
 */
export function moneyText(
  value: number | string | null | undefined,
  currency: string,
  { compactFrom = LAKH, minor = false }: MoneyTextOptions = {},
): MoneyText | null {
  const n = toNumber(value);
  if (n === null) return null;
  const abs = Math.abs(n);
  const sign = n < 0 ? '−' : '';
  const sym = currencySymbol(currency);
  const digits = minorDigits(currency);
  const exact = `${sign}${sym}${numberFormat({ minimumFractionDigits: digits, maximumFractionDigits: digits }).format(abs)}`;
  const short = abs >= compactFrom ? compact(abs, currency) : null;
  let text: string;
  if (short) text = `${sign}${sym}${short}`;
  else {
    const unit = 10 ** digits;
    const hasMinor = digits > 0 && Math.round(abs * unit) % unit !== 0;
    const d = minor && hasMinor ? digits : 0;
    text = `${sign}${sym}${numberFormat({ minimumFractionDigits: d, maximumFractionDigits: d }).format(abs)}`;
  }
  return { short: text, exact, compacted: text !== exact, zero: n === 0, negative: n < 0 };
}

/** Money for a table cell: whole units, never compact (archetypes.md §4). */
export function cellMoneyText(
  value: number | string | null | undefined,
  currency: string,
): MoneyText | null {
  return moneyText(value, currency, { compactFrom: Infinity });
}

/** A count in en-IN grouping ("1,812"); "—" for no figure. */
export function countText(value: number | string | null | undefined): string {
  const n = toNumber(value);
  return n === null ? '—' : n.toLocaleString('en-IN');
}

/** True for a figure of zero (not for "no figure"). */
export function isZero(value: number | string | null | undefined): boolean {
  return toNumber(value) === 0;
}

/** True when every figure is zero or absent: the caller shows an empty state, not zeros. */
export function allZero(values: ReadonlyArray<number | string | null | undefined>): boolean {
  return values.every((v) => {
    const n = toNumber(v);
    return n === null || n === 0;
  });
}

/** A comparison for `Kpi delta`. */
export interface Delta {
  /** "+18% vs last Wed". Never "New": no basis = no delta. */
  text: string;
  /** Whether the change is good, bad or neither; never colour alone (an arrow too). */
  tone: 'success' | 'destructive' | 'neutral';
  direction: 'up' | 'down' | 'flat';
}

/**
 * The change from `basis` to `current` as a delta ("+18% vs last Wed"), or
 * `null` when there is no basis (none, or zero): never "New", never "∞%".
 * `vs` is the translated comparison ("vs last Wed at this time").
 * Changes under half a percent are flat and neutral.
 */
export function deltaText(
  current: number | string | null | undefined,
  basis: number | string | null | undefined,
  { vs, higherIsBetter = true }: { vs: string; higherIsBetter?: boolean },
): Delta | null {
  const c = toNumber(current);
  const b = toNumber(basis);
  // No basis (none, or zero) means no comparison.
  if (!b || c === null) return null;
  const pct = ((c - b) / Math.abs(b)) * 100;
  const rounded = Math.round(Math.abs(pct));
  if (rounded === 0) return { text: `0% ${vs}`, tone: 'neutral', direction: 'flat' };
  const up = pct > 0;
  const good = up === higherIsBetter;
  return {
    text: `${up ? '+' : '−'}${rounded.toLocaleString('en-IN')}% ${vs}`,
    tone: good ? 'success' : 'destructive',
    direction: up ? 'up' : 'down',
  };
}

/**
 * Split rows that have nothing to show out of a table (archetypes.md §4):
 * `rows` stay in the table, `folded` go into one sentence under it
 * (`DataTable folded`, `namesText`). Order is kept.
 */
export function foldRows<T>(
  rows: readonly T[],
  isEmpty: (row: T) => boolean,
): { rows: T[]; folded: T[] } {
  const kept: T[] = [];
  const folded: T[] = [];
  for (const row of rows) (isEmpty(row) ? folded : kept).push(row);
  return { rows: kept, folded };
}

/** "Andheri, Bandra, Colaba and 3 more": the first `max` names, then a count. */
export function namesText(names: readonly string[], max = 3): string {
  const shown = names.slice(0, max).join(', ');
  const rest = names.length - max;
  return rest > 0 ? m.ui_page_names_more({ names: shown, count: rest }) : shown;
}
