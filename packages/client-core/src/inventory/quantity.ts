import { STANDARD_UNITS, type BaseUnit } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';

/**
 * Quantities for display (inventory-brief §9.5). The API sends every stock
 * figure as a decimal string in the item's base unit (g, ml, pc, 3 dp); this
 * is the one place it becomes words. Arithmetic is bigint on thousandths, so
 * nothing on a stock path goes through a float.
 *
 * - kg / L: up to 3 dp, trailing zeros trimmed (`4.78 kg`); under 1 kg the
 *   small unit reads better (`750 g`).
 * - g / ml: whole numbers, one decimal under 10 (`7.5 g`).
 * - pc: whole numbers; a fraction shows 2 dp (`0.50 pc`).
 * - negatives use a true minus (`−120 g`), never colour alone.
 */

const SCALE = 1000n;
const DECIMAL = /^(-)?(\d+)(?:\.(\d+))?$/;

/** A decimal string → thousandths (bigint), rounding half-up past 3 dp. */
export function toMilli(value: string | number | null | undefined): bigint | null {
  if (value === null || value === undefined) return null;
  const m = DECIMAL.exec(String(value).trim());
  if (!m) return null;
  const [, sign, int, frac = ''] = m;
  const digits = (frac + '0000').slice(0, 4);
  let milli = BigInt(int!) * SCALE + BigInt(digits.slice(0, 3));
  if (Number(digits[3]) >= 5) milli += 1n;
  return sign ? -milli : milli;
}

/** Thousandths → a decimal string with `dp` places (half-up), optionally trimmed. */
function milliToString(milli: bigint, dp: number, trim: boolean): string {
  const neg = milli < 0n;
  let abs = neg ? -milli : milli;
  // Round to dp (≤ 3).
  const drop = 10n ** BigInt(3 - dp);
  abs = ((abs + drop / 2n) / drop) * drop;
  const int = abs / SCALE;
  let frac = (abs % SCALE).toString().padStart(3, '0').slice(0, dp);
  if (trim) frac = frac.replace(/0+$/, '');
  const body = frac ? `${int}.${frac}` : `${int}`;
  return neg && abs !== 0n ? `−${body}` : body;
}

