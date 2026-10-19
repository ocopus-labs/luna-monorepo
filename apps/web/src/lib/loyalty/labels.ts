import type { LoyaltyLedgerRow } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';

/**
 * A points-history line in the UI language: what happened, with the order
 * number when there is one ("Earned · Order 27"). The same words as
 * client-core's `loyaltyRowLabel` (which now uses the same messages).
 */
export function ledgerRowLabel(row: LoyaltyLedgerRow): string {
  const withOrder = (label: string) =>
    row.orderNumber ? m.loyalty_row_with_order({ label, order: row.orderNumber }) : label;
  switch (row.type) {
    case 'earn':
      if (row.sourceType === 'promotion') return withOrder(m.loyalty_row_bonus());
      if (row.sourceType === 'referral') return m.loyalty_row_referral();
      return withOrder(m.loyalty_row_earned());
    case 'redeem':
      return withOrder(m.loyalty_row_redeemed());
    case 'redeem_release':
      return withOrder(
        /refund/i.test(row.description)
          ? m.loyalty_row_returned_refund()
          : m.loyalty_row_returned(),
      );
    case 'reverse':
      return withOrder(
        /refund/i.test(row.description)
          ? m.loyalty_row_reversed_refund()
          : m.loyalty_row_reversed(),
      );
    case 'expire':
      return m.loyalty_row_expired();
    case 'adjust':
      return row.actorName
        ? m.loyalty_row_adjusted_by({ name: row.actorName })
        : m.loyalty_row_adjusted();
    case 'merge_in':
      return m.loyalty_row_merge_in();
    case 'merge_out':
      return m.loyalty_row_merge_out();
    case 'erase':
      return m.loyalty_row_erased();
    default:
      return row.description;
  }
}
