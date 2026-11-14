import { fromMinorUnits, toMinorUnits } from '../format/money';

/**
 * CQ-1: "Price for each size". The API stores an item's sizes as extras on
 * top of the item's price (the base), never below 0, with one size at the
 * base (`sizesMissingBase` in `@ocopus/domain`). Owners think in full
 * prices (Half 230, Full 380), so the editor converts: the cheapest size
 * becomes the base and every other size the difference. Pure, decimal-safe
 * (bigint minor units), and it round-trips: opening an item shows
 * `absoluteFromSizes`, saving sends `sizesFromAbsolute` of what was shown.
 */
export interface SizePrices {
  /** The item's price: the cheapest size's. */
  readonly base: string;
  /** Each size's extra over the base, in the sizes' order (one or more are `0`). */
  readonly extras: string[];
}

const PLAIN_DECIMAL = /^\d+(?:\.\d+)?$/;

/** A non-negative amount in the currency's minor units, or `null` when it isn't one. */
function minorOf(amount: string, currency: string): bigint | null {
  const trimmed = amount.trim();
  if (!PLAIN_DECIMAL.test(trimmed)) return null;
  try {
    return toMinorUnits(trimmed, currency);
  } catch {
    return null;
  }
}

function allMinor(amounts: readonly string[], currency: string): bigint[] | null {
  const out: bigint[] = [];
  for (const amount of amounts) {
    const minor = minorOf(amount, currency);
    if (minor === null) return null;
    out.push(minor);
  }
  return out;
}

/**
 * Full prices per size → the item's price and each size's extra. `null` for
 * no sizes, or when any price isn't a valid amount yet (blank, negative,
 * too many decimals): the editor then shows the field's own error.
 */
export function sizesFromAbsolute(
  prices: readonly string[],
  currency: string,
): SizePrices | null {
  const minors = allMinor(prices, currency);
  if (!minors || minors.length === 0) return null;
  const base = minors.reduce((low, p) => (p < low ? p : low));
  return {
    base: fromMinorUnits(base, currency),
    extras: minors.map((p) => fromMinorUnits(p - base, currency)),
  };
}

/** The item's price and its sizes' extras → each size's full price; `null` when any is invalid. */
export function absoluteFromSizes(
  base: string,
  extras: readonly string[],
  currency: string,
): string[] | null {
  const baseMinor = minorOf(base, currency);
  const minors = allMinor(extras, currency);
  if (baseMinor === null || !minors) return null;
  return minors.map((extra) => fromMinorUnits(baseMinor + extra, currency));
}
