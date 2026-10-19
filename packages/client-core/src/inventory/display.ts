import type { BaseUnit } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';
import { formatMoney } from '../format/money';
import { formatQuantity, unitFactorMilli, unitLabel } from './quantity';

/**
 * Display helpers for the stock screens (inventory-brief §5.1). Costs come
 * from the server per base unit (₹/g, 6 dp); the screens show them per the
 * item's display unit ("₹380.00 / kg"). All arithmetic is bigint on scaled
 * decimal strings: no float ever touches a cost or a quantity.
 */

const DECIMAL = /^(-)?(\d+)(?:\.(\d+))?$/;

/** A decimal string → integer scaled by 10^scale (half-up past it). */
function toScaled(value: string | null | undefined, scale: number): bigint | null {
  if (value === null || value === undefined) return null;
  const m = DECIMAL.exec(String(value).trim());
  if (!m) return null;
  const [, sign, int, frac = ''] = m;
  const digits = (frac + '0'.repeat(scale + 1)).slice(0, scale + 1);
  let n = BigInt(int!) * 10n ** BigInt(scale) + BigInt(digits.slice(0, scale) || '0');
  if (Number(digits[scale]) >= 5) n += 1n;
  return sign ? -n : n;
}

/** Integer scaled by 10^from → decimal string with `dp` places (half-up). */
function fromScaled(n: bigint, from: number, dp: number): string {
  const neg = n < 0n;
  let abs = neg ? -n : n;
  if (from > dp) {
    const d = 10n ** BigInt(from - dp);
    abs = (abs + d / 2n) / d;
  } else if (from < dp) {
    abs *= 10n ** BigInt(dp - from);
  }
  const s = abs.toString().padStart(dp + 1, '0');
  const body = dp ? `${s.slice(0, -dp)}.${s.slice(-dp)}` : s;
  return neg && abs !== 0n ? `-${body}` : body;
}

type CustomUnits = ReadonlyArray<{ name: string; factorBase: string }>;

/**
 * A per-base-unit cost converted to `unit` (kg, a custom "Bag"), as a money
 * decimal string with 2 dp, or null when the unit doesn't fit the item.
 */
export function costPerUnit(
  costBase: string | null | undefined,
  unit: string,
  baseUnit: BaseUnit | string,
  customUnits: CustomUnits = [],
): string | null {
  const cost = toScaled(costBase, 6);
  const factor = unitFactorMilli(unit, baseUnit, customUnits);
  if (cost === null || factor === null) return null;
  return fromScaled(cost * factor, 9, 2);
}

/** "₹380.00 / kg"; "—" without a cost. */
export function unitCostLabel(
  costBase: string | null | undefined,
  unit: string,
  baseUnit: BaseUnit | string,
  currency: string,
  customUnits: CustomUnits = [],
): string {
  const v = costPerUnit(costBase, unit, baseUnit, customUnits);
  return v === null ? '—' : `${formatMoney(v, currency)} / ${unitLabel(unit)}`;
}

/**
 * ₹ value of a signed base quantity at a per-base cost, half-up to the
 * paisa (the waste preview: "−₹76.00"). Null if either is missing.
 */
export function valueOf(
  qtyBase: string | null | undefined,
  costBase: string | null | undefined,
): string | null {
  const q = toScaled(qtyBase, 3);
  const c = toScaled(costBase, 6);
  if (q === null || c === null) return null;
  return fromScaled(q * c, 9, 2);
}

/** A signed money string with a true minus: "−₹76.00", "₹12.00". */
export function signedMoneyLabel(amount: string | null, currency: string): string {
  if (amount === null) return '—';
  const neg = amount.startsWith('-');
  const body = formatMoney(neg ? amount.slice(1) : amount, currency);
  return neg && !/^-?0(\.0+)?$/.test(amount) ? `−${body}` : body;
}

/** "Bag = 25 kg"; for a list, joined with " · ". */
export function describeUnits(
  units: ReadonlyArray<{ name: string; factorBase: string }>,
  baseUnit: BaseUnit | string,
): string {
  const big = baseUnit === 'g' ? 'kg' : baseUnit === 'ml' ? 'l' : 'piece';
  return units.map((u) => `${u.name} = ${formatQuantity(u.factorBase, baseUnit, big)}`).join(' · ');
}

/** A signed quantity with an explicit sign: "+5 kg", "−120 g". */
export function signedQuantity(
  base: string | null | undefined,
  baseUnit: BaseUnit | string,
  displayUnit?: string | null,
): string {
  const s = formatQuantity(base, baseUnit, displayUnit);
  if (s === '—' || s.startsWith('−')) return s;
  return /^0(\D|$)/.test(s) ? s : `+${s}`;
}

export type DaysLeftParts =
  | { readonly kind: 'none' }
  | { readonly kind: 'under' }
  /** `days` is the figure as shown ("4.7"); `count` the same as a number, for plurals. */
  | { readonly kind: 'days'; readonly days: string; readonly count: number };

/** The days-of-cover figure as parts, for a caller that wraps it in its own sentence. */
export function daysLeftParts(daysLeft: string | null | undefined): DaysLeftParts {
  if (!daysLeft) return { kind: 'none' };
  const d = toScaled(daysLeft, 1);
  if (d === null) return { kind: 'none' };
  if (d < 10n) return { kind: 'under' };
  const whole = d % 10n === 0n;
  const days = fromScaled(d, 1, whole ? 0 : 1);
  return { kind: 'days', days, count: Number(days) };
}

/** "4.7 days" / "Under a day" / "—", in the UI language. */
export function daysLeftLabel(daysLeft: string | null | undefined): string {
  const p = daysLeftParts(daysLeft);
  if (p.kind === 'none') return '—';
  if (p.kind === 'under') return m.inv_cc_days_under();
  return m.inv_cc_days({ count: p.count, days: p.days });
}

/**
 * A base quantity expressed in `unit` as a plain decimal (≤ 3 dp, trimmed,
 * no grouping), for prefilling an input: `inUnit('1500', 'kg', 'g')` → `1.5`.
 */
export function inUnit(
  base: string | null | undefined,
  unit: string,
  baseUnit: BaseUnit | string,
  customUnits: CustomUnits = [],
): string {
  const q = toScaled(base, 3);
  const f = unitFactorMilli(unit, baseUnit, customUnits);
  if (q === null || f === null || f === 0n) return '';
  const neg = q < 0n;
  const abs = neg ? -q : q;
  const scaled = (abs * 1000n + f / 2n) / f; // thousandths of `unit`
  const s = fromScaled(scaled, 3, 3).replace(/\.?0+$/, '');
  return neg && s !== '0' ? `-${s}` : s;
}

/** The stock CSV download (MANAGER+ and ACCOUNTANT), for an `<a download>`. */
export function inventoryExportPath(
  businessId: string,
  query: { category?: string; status?: string } = {},
): string {
  const q = new URLSearchParams();
  if (query.category) q.set('category', query.category);
  if (query.status) q.set('status', query.status);
  const s = q.toString();
  return `/api/v1/business/${encodeURIComponent(businessId)}/inventory/export${s ? `?${s}` : ''}`;
}
