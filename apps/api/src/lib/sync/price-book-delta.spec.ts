import { Prisma } from '@prisma/client';
import {
  isPriceBookDelta,
  materialisePriceBook,
  PRICE_BOOK_DELTA_MAX_BYTES,
  PRICE_BOOK_DELTA_MIN_BYTES,
  priceBookOf,
  readPriceBook,
  readPriceBookRow,
  recordMenuRevisionPatch,
  type PriceBook,
  type PriceBookDelta,
  type PriceBookItem,
} from './price-book';

/**
 * RX-17b: the v3 delta price book. The materialiser is pure and checked
 * here exhaustively, including a property test over random edit sequences
 * against a model of the delta writer (the SQL statement itself is checked
 * against Postgres by `test/catalog-price-book-delta.e2e-spec.ts`).
 */

type Row = { pricing: unknown; baseRevision: number | null; publishedAt: Date };

/** Canonical form: items by id (readers look items up by id), rest as is. */
function canon(b: PriceBook | null) {
  if (!b) return null;
  return {
    v: b.v,
    items: [...b.items].sort((x, y) => x.id.localeCompare(y.id)),
    modifierGroups: b.modifierGroups,
    categories: b.categories,
  };
}

/**
 * A model of `recordMenuRevisionPatch`'s statement: previous row's delta
 * (empty for a full previous book, which becomes the base) with `ids`'
 * entries replaced, appended or removed; false when it can't be written.
 */
function modelPatch(
  rows: Map<number, Row>,
  revision: number,
  previous: number,
  ids: string[],
  entries: PriceBookItem[],
  maxBytes: number,
): boolean {
  const prev = rows.get(previous);
  if (!prev || rows.has(revision)) return false;
  const base = prev.baseRevision ?? previous;
  const baseRow = rows.get(base);
  if (!baseRow || baseRow.baseRevision !== null) return false;
  const delta =
    prev.baseRevision === null
      ? { items: [] as PriceBookItem[], removed: [] as string[] }
      : (prev.pricing as PriceBookDelta);
  const want = new Set(ids);
  const nw = entries.filter((e) => want.has(e.id));
  const byId = new Map(nw.map((e) => [e.id, e]));
  const items: PriceBookItem[] = [];
  for (const e of delta.items) {
    const n = byId.get(e.id);
    if (n) items.push(n);
    else if (!want.has(e.id)) items.push(e);
  }
  for (const e of nw)
    if (!delta.items.some((o) => o.id === e.id)) items.push(e);
  const removed = new Set(delta.removed.filter((r) => !byId.has(r)));
  for (const i of ids) if (!byId.has(i)) removed.add(i);
  const pricing: PriceBookDelta = {
    v: 3,
    base,
    items,
    removed: [...removed].sort(),
  };
  if (JSON.stringify(pricing).length > maxBytes) return false;
  rows.set(revision, { pricing, baseRevision: base, publishedAt: new Date() });
  return true;
}

/** A tiny deterministic PRNG so a failing sequence can be replayed. */
function prng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

type MenuItem = {
  id: string;
  name: string;
  price: number;
  categoryId: string;
  isAvailable: boolean;
  variants?: { id: string; price?: number; values: Record<string, string> }[];
  variantAxes?: { key: string }[];
};

