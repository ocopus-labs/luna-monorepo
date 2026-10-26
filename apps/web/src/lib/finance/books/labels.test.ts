import { describe, expect, it } from 'vitest';
import { accountLabel, DAY_BOOK_DOC_TYPES, docTypeLabel, documentHref, groupLabel } from './labels';

describe('books labels (RX-29 purchase and stock documents)', () => {
  const t = '/retail/kurta';

  it('links each purchase and stock document to its page; a stock movement has none', () => {
    expect(documentHref(t, { kind: 'goods_receipt', id: 'g1' })).toBe(
      '/retail/kurta/inventory/goods-received/g1',
    );
    expect(documentHref(t, { kind: 'purchase_bill', id: 'b1' })).toBe(
      '/retail/kurta/inventory/bills/b1',
    );
    expect(documentHref(t, { kind: 'debit_note', id: 'n1' })).toBe(
      '/retail/kurta/inventory/purchase-returns/n1',
    );
    expect(documentHref(t, { kind: 'vendor_payment', id: 'p1' })).toBe(
      '/retail/kurta/inventory/payables/payments',
    );
    expect(documentHref(t, { kind: 'supplier_opening', id: 's1' })).toBe(
      '/retail/kurta/inventory/payables/s1',
    );
    expect(documentHref(t, { kind: 'transfer', id: 'x1' })).toBe(
      '/retail/kurta/inventory/transfers/x1',
    );
    expect(documentHref(t, { kind: 'stock_count', id: 'c1' })).toBe(
      '/retail/kurta/inventory/counts/c1',
    );
    expect(documentHref(t, { kind: 'stock_movement', id: 'r1' })).toBeNull();
  });

  it('names the new heads, groups and document types; the day book filter offers them', () => {
    expect(accountLabel({ code: 'grni', name: 'x' })).toBe('Goods received, not invoiced');
    expect(accountLabel({ code: 'stock_adj.wastage', name: 'x' })).toBe(
      'Stock written off (waste, damage, expiry)',
    );
    // A branch account keeps the server's name (it names the other outlet).
    expect(accountLabel({ code: 'inter_branch.abc', name: 'Branch: Pune' })).toBe('Branch: Pune');
    expect(groupLabel('branch_divisions')).toBe('Branch / divisions');
    expect(docTypeLabel('goods_receipt')).toBe('Goods receipt');
    expect(docTypeLabel('stock_movement')).toBe('Stock movement');
    expect(DAY_BOOK_DOC_TYPES).toEqual(
      expect.arrayContaining([
        'purchase_bill',
        'transfer_challan',
        'stock_movement',
        'supplier_opening',
      ]),
    );
  });
});