/** Group the integer part en-IN style (1,84,320). */
function group(n: string): string {
  const neg = n.startsWith('−');
  const raw = neg ? n.slice(1) : n;
  const [int, frac] = raw.split('.');
  const last3 = int!.slice(-3);
  const rest = int!.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}` : last3;
  return `${neg ? '−' : ''}${grouped}${frac ? `.${frac}` : ''}`;
}

/** Divide thousandths by an integer factor (kg = 1000 g, dozen = 12 pc). */
function divMilli(milli: bigint, factor: bigint): bigint {
  const neg = milli < 0n;
  const abs = neg ? -milli : milli;
  const q = (abs + factor / 2n) / factor;
  return neg ? -q : q;
}

export interface QuantityOptions {
  /** Keep the item's display unit even under 1 kg / 1 L. */
  readonly fixedUnit?: boolean;
  /** Drop the unit label. */
  readonly bare?: boolean;
}

/**
 * `formatQuantity('4780.000', 'g', 'kg')` → `4.78 kg`;
 * `formatQuantity('-120', 'g', 'kg')` → `−120 g`; `('24', 'pc', 'piece')` → `24 pc`.
 */
export function formatQuantity(
  base: string | number | null | undefined,
  baseUnit: BaseUnit | string,
  displayUnit?: string | null,
  options: QuantityOptions = {},
): string {
  const milli = toMilli(base);
  if (milli === null) return '—';
  const abs = milli < 0n ? -milli : milli;
  const unit = (displayUnit ?? baseUnit).toLowerCase();
  const label = (u: string) => (options.bare ? '' : ` ${u}`);

  if (baseUnit === 'g' || baseUnit === 'ml') {
    const big = baseUnit === 'g' ? 'kg' : 'L';
    const small = baseUnit === 'g' ? 'g' : 'ml';
    const wantsBig = unit === 'kg' || unit === 'l';
    if (wantsBig && (options.fixedUnit || abs === 0n || abs >= 1000n * SCALE)) {
      return `${group(milliToString(divMilli(milli, 1000n), 3, true))}${label(big)}`;
    }
    if (unit === 'mg') return `${group(milliToString(milli * 1000n, 0, true))}${label('mg')}`;
    const dp = abs < 10n * SCALE ? 1 : 0;
    return `${group(milliToString(milli, dp, true))}${label(small)}`;
  }

  // Count family.
  if (unit === 'dozen' && abs % (12n * SCALE) === 0n && abs > 0n) {
    return `${group(milliToString(divMilli(milli, 12n), 0, true))}${label(m.inv_cc_unit_dozen())}`;
  }
  const whole = abs % SCALE === 0n;
  return `${group(milliToString(milli, whole ? 0 : 2, false))}${label('pc')}`;
}

/** Standard units named by a word, in the UI language; abbreviations (kg, g, L, ml, pc) stay. */
const UNIT_WORDS: Readonly<Record<string, () => string>> = {
  dozen: () => m.inv_cc_unit_dozen(),
  box: () => m.inv_cc_unit_box(),
  pack: () => m.inv_cc_unit_pack(),
  bottle: () => m.inv_cc_unit_bottle(),
  can: () => m.inv_cc_unit_can(),
  bag: () => m.inv_cc_unit_bag(),
};

/** The short label of a unit (`kg`, `L`, `pc`, "dozen", or a custom unit's name). */
export function unitLabel(unit: string): string {
  const key = unit.toLowerCase();
  const word = UNIT_WORDS[key];
  if (word && STANDARD_UNITS[key]) return word();
  return STANDARD_UNITS[key]?.label ?? unit;
}

/** Units a quantity of this item can be entered in: its family's standard units, then its own. */
export function entryUnitsFor(
  baseUnit: BaseUnit | string,
  customUnits: ReadonlyArray<{ name: string }> = [],
): { value: string; label: string }[] {
  const std = baseUnit === 'g' ? ['kg', 'g'] : baseUnit === 'ml' ? ['l', 'ml'] : ['piece', 'dozen'];
  return [
    ...std.map((u) => ({ value: u, label: unitLabel(u) })),
    ...customUnits.map((u) => ({ value: u.name, label: u.name })),
  ];
}

/**
 * Base units in one `unit` of an item, as thousandths (null if unknown), for
 * previews ("4.78 kg → 9.78 kg"). The server converts again on write; this
 * never decides a stock figure.
 */
export function unitFactorMilli(
  unit: string,
  baseUnit: BaseUnit | string,
  customUnits: ReadonlyArray<{ name: string; factorBase: string }> = [],
): bigint | null {
  const custom = customUnits.find((u) => u.name.toLowerCase() === unit.toLowerCase());
  if (custom) return toMilli(custom.factorBase);
  const std = STANDARD_UNITS[unit.toLowerCase()];
  if (!std || std.base !== baseUnit) return null;
  return toMilli(std.factor);
}

/**
 * The on-hand a movement would leave, for the dialog preview: `add`/`waste`
 * change by `qty × unit`; `adjust` sets it. Returns base thousandths as a
 * decimal string, or null if the input isn't a number.
 */
export function previewOnHand(
  onHandBase: string,
  kind: 'add' | 'waste' | 'remove' | 'adjust',
  qty: string,
  unit: string,
  baseUnit: BaseUnit | string,
  customUnits: ReadonlyArray<{ name: string; factorBase: string }> = [],
): { after: string; delta: string } | null {
  const now = toMilli(onHandBase);
  const q = toMilli(qty);
  const f = unitFactorMilli(unit, baseUnit, customUnits);
  if (now === null || q === null || f === null || q < 0n) return null;
  const amount = (q * f) / SCALE;
  const after = kind === 'add' ? now + amount : kind === 'adjust' ? amount : now - amount;
  const toStr = (m: bigint) => {
    const neg = m < 0n;
    const abs = neg ? -m : m;
    return `${neg ? '-' : ''}${abs / SCALE}.${(abs % SCALE).toString().padStart(3, '0')}`;
  };
  return { after: toStr(after), delta: toStr(after - now) };
}

/** Is a base quantity below zero? (Count needed.) */
export function isNegative(base: string | null | undefined): boolean {
  const m = toMilli(base);
  return m !== null && m < 0n;
}

/**
 * A decimal entry ("9.855") as the JSON number the inventory DTOs take,
 * exact to 3 dp through `toMilli`. Throws on anything that isn't a decimal,
 * so validate first. The one place a quantity becomes a number.
 */
export function qtyForWire(value: string): number {
  const milli = toMilli(value.trim());
  if (milli === null) throw new RangeError(`Not a quantity: ${value}`);
  return Number(milli) / 1000;
}

/** Compare a decimal entry with a decimal bound (null if it isn't a number). */
export function compareQty(value: string, bound: string): -1 | 0 | 1 | null {
  const a = toMilli(value.trim());
  const b = toMilli(bound);
  if (a === null || b === null) return null;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Up to 4 decimal places: a supplier price per purchase unit (₹0.0425 per g). */
const PRICE = /^\d+(?:\.\d{1,4})?$/;

/**
 * A price entry ("0.0425", "380") as the JSON number the PO DTOs take,
 * exact to 4 dp. Throws on anything else, so validate first (`isPrice`).
 * Quantities use {@link qtyForWire} (3 dp) instead.
 */
export function priceForWire(value: string): number {
  const v = value.trim();
  if (!PRICE.test(v)) throw new RangeError(`Not a price: ${value}`);
  return Number(v);
}

/** Whether a typed price is a decimal with at most 4 places. */
export function isPrice(value: string): boolean {
  return PRICE.test(value.trim());
}
