import { formattingLocale, toLunaLocale } from '@ocopus/i18n';
import { m } from '@ocopus/i18n/messages';

/**
 * Money formatting (PRD 00 `FND-FR-56`, `FND-FR-81`). Amounts stay decimal
 * strings end to end: they are parsed and scaled with bigint, never summed as
 * floats, and formatted with `Intl.NumberFormat` for any ISO 4217 code using
 * that currency's own minor digits. Launch locale is `en-IN` (lakh grouping),
 * but nothing here is INR-specific.
 *
 * Numbers never follow the UI language (i18n-plan §3.3): a Marathi screen
 * still shows `₹12,34,567.50`, because `mr-IN` would print Devanagari digits
 * with Western grouping. `formattingLocale()` maps every UI language (and a
 * stray `hi-IN`/`mr-IN` passed as `locale`) to `en-IN`.
 */

export type MoneyAmount = string | number | bigint;

export interface MoneyFormatOptions {
  locale?: string;
  /** Called instead of throwing when the amount or currency is invalid. */
  onError?: (error: Error) => void;
  /** `accounting` renders negatives in parentheses. */
  signDisplay?: Intl.NumberFormatOptions['signDisplay'];
  /**
   * Drop a zero fraction: "₹299" for `299.00`, but "₹249.50" stays. For
   * list prices; never for amounts on a bill.
   */
  trimZeroFraction?: boolean;
}

const DECIMAL = /^-?\d+(?:\.\d+)?$/;

/** Minor digits for a currency (INR 2, JPY 0, KWD 3); `null` for an unknown code. */
export function currencyMinorDigits(currency: string): number | null {
  try {
    return (
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    );
  } catch {
    return null;
  }
}

function normalise(amount: MoneyAmount): string | null {
  if (typeof amount === 'bigint') return amount.toString();
  if (typeof amount === 'number') {
    return Number.isFinite(amount) ? String(amount) : null;
  }
  const trimmed = amount.trim();
  return DECIMAL.test(trimmed) ? trimmed : null;
}

export function formatMoney(
  amount: MoneyAmount,
  currency: string,
  options: MoneyFormatOptions = {},
): string {
  const locale = formattingLocale(options.locale);
  const value = normalise(amount);
  if (value === null) {
    options.onError?.(new TypeError(`Invalid money amount: ${String(amount)}`));
    return '—';
  }
  const code = currency.toUpperCase();
  try {
    const formatter = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: code,
      ...(options.signDisplay ? { signDisplay: options.signDisplay } : {}),
      ...(options.trimZeroFraction && /^-?\d+(?:\.0+)?$/.test(value)
        ? { minimumFractionDigits: 0, maximumFractionDigits: 0 }
        : {}),
    });
    // A decimal string is formatted exactly (Intl.NumberFormat v3), with no
    // float rounding on the way.
    return formatter.format(value as Intl.StringNumericLiteral);
  } catch (error) {
    options.onError?.(error instanceof Error ? error : new Error(String(error)));
    return `${value} ${code}`;
  }
}

/** Parse a decimal string into integer minor units (`'12.5'`, INR → `1250n`). */
export function toMinorUnits(amount: string, currency: string): bigint {
  const digits = currencyMinorDigits(currency);
  if (digits === null) throw new RangeError(`Unknown currency: ${currency}`);
  const trimmed = amount.trim();
  if (!DECIMAL.test(trimmed)) throw new TypeError(`Invalid money amount: ${amount}`);
  const negative = trimmed.startsWith('-');
  const [whole = '0', fraction = ''] = trimmed.replace('-', '').split('.');
  if (fraction.length > digits && /[1-9]/.test(fraction.slice(digits))) {
    throw new RangeError(`${currency} allows ${digits} decimal places: ${amount}`);
  }
  const minor = BigInt(whole + fraction.slice(0, digits).padEnd(digits, '0'));
  return negative ? -minor : minor;
}

/** Integer minor units back to a decimal string (`1250n`, INR → `'12.50'`). */
export function fromMinorUnits(minor: bigint, currency: string): string {
  const digits = currencyMinorDigits(currency);
  if (digits === null) throw new RangeError(`Unknown currency: ${currency}`);
  const negative = minor < 0n;
  const abs = (negative ? -minor : minor).toString().padStart(digits + 1, '0');
  const whole = digits === 0 ? abs : abs.slice(0, -digits);
  const fraction = digits === 0 ? '' : `.${abs.slice(-digits)}`;
  return `${negative ? '-' : ''}${whole}${fraction}`;
}

/**
 * Loyalty points: an integer with `en-IN` grouping and the unit, and a true
 * minus for negatives (`1,250 pts`, `−200 pts`), never colour alone
 * (customers-brief, rules that don't bend). The unit is in the UI language
 * (`1,250 पॉइंट्स`), or in `locale`'s when given (a printed bill passes
 * `en-IN`); the digits are always `en-IN`.
 */
export function formatPoints(points: number, options: { locale?: string; signed?: boolean } = {}): string {
  if (!Number.isFinite(points)) return '—';
  const n = Math.trunc(points);
  const grouped = new Intl.NumberFormat(formattingLocale(options.locale), {
    maximumFractionDigits: 0,
  }).format(Math.abs(n));
  const sign = n < 0 ? '−' : options.signed && n > 0 ? '+' : '';
  const language = toLunaLocale(options.locale);
  return m.format_cc_points({ points: `${sign}${grouped}` }, language ? { locale: language } : {});
}

/** A count with `en-IN` grouping (`2,418`, `1,84,300`). */
export function formatCount(n: number, options: { locale?: string } = {}): string {
  if (!Number.isFinite(n)) return '—';
  return new Intl.NumberFormat(formattingLocale(options.locale), {
    maximumFractionDigits: 0,
  }).format(n);
}