describe('materialisePriceBook (RX-17b v3)', () => {
  const base: PriceBook = {
    v: 1,
    items: [
      { id: 'a', name: 'A', price: 10 },
      { id: 'b', name: 'B', price: 20 },
      { id: 'c', name: 'C', price: 30 },
    ],
    modifierGroups: [{ id: 'g', name: 'G', options: [] }],
    categories: [{ id: 'k', requiresKitchen: true }],
  };

  it('returns a v1/v2 book exactly as stored (old books replay unchanged)', () => {
    expect(materialisePriceBook(base)).toBe(base);
    const v2 = { ...base, v: 2 as const };
    expect(materialisePriceBook(v2, undefined)).toBe(v2);
  });

  it('applies a delta: replace in place, drop removed, append new, base groups and categories', () => {
    const delta: PriceBookDelta = {
      v: 3,
      base: 4,
      items: [
        { id: 'b', name: 'B', price: 25 },
        { id: 'd', name: 'D', price: 40 },
      ],
      removed: ['c'],
    };
    expect(materialisePriceBook(delta, base)).toEqual({
      v: 1,
      items: [
        { id: 'a', name: 'A', price: 10 },
        { id: 'b', name: 'B', price: 25 },
        { id: 'd', name: 'D', price: 40 },
      ],
      modifierGroups: base.modifierGroups,
      categories: base.categories,
    });
  });

  it('v is 2 once an item has variants (from the base or the delta), 1 when the last goes', () => {
    const withVariant: PriceBookItem = {
      id: 'b',
      name: 'B',
      price: 20,
      variants: [{ id: 'v1', price: 21 }],
    };
    expect(
      materialisePriceBook(
        { v: 3, base: 1, items: [withVariant], removed: [] },
        base,
      )?.v,
    ).toBe(2);
    const v2base: PriceBook = { ...base, v: 2, items: [withVariant] };
    expect(
      materialisePriceBook(
        {
          v: 3,
          base: 1,
          items: [{ id: 'b', name: 'B', price: 20 }],
          removed: [],
        },
        v2base,
      )?.v,
    ).toBe(1);
  });

  it('a delta without a full base is not materialised (null: the revision counts as not kept)', () => {
    const delta: PriceBookDelta = { v: 3, base: 1, items: [], removed: [] };
    expect(materialisePriceBook(delta)).toBeNull();
    expect(materialisePriceBook(delta, null)).toBeNull();
    expect(materialisePriceBook(delta, delta)).toBeNull();
    expect(materialisePriceBook({ v: 9 })).toBeNull();
    expect(materialisePriceBook('nope')).toBeNull();
  });

  it('isPriceBookDelta tells the stored shapes apart', () => {
    expect(isPriceBookDelta(base)).toBe(false);
    expect(isPriceBookDelta({ v: 3, base: 1, items: [], removed: [] })).toBe(
      true,
    );
    expect(isPriceBookDelta({ v: 3, base: '1', items: [], removed: [] })).toBe(
      false,
    );
  });

  it('property: for random edit sequences, every revision materialises to the full assembly at that revision', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const rnd = prng(seed);
      const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
      let next = 0;
      const menu: {
        items: MenuItem[];
        categories: { id: string; requiresKitchen: boolean }[];
        modifierGroups: { id: string; name: string; options: unknown[] }[];
      } = {
        items: Array.from({ length: 8 }, () => ({
          id: `i${next++}`,
          name: `Item ${next}`,
          price: 100,
          categoryId: 'k1',
          isAvailable: true,
        })),
        categories: [{ id: 'k1', requiresKitchen: true }],
        modifierGroups: [{ id: 'g1', name: 'Extras', options: [] }],
      };
      const rows = new Map<number, Row>();
      const truth = new Map<number, PriceBook>();
      // Small cap and rebuild period so both paths run often.
      const cap = 200 + Math.floor(rnd() * 1500);
      const rebuildEvery = 3 + Math.floor(rnd() * 8);
      const full = (rev: number) => {
        rows.set(rev, {
          pricing: priceBookOf(menu),
          baseRevision: null,
          publishedAt: new Date(),
        });
      };
      let rev = 1;
      full(rev);
      truth.set(rev, priceBookOf(menu));
      for (let step = 0; step < 40; step++) {
        const changed = new Set<string>();
        let shared = false;
        const op = rnd();
        if (op < 0.35 && menu.items.length) {
          for (let k = 0; k < 1 + Math.floor(rnd() * 3); k++) {
            const it = pick(menu.items);
            it.price = Math.round(rnd() * 1000);
            changed.add(it.id);
          }
        } else if (op < 0.45) {
          const it: MenuItem = {
            id: `i${next++}`,
            name: `New ${next}`,
            price: Math.round(rnd() * 500),
            categoryId: 'k1',
            isAvailable: true,
          };
          menu.items.splice(Math.floor(rnd() * menu.items.length), 0, it);
          changed.add(it.id);
        } else if (op < 0.55 && menu.items.length > 1) {
          const i = Math.floor(rnd() * menu.items.length);
          changed.add(menu.items[i].id);
          menu.items.splice(i, 1);
        } else if (op < 0.7 && menu.items.length) {
          const it = pick(menu.items);
          if (it.variants) {
            delete it.variants;
            delete it.variantAxes;
          } else {
            it.variantAxes = [{ key: 'size' }];
            it.variants = ['S', 'M', 'L'].map((v, j) => ({
              id: `${it.id}-${v}`,
              values: { size: v },
              ...(j ? { price: it.price + j * 10 } : {}),
            }));
          }
          changed.add(it.id);
        } else if (op < 0.78 && menu.items.length) {
          pick(menu.items).isAvailable = rnd() < 0.5;
          changed.clear();
          for (const i of menu.items) changed.add(i.id); // over-report: harmless
        } else if (op < 0.85) {
          menu.categories[0].requiresKitchen =
            !menu.categories[0].requiresKitchen;
          shared = true;
        } else if (op < 0.9) {
          // An item removed and re-added under the same id.
          const it = pick(menu.items);
          if (it) {
            menu.items = menu.items.filter((x) => x !== it);
            changed.add(it.id);
            const prev = rev;
            rev += 1;
            const ok = modelPatch(rows, rev, prev, [it.id], [], cap);
            if (!ok) full(rev);
            truth.set(rev, priceBookOf(menu));
            menu.items.push({ ...it, price: it.price + 1 });
          }
        }
        // else: a no-op revision (change set empty).
        const prev = rev;
        rev += 1;
        const ids = [...changed];
        const entries = priceBookOf({
          items: menu.items.filter((i) => changed.has(i.id)),
        }).items;
        const ok =
          !shared &&
          rev % rebuildEvery !== 0 &&
          modelPatch(rows, rev, prev, ids, entries, cap);
        if (!ok) full(rev);
        truth.set(rev, priceBookOf(menu));
        // Every revision written so far still replays to its own truth.
        for (const [r, book] of truth) {
          const row = rows.get(r)!;
          const got = materialisePriceBook(
            row.pricing,
            row.baseRevision === null
              ? undefined
              : rows.get(row.baseRevision)?.pricing,
          );
          if (JSON.stringify(canon(got)) !== JSON.stringify(canon(book))) {
            throw new Error(`seed ${seed} step ${step} revision ${r} differs`);
          }
        }
      }
      // Some deltas were written (the property isn't vacuous).
      expect([...rows.values()].some((r) => r.baseRevision !== null)).toBe(
        true,
      );
    }
  });
});

