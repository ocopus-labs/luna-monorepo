import { describe, expect, it } from 'vitest';
import {
  accountLabel,
  closeGstReturnLabel,
  closeRebuildLines,
  DAY_BOOK_DOC_TYPES,
  docTypeLabel,
  documentHref,
  groupLabel,
} from './labels';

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

describe('month close in words (UI-0: no raw debug output)', () => {
  const ctx = { currency: 'INR', through: '2026-09-30', month: '2026-09' };

  it('a stock difference: which way, how much (formatted), why and what to do', () => {
    const lines = closeRebuildLines({ count: 0, stockDifference: -1222370.6, unbalanced: [] }, ctx);
    expect(lines[0]).toMatch(
      /^Stock in hand in the books is ₹12,22,370\.60 less than your stock register on 30 Sept? 2026\.$/,
    );
    expect(lines[1]).toMatch(/received, transferred or counted/);
    expect(lines.at(-1)).toMatch(/^Don’t close September 2026 yet\./);
    expect(lines.join(' ')).not.toMatch(/-1222370|posting\(s\)|—|unbalanced/);
    expect(closeRebuildLines({ count: 0, stockDifference: 84, unbalanced: [] }, ctx)[0]).toMatch(
      /^Stock in hand in the books is ₹84\.00 more than your stock register on 30 Sept? 2026\.$/,
    );
  });

  it('entries that differ (plural) and unbalanced currencies; no stock line at 0', () => {
    expect(closeRebuildLines({ count: 1, stockDifference: 0, unbalanced: [] }, ctx)).toEqual([
      '1 entry in the books no longer matches its bill or stock document.',
      expect.stringMatching(/^Don’t close September 2026 yet/),
    ]);
    const lines = closeRebuildLines({ count: 4, stockDifference: 0, unbalanced: ['INR'] }, ctx);
    expect(lines[0]).toBe('4 entries in the books no longer match their bills or stock documents.');
    expect(lines[1]).toBe('Debits and credits don’t add up in INR.');
  });

  it('GST return keys read as names and months', () => {
    expect(closeGstReturnLabel('2026-09:gstr1')).toBe('GSTR-1 for September 2026');
    expect(closeGstReturnLabel('2026-10:gstr3b')).toBe('GSTR-3B for October 2026');
  });
});
