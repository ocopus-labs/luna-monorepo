import { Prisma } from '@prisma/client';
import { totals, type DesiredEntry } from '../journal-math';
import {
  projectOrderStock,
  projectStockCount,
  projectStockMovement,
  stockContraAccount,
  type StockRowSnapshot,
} from './stock-projection';

const TZ = 'Asia/Kolkata';
const CTX = { currency: 'INR', timeZone: TZ };
const at = (s: string) => new Date(`${s}+05:30`);

function net(entries: DesiredEntry[]): Record<string, string> {
  const m = new Map<string, Prisma.Decimal>();
  for (const e of entries) {
    const t = totals(e.lines);
    expect(t.debit.toFixed(2)).toBe(t.credit.toFixed(2));
    for (const l of e.lines) {
      m.set(
        l.account.code,
        (m.get(l.account.code) ?? new Prisma.Decimal(0))
          .plus(l.debit)
          .minus(l.credit),
      );
    }
  }
  return Object.fromEntries([...m].map(([k, v]) => [k, v.toFixed(2)]));
}

const row = (
  id: string,
  kind: string,
  value: string | null,
  when: string,
  reasonCode: string | null = null,
): StockRowSnapshot => ({
  id,
  kind,
  value,
  reasonCode,
  performedAt: at(when),
});

describe('stockContraAccount (RX-29)', () => {
  it.each([
    ['sale', null, 'cogs'],
    ['sale_reversal', null, 'cogs'],
    ['return_restock', null, 'cogs'],
    ['waste', 'staff_meal', 'stock_adj.wastage'],
    ['waste', null, 'stock_adj.wastage'],
    ['count_variance', 'damaged', 'stock_adj.wastage'],
    ['count_variance', 'expired', 'stock_adj.wastage'],
    ['count_variance', 'data_error', 'stock_adj.correction'],
    ['adjust', 'wrong_unit', 'stock_adj.correction'],
    ['count_variance', 'found', 'stock_adj.shrinkage'],
    ['count_variance', 'theft_suspected', 'stock_adj.shrinkage'],
    ['count_variance', null, 'stock_adj.shrinkage'],
    ['remove', null, 'stock_adj.shrinkage'],
    ['add', null, 'stock_adj.unsourced'],
    ['add', 'found', 'stock_adj.shrinkage'],
    ['production_out', null, 'production_variance'],
  ])('%s / %s → %s', (kind, reason, code) => {
    expect(stockContraAccount(kind, reason).code).toBe(code);
  });
});

describe('projectOrderStock (RX-29 perpetual COGS)', () => {
  const rows = [
    row('a', 'sale', '-120.00', '2026-10-12T11:50:00'),
    row('b', 'sale', '-30.50', '2026-10-12T11:51:00'),
  ];

  it('Dr COGS / Cr stock by the rows, on the invoice tax point', () => {
    const e = projectOrderStock(
      { id: 'o1', label: 'order INV/1', rows },
      { ...CTX, taxPoint: '2026-10-13' },
    );
    expect(e).toHaveLength(1);
    expect(e[0].documentDate).toBe('2026-10-13');
    expect(e[0].sourceType).toBe('sales_invoice');
    expect(net(e)).toEqual({ cogs: '150.50', inventory: '-150.50' });
  });

  it('a later refund restock is dated on its own day and reverses COGS', () => {
    const e = projectOrderStock(
      {
        id: 'o1',
        label: 'order INV/1',
        rows: [
          ...rows,
          row('c', 'return_restock', '30.50', '2026-10-15T10:00:00'),
        ],
      },
      { ...CTX, taxPoint: '2026-10-12' },
    );
    expect(e.map((x) => x.documentDate)).toEqual(['2026-10-12', '2026-10-15']);
    expect(net([e[1]])).toEqual({ inventory: '30.50', cogs: '-30.50' });
  });

  it('void after prep: reversal + waste of the same value moves COGS to wastage, not stock', () => {
    const e = projectOrderStock(
      {
        id: 'o1',
        label: 'x',
        rows: [
          row('a', 'sale', '-80.00', '2026-10-12T11:50:00'),
          row('b', 'sale_reversal', '80.00', '2026-10-12T11:55:00'),
          row('c', 'waste', '-80.00', '2026-10-12T11:55:00', 'void_after_prep'),
        ],
      },
      { ...CTX, taxPoint: '2026-10-12' },
    );
    expect(net(e)).toEqual({
      'stock_adj.wastage': '80.00',
      inventory: '-80.00',
    });
  });

  it('an order never invoiced is dated on the rows; legacy rows without a value post nothing', () => {
    const e = projectOrderStock(
      {
        id: 'o1',
        label: 'x',
        rows: [...rows, row('z', 'sale', null, '2026-10-12T12:00:00')],
      },
      { ...CTX, taxPoint: null },
    );
    expect(e[0].documentDate).toBe('2026-10-12');
    expect(net(e).inventory).toBe('-150.50');
    expect(
      projectOrderStock(
        { id: 'o', label: 'x', rows: [] },
        { ...CTX, taxPoint: null },
      ),
    ).toEqual([]);
  });
});

describe('projectStockMovement / projectStockCount (RX-29)', () => {
  it('a manual waste: Dr Stock written off / Cr stock', () => {
    const e = projectStockMovement(
      {
        docId: 'r1',
        rows: [row('r1', 'waste', '-45.00', '2026-10-12T09:00:00', 'expired')],
      },
      CTX,
    );
    expect(e[0].sourceType).toBe('stock_movement');
    expect(net(e)).toEqual({
      'stock_adj.wastage': '45.00',
      inventory: '-45.00',
    });
  });

  it('a production batch nets its in and out rows; only the difference is a variance', () => {
    const e = projectStockMovement(
      {
        docId: 'batch1',
        rows: [
          row('o1', 'production_out', '-60.00', '2026-10-12T09:00:00'),
          row('o2', 'production_out', '-40.00', '2026-10-12T09:00:00'),
          row('i1', 'production_in', '100.01', '2026-10-12T09:00:00'),
        ],
      },
      CTX,
    );
    expect(net(e)).toEqual({
      inventory: '0.01',
      production_variance: '-0.01',
    });
    const exact = projectStockMovement(
      {
        docId: 'batch2',
        rows: [
          row('o1', 'production_out', '-100.00', '2026-10-12T09:00:00'),
          row('i1', 'production_in', '100.00', '2026-10-12T09:00:00'),
        ],
      },
      CTX,
    );
    expect(exact).toEqual([]);
  });

  it('a count: each line to its reason head, one entry for the day', () => {
    const e = projectStockCount(
      {
        id: 'c1',
        label: '#4',
        rows: [
          row(
            'a',
            'count_variance',
            '-400.00',
            '2026-10-20T18:00:00',
            'damaged',
          ),
          row(
            'b',
            'count_variance',
            '-150.00',
            '2026-10-20T18:00:00',
            'theft_suspected',
          ),
          row('c', 'count_variance', '50.00', '2026-10-20T18:00:00', 'found'),
        ],
      },
      CTX,
    );
    expect(e).toHaveLength(1);
    expect(e[0].sourceType).toBe('stock_adjustment');
    expect(net(e)).toEqual({
      'stock_adj.wastage': '400.00',
      'stock_adj.shrinkage': '100.00',
      inventory: '-500.00',
    });
  });
});