describe('readPriceBookRow (RX-17b)', () => {
  const at = new Date('2026-10-26T05:00:00Z');
  const book = priceBookOf({
    items: [
      { id: 'a', name: 'A', price: 10 },
      { id: 'b', name: 'B', price: 20 },
    ],
  });
  const fakeDb = (rows: Record<number, Row>) => {
    const calls: { businessId: string; revision: number }[] = [];
    return {
      calls,
      db: {
        menuRevision: {
          findUnique: jest.fn(
            ({
              where,
            }: {
              where: {
                businessId_revision: { businessId: string; revision: number };
              };
            }) => {
              const k = where.businessId_revision;
              calls.push(k);
              const r = k.businessId === 'biz-1' ? rows[k.revision] : undefined;
              return Promise.resolve(
                r
                  ? {
                      revision: k.revision,
                      publishedAt: r.publishedAt,
                      pricing: r.pricing,
                      baseRevision: r.baseRevision,
                    }
                  : null,
              );
            },
          ),
        },
      },
    };
  };

  it('a full row: one read, as stored', async () => {
    const f = fakeDb({
      5: { pricing: book, baseRevision: null, publishedAt: at },
    });
    expect(await readPriceBookRow(f.db as never, 'biz-1', 5)).toEqual({
      revision: 5,
      publishedAt: at,
      pricing: book,
    });
    expect(f.calls).toEqual([{ businessId: 'biz-1', revision: 5 }]);
  });

  it('a delta row: its base read in the same business, materialised, the row stamp kept', async () => {
    const later = new Date('2026-10-26T06:00:00Z');
    const f = fakeDb({
      5: { pricing: book, baseRevision: null, publishedAt: at },
      7: {
        pricing: {
          v: 3,
          base: 5,
          items: [{ id: 'b', name: 'B', price: 22 }],
          removed: ['a'],
        },
        baseRevision: 5,
        publishedAt: later,
      },
    });
    const row = await readPriceBookRow(f.db as never, 'biz-1', 7);
    expect(row).toEqual({
      revision: 7,
      publishedAt: later,
      pricing: {
        v: 1,
        items: [{ id: 'b', name: 'B', price: 22 }],
        modifierGroups: [],
        categories: [],
      },
    });
    expect(f.calls).toEqual([
      { businessId: 'biz-1', revision: 7 },
      { businessId: 'biz-1', revision: 5 },
    ]);
    expect(await readPriceBook(f.db as never, 'biz-1', 7)).toEqual(
      row!.pricing,
    );
  });

  it('missing row, missing base, or a base that is itself a delta = null', async () => {
    const delta = { v: 3, base: 5, items: [], removed: [] };
    expect(
      await readPriceBookRow(fakeDb({}).db as never, 'biz-1', 1),
    ).toBeNull();
    expect(
      await readPriceBookRow(
        fakeDb({ 7: { pricing: delta, baseRevision: 5, publishedAt: at } })
          .db as never,
        'biz-1',
        7,
      ),
    ).toBeNull();
    expect(
      await readPriceBookRow(
        fakeDb({
          5: { pricing: book, baseRevision: 3, publishedAt: at },
          7: { pricing: delta, baseRevision: 5, publishedAt: at },
        }).db as never,
        'biz-1',
        7,
      ),
    ).toBeNull();
  });

  it('another business never reads this one (tenant): its revisions are not found', async () => {
    const f = fakeDb({
      5: { pricing: book, baseRevision: null, publishedAt: at },
    });
    expect(await readPriceBookRow(f.db as never, 'biz-2', 5)).toBeNull();
  });
});

