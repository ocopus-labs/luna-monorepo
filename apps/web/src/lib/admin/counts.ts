/**
 * Adds up counts (entries, deliveries, businesses) for a line of words.
 * Counts only: money is never totalled on the client (`billing.test.ts`
 * money guardrail), it comes from the server per currency.
 */
export function countTotal<T>(
  rows: readonly T[],
  pick: (row: T) => number | null | undefined,
): number {
  let n = 0;
  for (const r of rows) n += pick(r) ?? 0;
  return n;
}
