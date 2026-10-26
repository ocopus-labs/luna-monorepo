import { denominationsFor } from '@ocopus/domain/browser';
import type { DrawerTotals } from '@ocopus/client-core';
import type { LedgerRow } from '@ocopus/ui';
import { m } from '@ocopus/i18n/messages';
import { minus, money, signed } from './format';

/**
 * The reconciliation ledger rows (finance-brief §5.2) from the server's
 * totals: opening float, cash sales, cash refunds, and payouts or
 * adjustments only when there are any. The total is `expectedAmount`.
 */
export function ledgerRows(t: DrawerTotals, currency: string): LedgerRow[] {
  return [
    { id: 'opening', label: m.finance_ledger_opening(), amount: money(t.openingAmount, currency) },
    {
      id: 'sales',
      label: m.finance_ledger_cash_sales(),
      count: String(t.salesCount),
      amount: signed(t.salesTotal, currency),
    },
    // QA P0-5: cash tips left in the drawer (in the expected amount, never a sale).
    ...((t.tipsCount ?? 0) > 0
      ? [
          {
            id: 'tips',
            label: m.finance_ledger_cash_tips(),
            count: String(t.tipsCount),
            amount: signed(t.tipsTotal, currency),
          },
        ]
      : []),
    {
      id: 'refunds',
      label: m.finance_ledger_cash_refunds(),
      count: String(t.refundsCount),
      amount: t.refundsTotal > 0 ? minus(t.refundsTotal, currency) : money(0, currency),
    },
    ...(t.payoutsCount > 0
      ? [
          {
            id: 'payouts',
            label: m.finance_ledger_paid_out(),
            count: String(t.payoutsCount),
            amount: minus(t.payoutsTotal, currency),
          },
        ]
      : []),
    // RX-31: cash customers paid against their account (never a sale).
    ...((t.receiptsCount ?? 0) > 0
      ? [
          {
            id: 'receipts',
            label: m.finance_ledger_account_receipts(),
            count: String(t.receiptsCount),
            amount: signed(t.receiptsTotal, currency),
          },
        ]
      : []),
    ...(t.adjustmentsCount > 0
      ? [
          {
            id: 'adjustments',
            label: m.finance_ledger_adjustments(),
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
      label: (d.kind === 'coin' ? m.finance_denom_coin : m.finance_denom_note)({
        value: money(d.value, currency).replace(/\.00$/, ''),
      }),
      count: denominations[d.key] ?? 0,
      amount: money(d.value * (denominations[d.key] ?? 0), currency),
    }));
}
