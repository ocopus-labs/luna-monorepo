import { denominationsFor } from '@ocopus/domain/browser';
import type { DrawerTotals } from '@ocopus/client-core';
import type { LedgerRow } from '@ocopus/ui';
import { minus, money, signed } from './format';

/**
 * The reconciliation ledger rows (finance-brief §5.2) from the server's
 * totals: opening float, cash sales, cash refunds, and payouts or
 * adjustments only when there are any. The total is `expectedAmount`.
 */
export function ledgerRows(t: DrawerTotals, currency: string): LedgerRow[] {
  return [
    { id: 'opening', label: 'Opening float', amount: money(t.openingAmount, currency) },
    {
      id: 'sales',
      label: 'Cash sales',
      count: String(t.salesCount),
      amount: signed(t.salesTotal, currency),
    },
    {
      id: 'refunds',
      label: 'Cash refunds',
      count: String(t.refundsCount),
      amount: t.refundsTotal > 0 ? minus(t.refundsTotal, currency) : money(0, currency),
    },
    ...(t.payoutsCount > 0
      ? [
          {
            id: 'payouts',
            label: 'Paid out',
            count: String(t.payoutsCount),
            amount: minus(t.payoutsTotal, currency),
          },
        ]
      : []),
    ...(t.adjustmentsCount > 0
      ? [
          {
            id: 'adjustments',
            label: 'Adjustments',
            count: String(t.adjustmentsCount),
            amount: signed(t.adjustmentsTotal, currency),
          },
        ]
      : []),
  ];
}

/** "₹500 × 12" lines for a stored count. */
export function countLines(
  denominations: Record<string, number> | null | undefined,
  currency: string,
): { key: string; label: string; count: number; amount: string }[] {
  const set = denominationsFor(currency);
  if (!denominations || !set) return [];
  return set
    .filter((d) => (denominations[d.key] ?? 0) > 0)
    .map((d) => ({
      key: d.key,
      label: `${money(d.value, currency).replace(/\.00$/, '')} ${d.kind === 'coin' ? 'coin' : 'note'}`,
      count: denominations[d.key] ?? 0,
      amount: money(d.value * (denominations[d.key] ?? 0), currency),
    }));
}
