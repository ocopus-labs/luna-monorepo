/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- loose JSON fixtures */
import { priceSubmittedLines } from '@ocopus/domain';
import { priceBookOf } from 'src/lib/sync/price-book';
import { canonicalRows } from './catalog-backfill';
import { cartsFor, comparePricing } from './catalog-pricing-parity';
import { canonicalMenu, diffValues, menuDiff } from './catalog-normalise';
import {
  assembleMenu,
  effectiveRowSet,
  explodeMenu,
  mergeRowSets,
  menuResponseOf,
  type OverrideRow,
  type RowSet,
} from './catalog-shape';
import { planRowWrite } from './catalog-writer';

/**
 * CAT-9 (foundations plan §3.3, §3.8): variants as catalog rows. They round
 * trip through explode → assemble, their codes are registered with the
 * items' (one namespace), outlet overrides reach them, the price book
 * carries them (v2), and an edit of one variant is a versioned row update.
 */

type Json = Record<string, any>;
const T0 = '2026-09-10T10:00:00.000Z';
const HEAD = { revision: 4, menuVersion: 1 };
const ctx = (catalogId = 'cat-1') => ({
  businessId: 'biz-1',
  catalogId,
  head: HEAD,
  now: '2026-10-25T00:00:00.000Z',
});

const cat = {
  id: 'c-1',
  name: 'Wear',
  sortOrder: 1,
  isActive: true,
  createdAt: T0,
  updatedAt: T0,
};
const tee = (extra: Json = {}): Json => ({
  id: 'tee',
  name: 'Tee',
  price: 999,
  mrp: 1299,
  categoryId: 'c-1',
  isAvailable: true,
  sortOrder: 1,
  barcode: '8900000000017',
  taxCode: '6109',
  createdAt: T0,
  updatedAt: T0,
  variantAxes: [
    { key: 'size', label: 'Size' },
    { key: 'colour', label: 'Colour' },
  ],
  variants: [
    {
      id: 'v-m',
      values: { size: 'M', colour: 'Navy' },
      sku: 'TEE-NV-M',
      barcode: '2000000000015',
      sortOrder: 0,
    },
    {
      id: 'v-xl',
      values: { size: 'XL', colour: 'Navy' },
      price: 1099,
      mrp: 1399,
      sortOrder: 1,
    },
    {
      id: 'v-s',
      values: { size: 'S', colour: 'Red' },
      isAvailable: false,
      sortOrder: 2,
    },
  ],
  ...extra,
});
const blob = (items: Json[] = [tee()]) => ({ categories: [cat], items });

