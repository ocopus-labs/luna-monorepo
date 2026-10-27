import { foreignKeyDeleteOrder } from './fk-delete-order.util';

describe('foreignKeyDeleteOrder (QA TOOL-1)', () => {
  const before = (order: string[], a: string, b: string) =>
    expect(order.indexOf(a)).toBeLessThan(order.indexOf(b));

  it('clears a restricting child before its parent, whatever the name order', () => {
    const order = foreignKeyDeleteOrder(
      ['ledger_accounts', 'purchase_bill_lines', 'purchase_return_lines'],
      [
        {
          child: 'purchase_return_lines',
          parent: 'purchase_bill_lines',
          onDelete: 'r',
        },
      ],
    );
    before(order, 'purchase_return_lines', 'purchase_bill_lines');
    expect(order).toHaveLength(3);
  });

  it('ignores cascade and set-null FKs and self-references', () => {
    const tables = ['a', 'b', 'c'];
    expect(
      foreignKeyDeleteOrder(tables, [
        { child: 'c', parent: 'a', onDelete: 'c' },
        { child: 'b', parent: 'a', onDelete: 'n' },
        { child: 'a', parent: 'a', onDelete: 'a' },
      ]),
    ).toEqual(tables);
  });

  it('a child outside the set blocks through the table that cascades it away', () => {
    // journal_lines (not deleted directly) → ledger_accounts (no action);
    // journal_lines cascade from journal_entries, which is in the set.
    const order = foreignKeyDeleteOrder(
      ['ledger_accounts', 'journal_entries'],
      [
        { child: 'journal_lines', parent: 'ledger_accounts', onDelete: 'a' },
        { child: 'journal_lines', parent: 'journal_entries', onDelete: 'c' },
      ],
    );
    expect(order).toEqual(['journal_entries', 'ledger_accounts']);
  });

  it('orders a chain transitively', () => {
    const order = foreignKeyDeleteOrder(
      ['suppliers', 'purchase_orders', 'purchase_receipts'],
      [
        { child: 'purchase_orders', parent: 'suppliers', onDelete: 'r' },
        {
          child: 'purchase_receipts',
          parent: 'purchase_orders',
          onDelete: 'a',
        },
      ],
    );
    expect(order).toEqual([
      'purchase_receipts',
      'purchase_orders',
      'suppliers',
    ]);
  });

  it('keeps the given order for a cycle instead of looping', () => {
    const order = foreignKeyDeleteOrder(
      ['x', 'y', 'z'],
      [
        { child: 'x', parent: 'y', onDelete: 'a' },
        { child: 'y', parent: 'x', onDelete: 'a' },
      ],
    );
    expect(order).toEqual(['z', 'x', 'y']);
  });
});
