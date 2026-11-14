/**
 * Money typing rules for `MoneyInput`, kept pure so they can be tested and
 * reused. Amounts stay decimal strings: nothing here goes through `Number`,
 * so no float can creep into a price.
 */

/** Minor digits for a currency (INR 2, JPY 0, KWD 3); 2 for an unknown code. */
export function moneyMinorDigits(currency: string): number {
  try {
    return (
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

/** The currency symbol for a locale (`₹` for INR in en-IN), or the code. */
export function moneySymbol(currency: string, locale: string): string {
  try {
    const part = new Intl.NumberFormat(locale, { style: 'currency', currency })
      .formatToParts(0)
      .find((p) => p.type === 'currency');
    return part?.value ?? currency;
  } catch {
    return currency;
  }
}

/**
 * Keep digits and one decimal point, drop grouping commas and anything else,
 * cap the fraction at `minorDigits` (no point at all for a 0-digit currency)
 * and keep one leading `-`. A minus is never dropped silently (CQ-1: a typed
 * "-150" once became +150): where negatives aren't allowed the field keeps
 * it and says so (`moneyBelowZero`), and the form refuses to save it.
 */
export function sanitizeMoneyInput(raw: string, minorDigits: number): string {
  const trimmed = raw.trim();
  const negative = trimmed.startsWith('-');
  let whole = '';
  let fraction = '';
  let seenPoint = false;
  for (const char of trimmed) {
    if (char >= '0' && char <= '9') {
      if (seenPoint) fraction += char;
      else whole += char;
    } else if (char === '.' && !seenPoint && minorDigits > 0) {
      seenPoint = true;
    }
  }
  fraction = fraction.slice(0, minorDigits);
  return `${negative ? '-' : ''}${whole}${seenPoint ? `.${fraction}` : ''}`;
}

/** A typed amount below zero in a field that doesn't take negatives. */
export function moneyBelowZero(value: string, allowNegative: boolean): boolean {
  return !allowNegative && value.trim().startsWith('-');
}

/** On blur: a trailing point means nothing, so drop it (`'12.'` → `'12'`). */
export function finishMoneyInput(value: string): string {
  return value.endsWith('.') ? value.slice(0, -1) : value;
}