describe('recordMenuRevisionPatch v3 statement (RX-17b)', () => {
  it('sends one entry per id (the first), only for named ids', async () => {
    const tx = { $executeRaw: jest.fn().mockResolvedValue(1) };
    await recordMenuRevisionPatch(
      tx as never,
      'biz-1',
      5,
      4,
      ['a'],
      [
        { id: 'a', name: 'First', price: 1 },
        { id: 'a', name: 'Second', price: 2 },
        { id: 'z', name: 'Not named', price: 3 },
      ],
    );
    const [strings, ...parts] = tx.$executeRaw.mock.calls[0] as [
      string[],
      ...unknown[],
    ];
    const { values } = Prisma.sql(strings, ...(parts as never[]));
    const json = values.find(
      (v) => typeof v === 'string' && v.startsWith('[{'),
    ) as string;
    expect(JSON.parse(json)).toEqual([{ id: 'a', name: 'First', price: 1 }]);
  });

  it('over the size limit: a second statement writes the full book from the base and the delta, as a new base', async () => {
    const tx = {
      $executeRaw: jest.fn().mockResolvedValueOnce(0).mockResolvedValueOnce(1),
    };
    expect(
      await recordMenuRevisionPatch(tx as never, 'biz-1', 9, 8, ['a'], []),
    ).toBe(true);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
    const [strings, ...parts] = tx.$executeRaw.mock.calls[1] as [
      string[],
      ...unknown[],
    ];
    const { sql, values } = Prisma.sql(strings, ...(parts as never[]));
    expect(sql).toMatch(/basebook AS[\s\S]*b\."base_revision" IS NULL/);
    expect(sql).toContain(
      "'modifierGroups', basebook.\"pricing\"->'modifierGroups'",
    );
    // Written as a full book: base_revision NULL.
    expect(sql).toMatch(/\?::jsonb, NULL\s+FROM basebook/);
    expect(values.filter((v) => v === 'biz-1').length).toBeGreaterThanOrEqual(
      3,
    );
  });

  it('writes a delta row with base_revision, capped, never reading a full previous book', async () => {
    const tx = { $executeRaw: jest.fn().mockResolvedValue(1) };
    const ok = await recordMenuRevisionPatch(
      tx as never,
      'biz-1',
      12,
      11,
      ['i-1'],
      [{ id: 'i-1', name: 'X', price: 5 }],
      ['i-1'],
    );
    expect(ok).toBe(true);
    const [strings, ...parts] = tx.$executeRaw.mock.calls[0] as [
      string[],
      ...unknown[],
    ];
    const flat = Prisma.sql(strings, ...(parts as never[]));
    const sql = flat.sql;
    const values = flat.values;
    expect(sql).toContain('"base_revision"');
    expect(sql).toContain(
      `CASE WHEN p."base_revision" IS NULL THEN NULL ELSE p."pricing" END`,
    );
    expect(sql).toMatch(/'v', 3/);
    expect(sql).toMatch(
      /octet_length\(book\.pricing::text\)\s*<= LEAST\(\?::int,\s*GREATEST\(book\.base_bytes, \?::int\)\)/,
    );
    expect(sql).toContain('pg_column_size(b."pricing") AS base_bytes');
    expect(values).toContain(PRICE_BOOK_DELTA_MAX_BYTES);
    expect(values).toContain(PRICE_BOOK_DELTA_MIN_BYTES);
    // Under the limit: one statement, no full book built.
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    // The base must be a full book of the same business.
    expect(sql).toMatch(
      /b\."business_id" = \?[\s\S]*b\."base_revision" IS NULL/,
    );
    expect(values.filter((v) => v === 'biz-1')).toHaveLength(3);
  });
});
