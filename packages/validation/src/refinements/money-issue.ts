const DECIMAL = /^\d+(?:\.\d+)?$/;

/** What is wrong with a non-blank typed amount, or `null` when it is fine. */
export function moneyIssue({ value, digits }: { value: string; digits: number }): string | null {
  if (value.startsWith('-')) return "Can't be below 0.";
  if (!DECIMAL.test(value)) {
    return digits > 0 ? 'Enter an amount like 120 or 120.50.' : 'Enter a whole amount.';
  }
  if (Number(value.split('.')[0]) > 9_999_999) return 'That amount is too large.';
  const fraction = value.split('.')[1] ?? '';
  if (fraction.length <= digits) return null;
  return digits === 0
    ? 'This currency has no decimal places.'
    : `Use at most ${digits} decimal places.`;
}