describe('CAT-9 variants as catalog rows', () => {
  it('round trips: rows, wire, price book (v2) and a stable fixpoint', () => {
    const ex = explodeMenu(blob(), ctx());
    expect(ex.leftovers).toEqual([]);
    expect(ex.rows.itemAxes).toEqual([
      {
        catalogId: 'cat-1',
        itemId: 'tee',
        key: 'size',
        label: 'Size',
        position: 0,
      },
      {
        catalogId: 'cat-1',
        itemId: 'tee',
        key: 'colour',
        label: 'Colour',
        position: 1,
      },
    ]);
    expect(
      ex.rows.variants.map((v) => [v.id, v.price, v.mrp, v.isAvailable]),
    ).toEqual([
      ['v-m', undefined, undefined, undefined],
      ['v-xl', '1099', '1399', undefined],
      ['v-s', undefined, undefined, false],
    ]);
    expect(ex.rows.variantValues).toHaveLength(6);
    const out = assembleMenu(ex.rows);
    expect(menuDiff(menuResponseOf(blob(), HEAD), out)).toEqual([]);
    expect(out.items[0].variants[1]).toEqual({
      id: 'v-xl',
      values: { colour: 'Navy', size: 'XL' },
      price: 1099,
      mrp: 1399,
      sortOrder: 1,
    });
    const book = priceBookOf(out);
    expect(book.v).toBe(2);
    expect(
      diffValues(canonicalMenu(priceBookOf(blob())), canonicalMenu(book)),
    ).toEqual([]);
    expect(canonicalRows(explodeMenu(out, ctx()).rows)).toBe(
      canonicalRows(ex.rows),
    );
  });

  it('a menu without variants keeps a v1 price book, byte for byte', () => {
    const plain = blob([tee({ variantAxes: undefined, variants: undefined })]);
    const book = priceBookOf(assembleMenu(explodeMenu(plain, ctx()).rows));
    expect(book.v).toBe(1);
    expect(JSON.stringify(book)).not.toContain('variant');
    expect(book.items[0]).not.toHaveProperty('mrp');
  });

  it('registers variant codes beside item codes, one namespace (G4)', () => {
    const ex = explodeMenu(blob(), ctx());
    expect(
      ex.rows.codes.map((c) => [c.kind, c.code, c.targetKind, c.targetId]),
    ).toEqual([
      ['barcode', '8900000000017', 'item', 'tee'],
      ['barcode', '2000000000015', 'variant', 'v-m'],
      ['sku', 'TEE-NV-M', 'variant', 'v-m'],
    ]);
    // A variant reusing the item's barcode loses it (a 409 at write time).
    const clash = explodeMenu(
      blob([
        tee({
          variants: [
            {
              id: 'v-m',
              values: { size: 'M', colour: 'Navy' },
              barcode: '8900000000017',
              sortOrder: 0,
            },
          ],
        }),
      ]),
      ctx(),
    );
    expect(clash.leftovers.map((l) => l.reason)).toEqual(['G4-duplicate-code']);
  });

  it('drops values on axes the item does not list, and duplicate variant ids', () => {
    const ex = explodeMenu(
      blob([
        tee({
          variants: [
            {
              id: 'v-m',
              values: { size: 'M', colour: 'Navy', fit: 'Slim' },
              sortOrder: 0,
            },
            { id: 'v-m', values: { size: 'L', colour: 'Navy' }, sortOrder: 1 },
          ],
        }),
      ]),
      ctx(),
    );
    expect(ex.leftovers.map((l) => l.reason).sort()).toEqual([
      'G1-duplicate-id',
      'dangling-reference',
    ]);
    expect(ex.rows.variants).toHaveLength(1);
  });

  it('applies outlet overrides to variants; all variants hidden hides the item', () => {
    const { rows } = explodeMenu(blob(), ctx());
    const base = { businessId: 'biz-1', catalogId: 'cat-1', hidden: false };
    const ov: OverrideRow[] = [
      { ...base, targetKind: 'variant', targetId: 'v-m', price: '949' },
      { ...base, targetKind: 'variant', targetId: 'v-s', hidden: true },
      { ...base, targetKind: 'variant', targetId: 'v-xl', isAvailable: false },
    ];
    const out = assembleMenu(rows, ov);
    expect(
      out.items[0].variants.map((v) => [v.id, v.price, v.isAvailable]),
    ).toEqual([
      ['v-m', 949, undefined],
      ['v-xl', 1099, false],
    ]);
    // Never a plain item sold at the item price.
    const allHidden = ['v-m', 'v-xl', 'v-s'].map((id): OverrideRow => ({
      ...base,
      targetKind: 'variant',
      targetId: id,
      hidden: true,
    }));
    expect(assembleMenu(rows, allHidden).items).toEqual([]);
  });

  it('an item price override reaches variants without their own price', () => {
    const { rows } = explodeMenu(blob(), ctx());
    const out = assembleMenu(rows, [
      {
        businessId: 'biz-1',
        catalogId: 'cat-1',
        targetKind: 'item',
        targetId: 'tee',
        price: '899',
        hidden: false,
      },
    ]);
    const lines = priceSubmittedLines(out, [
      { menuItemId: 'tee', variantId: 'v-m', quantity: 1 },
      { menuItemId: 'tee', variantId: 'v-xl', quantity: 1 },
    ]);
    expect(lines.map((l) => l.basePrice)).toEqual([899, 1099]);
  });

  it('LOC-1: a brand item whose variant code a local item carries is dropped (local wins)', () => {
    const local = explodeMenu(
      blob([
        {
          id: 'own',
          name: 'Own tee',
          price: 500,
          categoryId: 'c-1',
          sortOrder: 1,
          barcode: '2000000000015',
          createdAt: T0,
          updatedAt: T0,
        },
      ]),
      ctx('cat-local'),
    ).rows;
    const brand = explodeMenu(
      {
        categories: [{ ...cat, id: 'c-b' }],
        items: [tee({ categoryId: 'c-b', barcode: undefined })],
      },
      { ...ctx('cat-brand'), scopeKey: 'f:fr-1' },
    ).rows;
    const eff = effectiveRowSet(mergeRowSets(local, brand), 'cat-local');
    expect(eff.items.map((i) => i.id)).toEqual(['own']);
    expect(eff.variants).toEqual([]);
    expect(eff.variantValues).toEqual([]);
    expect(eff.itemAxes).toEqual([]);
  });

  it('editing one variant is one versioned UPDATE; removing one deletes its rows', () => {
    const before: RowSet = explodeMenu(blob(), ctx()).rows;
    for (const v of before.variants) v.version = 3;
    const edited = blob([
      tee({
        variants: [
          {
            id: 'v-m',
            values: { size: 'M', colour: 'Navy' },
            sku: 'TEE-NV-M',
            barcode: '2000000000015',
            price: 949,
            sortOrder: 0,
          },
          {
            id: 'v-xl',
            values: { size: 'XL', colour: 'Navy' },
            price: 1099,
            mrp: 1399,
            sortOrder: 1,
          },
        ],
      }),
    ]);
    const plan = planRowWrite(
      before,
      explodeMenu(edited, ctx()).rows,
      ctx().now,
    );
    expect(plan.diff.variants.update).toEqual([
      expect.objectContaining({
        version: 3,
        row: expect.objectContaining({ id: 'v-m', price: '949' }),
      }),
    ]);
    expect(plan.diff.variants.delete.map((v) => v.id)).toEqual(['v-s']);
    expect(plan.diff.variantValues.delete).toHaveLength(2);
    expect(plan.diff.items.update).toEqual([]);
    expect(
      assembleMenu(plan.rows).items[0].variants.find((v) => v.id === 'v-m'),
    ).toMatchObject({
      price: 949,
      version: 4,
    });
  });
});

describe('CAT-9 pricing parity covers variants', () => {
  it('cartsFor emits a cart per variant, and a variant price drift is caught', () => {
    const menu = assembleMenu(explodeMenu(blob(), ctx()).rows);
    const carts = cartsFor(menu);
    expect(
      carts
        .flat()
        .filter((l) => l.variantId)
        .map((l) => l.variantId),
    ).toEqual(['v-m', 'v-xl', 'v-s']);
    expect(comparePricing(menu, menu, carts).mismatches).toEqual([]);
    const drifted = assembleMenu(explodeMenu(blob(), ctx()).rows, [
      {
        businessId: 'biz-1',
        catalogId: 'cat-1',
        targetKind: 'variant',
        targetId: 'v-xl',
        price: '1199',
        hidden: false,
      },
    ]);
    expect(
      comparePricing(menu, drifted, carts).mismatches.length,
    ).toBeGreaterThan(0);
  });
});
