import type { Prisma } from '@prisma/client';
import { readOutletBrandItem, readOutletBrandView } from './catalog-brand-view';

/**
 * RX-40: the outlet's read of its brand catalog. Every statement is built
 * through the outlet's catalog scope (own ∪ its brand, same currency) and
 * reads only this outlet's overrides; the band is the policy's, exact.
 */
function db(rows: unknown[]) {
  const calls: Prisma.Sql[] = [];
  return {
    calls,
    $queryRaw: jest.fn((sql: Prisma.Sql) => {
      calls.push(sql);
      return Promise.resolve(rows);
    }),
  };
}

const policy = {
  pricePolicy: 'band',
  priceBandPct: '10.00',
  lockedFields: ['sku', 'barcode', 'name'],
};

describe('readOutletBrandView (RX-40)', () => {
  it('reads through the catalog scope and binds this outlet', async () => {
    const d = db([
      {
        franchiseId: 'fr-1',
        brandName: 'Kurta Co',
        currency: 'INR',
        ...policy,
        itemIds: ['a', 'b'],
        hidden: [{ id: 'c', name: 'Cap' }],
      },
    ]);
    const out = await readOutletBrandView(d as never, 'biz-1');
    const sql = d.calls[0];
    expect(sql.sql).toMatch(/catalog_scope/);
    expect(sql.sql).toMatch(/c\.franchise_id IS NOT NULL/);
    expect(sql.sql).toMatch(/o\.business_id = \?/);
    expect(sql.values.filter((v) => v === 'biz-1').length).toBeGreaterThan(1);
    expect(out).toEqual({
      franchiseId: 'fr-1',
      brandName: 'Kurta Co',
      currency: 'INR',
      policy: {
        pricePolicy: 'band',
        priceBandPct: '10.00',
        lockedFields: ['barcode', 'name', 'sku'],
      },
      itemIds: ['a', 'b'],
      hidden: [{ id: 'c', name: 'Cap' }],
    });
  });

  it('is null when the outlet reads no brand catalog', async () => {
    expect(await readOutletBrandView(db([]) as never, 'biz-1')).toBeNull();
  });
});

describe('readOutletBrandItem (RX-40)', () => {
  it('shapes brand prices, overrides and the inclusive band per variant (capped at its MRP)', async () => {
    const d = db([
      {
        name: 'Kurta',
        sku: 'K-1',
        barcode: null,
        brandPrice: '1000.0000',
        mrp: '1200.0000',
        ovPrice: '950.0000',
        ovAvailable: null,
        ovHidden: false,
        ...policy,
        variants: [
          {
            id: 'v1',
            sku: 'K-1-M',
            barcode: '2000000000017',
            brandPrice: '1100.0000',
            mrp: '1150.0000',
            ovPrice: null,
            ovAvailable: false,
            ovHidden: null,
            values: { size: 'M' },
          },
        ],
      },
    ]);
    const out = await readOutletBrandItem(d as never, 'biz-1', 'item-1');
    expect(d.calls[0].sql).toMatch(/catalog_scope/);
    expect(d.calls[0].values).toEqual(
      expect.arrayContaining(['biz-1', 'item-1']),
    );
    expect(out).toMatchObject({
      id: 'item-1',
      brandPrice: '1000',
      mrp: '1200',
      price: '950',
      isAvailable: null,
      hidden: false,
      band: { min: '900', max: '1100' },
      variants: [
        {
          id: 'v1',
          brandPrice: '1100',
          mrp: '1150',
          price: null,
          isAvailable: false,
          hidden: false,
          band: { min: '990', max: '1150' },
          values: { size: 'M' },
        },
      ],
    });
  });

  it('has no band under free, locked or a locked price', async () => {
    for (const p of [
      { pricePolicy: 'free', priceBandPct: null, lockedFields: [] },
      { pricePolicy: 'locked', priceBandPct: null, lockedFields: [] },
      { pricePolicy: 'band', priceBandPct: '5', lockedFields: ['price'] },
    ]) {
      const d = db([
        {
          name: 'X',
          sku: null,
          barcode: null,
          brandPrice: '100',
          mrp: null,
          ovPrice: null,
          ovAvailable: null,
          ovHidden: null,
          ...p,
          variants: null,
        },
      ]);
      const out = await readOutletBrandItem(d as never, 'biz-1', 'i');
      expect(out?.band).toBeNull();
      expect(out?.variants).toEqual([]);
    }
  });

  it('is null for an id that is not a live brand item here', async () => {
    expect(await readOutletBrandItem(db([]) as never, 'biz-1', 'i')).toBeNull();
  });
});

describe('readOutletBrandItem MRP below the band (RX-40)', () => {
  it('offers no range when a variant MRP is under the band floor', async () => {
    const d = db([
      {
        name: 'K',
        sku: null,
        barcode: null,
        brandPrice: '1000',
        mrp: null,
        ovPrice: null,
        ovAvailable: null,
        ovHidden: null,
        ...policy,
        variants: [
          {
            id: 'v1',
            sku: null,
            barcode: null,
            brandPrice: '1000',
            mrp: '850',
            ovPrice: null,
            ovAvailable: null,
            ovHidden: null,
            values: { size: 'S' },
          },
        ],
      },
    ]);
    const out = await readOutletBrandItem(d as never, 'biz-1', 'i');
    expect(out?.band).toEqual({ min: '900', max: '1100' });
    expect(out?.variants[0]?.band).toBeNull();
  });
});
