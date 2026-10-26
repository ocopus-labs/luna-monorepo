import { drawerMovements, drawerTotals } from './cash-drawer.totals';

/**
 * RX-31: cash a customer pays against their account into the drawer is in
 * the cash in and the expected amount (the notes are there), never a sale
 * (the sale was counted when the bill went on account, with no cash).
 */
describe('RX-31 customer receipts in the drawer', () => {
  const session = {
    openingAmount: 1000,
    cashIn: [
      {
        id: 'p1',
        type: 'payment',
        amount: 500,
        performedBy: 'u1',
        performedAt: '2026-10-26T05:00:00Z',
      },
      {
        id: 'r1',
        type: 'receipt',
        amount: 2400,
        customerReceiptId: 'cr-1',
        performedBy: 'u1',
        performedAt: '2026-10-26T06:00:00Z',
      },
    ],
    cashOut: [],
  };

  it('counts the receipt in the expected cash, apart from sales', () => {
    const t = drawerTotals(session as never);
    expect(t.salesTotal).toBe(500);
    expect(t.salesCount).toBe(1);
    expect(t.receiptsTotal).toBe(2400);
    expect(t.receiptsCount).toBe(1);
    expect(t.cashInTotal).toBe(2900);
    expect(t.expectedAmount).toBe(3900);
  });

  it('shows as its own movement kind', () => {
    const kinds = drawerMovements(session as never, new Map()).map(
      (m) => m.kind,
    );
    expect(kinds).toEqual(['receipt', 'sale']);
  });
});
