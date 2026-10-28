import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  MenuStockReadService,
  foldSales,
  inDisplayUnit,
  summariseStock,
  type StockLink,
} from './menu-stock-reads.service';

const D = (v: number | string) => new Prisma.Decimal(v);
const link = (
  menuItemId: string,
  optionId: string | null,
  onHand: number,
  unit = 'piece',
): StockLink => ({ menuItemId, optionId, onHand: D(onHand), unit });

/** The SQL text of a `$queryRaw` call's first argument. */
const sqlOf = (call: unknown[]): string => (call[0] as Prisma.Sql).sql;
const valuesOf = (call: unknown[]): unknown[] => (call[0] as Prisma.Sql).values;

describe('summariseStock (UI-4b Products list stock)', () => {
  it('sums the current variants’ links and counts the sold-out ones', () => {
    const out = summariseStock(
      [{ id: 'kurta', variants: [{ id: 'm' }, { id: 'l' }, { id: 'xl' }] }],
      [link('kurta', 'm', 5), link('kurta', 'l', 0), link('kurta', 'xl', -1)],
    );
    expect(out).toEqual([
      {
        menuItemId: 'kurta',
        variants: 3,
        linked: 3,
        onHand: '4.000',
        unit: 'piece',
        soldOut: 2,
      },
    ]);
  });

  it('ignores a deleted variant’s recipe and the item link of a variant item', () => {
    const [row] = summariseStock(
      [{ id: 'kurta', variants: [{ id: 'm' }] }],
      [link('kurta', 'm', 2), link('kurta', 'gone', 9), link('kurta', null, 7)],
    );
    expect(row).toMatchObject({ linked: 1, onHand: '2.000', soldOut: 0 });
  });

  it('a plain item counts its own link; items with no link are left out', () => {
    const out = summariseStock(
      [
        { id: 'belt', variants: [] },
        { id: 'dosa', variants: null },
      ],
      [link('belt', null, 0)],
    );
    expect(out).toEqual([
      {
        menuItemId: 'belt',
        variants: 0,
        linked: 1,
        onHand: '0.000',
        unit: 'piece',
        soldOut: 1,
      },
    ]);
  });

  it('no shared unit → null, never a mixed sum label', () => {
    const [row] = summariseStock(
      [{ id: 'set', variants: [{ id: 'a' }, { id: 'b' }] }],
      [link('set', 'a', 1, 'piece'), link('set', 'b', 2, 'pair')],
    );
    expect(row.unit).toBeNull();
  });
});

describe('inDisplayUnit', () => {
  it('base units become the display unit; an unknown unit stays in base', () => {
    expect(inDisplayUnit('5000', 'g', 'kg')).toEqual({
      onHand: D(5),
      unit: 'kg',
    });
    expect(inDisplayUnit('3', 'pc', 'piece')).toEqual({
      onHand: D(3),
      unit: 'piece',
    });
    expect(inDisplayUnit('12', 'pc', 'crate')).toEqual({
      onHand: D(12),
      unit: 'pc',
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

  it('stockSummary: one recipes statement scoped to the business, plus the reader', async () => {
    const s = setup();
    s.reader.items.mockResolvedValue({
      items: [{ id: 'kurta', variants: [{ id: 'm' }] }],
    });
    s.prisma.$queryRaw.mockResolvedValue([
      {
        menu_item_id: 'kurta',
        option_id: 'm',
        owner_type: 'catalog_option',
        on_hand: '3',
        base_unit: 'pc',
        unit: 'piece',
      },
    ]);
    const out = await s.service.stockSummary('b1', ['kurta']);
    expect(out).toEqual([
      expect.objectContaining({
        menuItemId: 'kurta',
        onHand: '3.000',
        soldOut: 0,
      }),
    ]);
    expect(s.reader.items).toHaveBeenCalledWith('b1', ['kurta']);
    expect(s.prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const call = s.prisma.$queryRaw.mock.calls[0] as unknown[];
    expect(sqlOf(call)).toContain('r.business_id = ');
    expect(sqlOf(call)).toContain('l.business_id = ');
    expect(sqlOf(call)).toContain('i.business_id = l.business_id');
    expect(
      valuesOf(call).filter((v) => v === 'b1').length,
    ).toBeGreaterThanOrEqual(2);
    // Quantities only: no cost or value column is read.
    expect(sqlOf(call)).not.toMatch(/avg_cost|total_value|cost_per_unit/);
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
