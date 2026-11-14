import { currencyMinorDigits, minorFromApi, type SalesReturn } from '@ocopus/client-core';

/**
 * CQ-16 (V-18): where a return's money went, one line per method: a cash +
 * UPI bill returned as exchange credit is one "Return credit" line (the
 * refund rows follow the original tenders, the credit note doesn't), and
 * money back is summed per method. Amounts are the server's; summed in minor
 * units, returned as the API's major-unit number.
 */
export function creditNoteSettlement(
  refunds: SalesReturn['refunds'],
  currency: string,
): { method: string; amount: number }[] {
  const byMethod = new Map<string, bigint>();
  for (const r of refunds) {
    const key = r.method === 'return_credit' ? 'exchange_credit' : r.method;
    byMethod.set(key, (byMethod.get(key) ?? 0n) + minorFromApi(r.amount, currency));
  }
  const digits = currencyMinorDigits(currency) ?? 2;
  return [...byMethod.entries()].map(([method, minor]) => ({
    method,
    amount: Number(minor) / 10 ** digits,
  }));
}
