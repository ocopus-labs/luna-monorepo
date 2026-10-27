import { templateAccount } from '../chart-of-accounts';
import {
  ZERO,
  buildLines,
  dec,
  paisa,
  type Dec,
  type DesiredEntry,
  type SignedLine,
} from '../journal-math';

/**
 * RX-45: the opening balances of a business that moves to Luna from another
 * system, as one journal entry dated the go-live date (Tally-style: the
 * books' first day carries the balances "as on" it). Pure.
 *
 *   Dr Cash in hand                         cash
 *   Dr/Cr Bank account                      bank (an overdraft is a credit)
 *   Dr Sundry debtors, per customer         each customer's opening receivable
 *   Dr Stock added without a purchase       the opening stock already in the
 *                                           stock ledger, out of suspense
 *                                           (Stock in hand itself is never
 *                                           posted here: it always equals the
 *                                           stock ledger)
 *   Cr Opening balance adjustment           the suppliers' RX-07 openings
 *                                           (posted on their own as Dr this /
 *                                           Cr Creditors), so it ends at zero
 *   Cr Capital account                      capital
 *   Cr/Dr Capital or Retained earnings      the balancing figure
 *
 * The amounts are the ones the service validated and stored when the
 * opening was posted (`ledger_openings`, `customer_opening_balances`), so a
 * re-projection is a no-op; a re-post with other figures is reversed and
 * re-posted by the projector. A draft posts nothing.
 */

export interface OpeningSnapshot {
  id: string;
  status: string;
  currency: string;
  goLiveDate: Date;
  cash: unknown;
  bank: unknown;
  capital: unknown;
  balancingTo: string;
  stockSuspense: unknown;
  openingAdjustment: unknown;
  balancingAmount: unknown;
  debtors: ReadonlyArray<{ customerId: string; amount: unknown }>;
}

/** The signed lines (debit > 0) of an opening; also what the service checks. */
export function openingLines(s: {
  cash: unknown;
  bank: unknown;
  capital: unknown;
  balancingTo: string;
  stockSuspense: unknown;
  openingAdjustment: unknown;
  balancingAmount: unknown;
  debtors: ReadonlyArray<{ customerId: string; amount: unknown }>;
}): SignedLine[] {
  const balancingCode =
    s.balancingTo === 'capital' ? 'capital' : 'retained_earnings';
  return [
    { account: templateAccount('cash'), amount: paisa(dec(s.cash)) },
    { account: templateAccount('bank'), amount: paisa(dec(s.bank)) },
    ...s.debtors.map((d): SignedLine => ({
      account: templateAccount('debtors'),
      amount: paisa(dec(d.amount)),
      partyType: 'customer',
      partyId: d.customerId,
    })),
    {
      account: templateAccount('stock_adj.unsourced'),
      amount: paisa(dec(s.stockSuspense)),
    },
    {
      account: templateAccount('opening_balance'),
      amount: paisa(dec(s.openingAdjustment)).negated(),
    },
    {
      account: templateAccount('capital'),
      amount: paisa(dec(s.capital)).negated(),
    },
    {
      account: templateAccount(balancingCode),
      amount: paisa(dec(s.balancingAmount)).negated(),
    },
  ];
}

/**
 * The balancing figure (a credit when > 0) that makes the opening balance:
 * everything the business holds less what it owes, less the capital
 * entered. Credited to retained earnings (or capital when chosen).
 */
export function openingBalancingAmount(s: {
  cash: unknown;
  bank: unknown;
  capital: unknown;
  stockSuspense: unknown;
  openingAdjustment: unknown;
  debtors: ReadonlyArray<{ amount: unknown }>;
}): Dec {
  const debtors = s.debtors.reduce(
    (t, d) => t.plus(paisa(dec(d.amount))),
    ZERO(),
  );
  return paisa(dec(s.cash))
    .plus(paisa(dec(s.bank)))
    .plus(debtors)
    .plus(paisa(dec(s.stockSuspense)))
    .minus(paisa(dec(s.openingAdjustment)))
    .minus(paisa(dec(s.capital)));
}

export function projectOpening(
  s: OpeningSnapshot | null,
  ctx: { currency: string },
): DesiredEntry[] {
  if (!s || s.status !== 'posted') return [];
  if (s.currency !== ctx.currency) {
    // The opening is in the business currency it was posted in; a later
    // currency change leaves it where it was (never re-labelled).
    return [];
  }
  const signed = openingLines(s);
  if (signed.every((l) => paisa(l.amount).isZero())) return [];
  return [
    {
      sourceType: 'opening_balance',
      sourceId: s.id,
      currency: s.currency,
      documentDate: s.goLiveDate.toISOString().slice(0, 10),
      narration: 'Opening balances',
      lines: buildLines(signed),
    },
  ];
}
