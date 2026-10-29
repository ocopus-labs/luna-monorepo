import { NotFoundException } from '@nestjs/common';
import { isCatalogScoped } from 'src/modules/catalog/catalog-scope';
import { Prisma } from '@prisma/client';
import {
  MenuStockReadService,
  foldSales,
  toStockSummary,
  type StockSummaryRow,
} from './menu-stock-reads.service';

const sqlOf = (call: unknown[]): string => (call[0] as Prisma.Sql).sql;
const valuesOf = (call: unknown[]): unknown[] => (call[0] as Prisma.Sql).values;

const row = (over: Partial<StockSummaryRow> = {}): StockSummaryRow => ({
  item_id: 'kurta',
  variants: 20,
  linked: 20,
  sold_out: 3,
  on_hand: '81',
  ...over,
});

describe('toStockSummary (UI-4b Products list stock)', () => {
  it('sellable quantity with the sold-out count', () => {
    expect(toStockSummary(row())).toEqual({
      menuItemId: 'kurta',
      variants: 20,
      linked: 20,
      onHand: '81.000',
      soldOut: 3,
    });
  });

  it('a plain item: one link, its own row', () => {
    expect(
      toStockSummary(
        row({ variants: 0, linked: 1, sold_out: 1, on_hand: '0' }),
      ),
    ).toMatchObject({
      variants: 0,
      linked: 1,
      onHand: '0.000',
      soldOut: 1,
    });
  });
});

describe('foldSales (UI-4b product sales)', () => {
  const rows = [
    { currency: 'INR', variant: 'm', quantity: '3', net: '7497.00' },
    { currency: 'INR', variant: 'l', quantity: '2', net: '4998.00' },
    { currency: 'AED', variant: 'm', quantity: '1', net: '120.00' },
  ];

  it('pieces per variant and net per currency, never summed across currencies', () => {
    expect(foldSales(rows, true)).toEqual({
      quantity: '6',
      variants: [
        { variantId: 'l', quantity: '2' },
        { variantId: 'm', quantity: '4' },
      ],
      currencies: [
        { currency: 'AED', net: '120.00' },
        { currency: 'INR', net: '12495.00' },
      ],
    });
  });

  it('weighed or by-the-metre lines keep their fraction', () => {
    const out = foldSales(
      [
        { currency: 'INR', variant: '', quantity: '1.5', net: '150.00' },
        { currency: 'INR', variant: '', quantity: '0.75', net: '75.00' },
      ],
      false,
    );
    expect(out.quantity).toBe('2.25');
    expect(out.variants).toEqual([{ variantId: '', quantity: '2.25' }]);
  });

  it('counts-only roles get no money at all', () => {
    const out = foldSales(rows, false);
    expect(out).not.toHaveProperty('currencies');
    expect(out.quantity).toBe('6');
  });

  it('no sales: zero pieces, no rows', () => {
    expect(foldSales([], true)).toEqual({
      quantity: '0',
      variants: [],
      currencies: [],
    });
  });
});

describe('MenuStockReadService', () => {
  function setup() {
    const prisma = {
      $queryRaw: jest.fn<Promise<unknown[]>, [Prisma.Sql]>(),
      business: { findUnique: jest.fn() },
    };
    const reader = { items: jest.fn() };
    const service = new MenuStockReadService(prisma as never, reader as never);
    return { prisma, reader, service };
  }

  it('stockSummary: one statement over the stock state, catalog-scoped and this business only', async () => {
    const s = setup();
    s.prisma.$queryRaw.mockResolvedValue([row()]);
    const out = await s.service.stockSummary('b1', ['kurta']);
    expect(out).toEqual([
      expect.objectContaining({ menuItemId: 'kurta', soldOut: 3 }),
    ]);
    // No full item assembly through the reader.
    expect(s.reader.items).not.toHaveBeenCalled();
    expect(s.prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const call = s.prisma.$queryRaw.mock.calls[0] as unknown[];
    const sql = sqlOf(call).replace(/\s+/g, ' ');
    expect(isCatalogScoped(call[0] as Prisma.Sql, 'b1')).toBe(true);
    expect(sql).toContain(
      'FROM catalog_stock_state ss WHERE ss.business_id = ',
    );
    expect(valuesOf(call)).toContain('b1');
    expect(valuesOf(call)).toContain('kurta');
    // Current variants only (a deleted variant's row doesn't count); a plain item its own row.
    expect(sql).toContain('ss.option_id = ANY(t.vids)');
    expect(sql).toContain(
      "WHEN cardinality(t.vids) = 0 THEN ss.option_id = ''",
    );
    // Quantities only: no cost or value column is read.
    expect(sql).not.toMatch(/avg_cost|total_value|cost_per_unit|stock_value/);
  });

  it('stockSummary: no ids, no statement', async () => {
    const s = setup();
    await expect(s.service.stockSummary('b1', [])).resolves.toEqual([]);
    expect(s.prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('itemSales: 404 for an item outside the business’s menu', async () => {
    const s = setup();
    s.prisma.business.findUnique.mockResolvedValue({
      timezone: 'Asia/Kolkata',
    });
    s.reader.items.mockResolvedValue({ items: [] });
    await expect(
      s.service.itemSales('b1', 'x', 'manager'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('itemSales: the last 30 business days on the outlet clock, money hidden for STAFF', async () => {
    const s = setup();
    s.prisma.business.findUnique.mockResolvedValue({
      timezone: 'Asia/Kolkata',
    });
    s.reader.items.mockResolvedValue({ items: [{ id: 'kurta' }] });
    // rollupPlan's reads find nothing rolled up; the last call is the sales read.
    s.prisma.$queryRaw.mockImplementation((q: Prisma.Sql) =>
      Promise.resolve(
        q.sql.includes('WITH lines AS')
          ? [{ currency: 'INR', variant: 'm', quantity: '2', net: '4998.00' }]
          : [],
      ),
    );
    // 00:30 IST on 29 Oct is still 28 Oct in UTC: the window follows IST.
    const now = new Date('2026-10-28T19:00:00Z');
    const staff = await s.service.itemSales('b1', 'kurta', 'staff', 30, now);
    expect(staff).toMatchObject({
      days: 30,
      from: '2026-09-30',
      to: '2026-10-29',
      quantity: '2',
    });
    expect(staff).not.toHaveProperty('currencies');
    const manager = await s.service.itemSales(
      'b1',
      'kurta',
      'manager',
      30,
      now,
    );
    expect(manager.currencies).toEqual([{ currency: 'INR', net: '4998.00' }]);
    const calls = s.prisma.$queryRaw.mock.calls;
    const sales = calls.find((c) => sqlOf(c).includes('WITH lines AS'));
    expect(sqlOf(sales)).toContain('WHERE key = ');
    // The window is the outlet's business days (IST midnight = 18:30 UTC the
    // day before) on the tax point: supplied_at, then invoiced_at, created_at.
    const instants = valuesOf(sales)
      .filter((v): v is Date => v instanceof Date)
      .map((d) => d.toISOString());
    expect(instants).toEqual(
      expect.arrayContaining([
        '2026-09-29T18:30:00.000Z',
        '2026-10-29T18:30:00.000Z',
      ]),
    );
    expect(sqlOf(sales)).toMatch(/supplied_at/);
    expect(valuesOf(sales)).toContain('kurta');
    expect(valuesOf(sales)).toContain('b1');
  });
});
