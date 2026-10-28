import { Prisma } from '@prisma/client';

/**
 * ISO 4217 minor units (CH-2b). A gateway that takes "the smallest currency
 * unit" needs the currency's own exponent: paise are 1/100 of a rupee, but a
 * yen has no minor unit and a Kuwaiti dinar has 1,000 fils. A fixed ×100
 * charged a zero-decimal currency 100× too much and a three-decimal one 10×
 * too little.
 *
 * The table lists the active ISO 4217 codes whose exponent is not 2; every
 * other code (INR, USD, EUR, …) is 2. It is explicit rather than read from
 * `Intl`, whose CLDR data differs from ISO for a few codes (cash digits) and
 * varies with the ICU build.
 */
const MINOR_UNIT_EXPONENTS: Readonly<Record<string, number>> = {
  // Zero-decimal
  BIF: 0,
  CLP: 0,
  DJF: 0,
  GNF: 0,
  ISK: 0,
  JPY: 0,
  KMF: 0,
  KRW: 0,
  PYG: 0,
  RWF: 0,
  UGX: 0,
  UYI: 0,
  VND: 0,
  VUV: 0,
  XAF: 0,
  XOF: 0,
  XPF: 0,
  // Three-decimal
  BHD: 3,
  IQD: 3,
  JOD: 3,
  KWD: 3,
  LYD: 3,
  OMR: 3,
  TND: 3,
  // Four-decimal (units of account)
  CLF: 4,
  UYW: 4,
};

/** The ISO 4217 exponent of a currency: INR 2, JPY 0, KWD 3 (2 when unlisted). */
export function currencyMinorExponent(
  currency: string | null | undefined,
): number {
  return MINOR_UNIT_EXPONENTS[String(currency ?? '').toUpperCase()] ?? 2;
}

/**
 * A major-unit amount in the currency's smallest unit, rounded half-up
 * (₹123.456 → 12346 paise; ¥1,200 → 1200; KWD 3.25 → 3250 fils). Decimal
 * arithmetic, so 1.005 × 100 is never 100.49999.
 */
export function toCurrencyMinorUnits(
  amount: number,
  currency: string | null | undefined,
): number {
  return new Prisma.Decimal(String(Number(amount) || 0))
    .times(new Prisma.Decimal(10).pow(currencyMinorExponent(currency)))
    .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
    .toNumber();
}

/** A smallest-unit amount back in major units (12346 paise → ₹123.46). */
export function fromCurrencyMinorUnits(
  minor: number,
  currency: string | null | undefined,
): number {
  return new Prisma.Decimal(String(Number(minor) || 0))
    .dividedBy(new Prisma.Decimal(10).pow(currencyMinorExponent(currency)))
    .toNumber();
}

/**
 * An amount as a sentence shows it (CH-FX1): the currency code and the
 * amount rounded half-up to the currency's own digits (`INR 0.10`, not
 * `0.09999999999999998`; `JPY 1200`). For error messages, not receipts
 * (clients format money with their locale; they translate by `code`).
 */
export function moneyText(
  amount: number,
  currency: string | null | undefined,
): string {
  const code = String(currency || 'INR').toUpperCase();
  const digits = currencyMinorExponent(code);
  const rounded = new Prisma.Decimal(String(Number(amount) || 0))
    .toDecimalPlaces(digits, Prisma.Decimal.ROUND_HALF_UP)
    .toFixed(digits);
  return `${code} ${rounded}`;
}
