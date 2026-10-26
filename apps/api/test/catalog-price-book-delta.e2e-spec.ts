/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion -- real-DB test: narrowing after expects */
// RX-17b (retail-erp-plan §6 Lane C row 17): the v3 delta price book against
// a REAL database (pos_test), through the real Menu and variant services and
// the real delta statement.
//
// Property: for random edit sequences (narrowed item / variant / bulk edits,
// full writes, adds, deletes, a category kitchen flag), after every write the
// head's stored book, materialised (`readPriceBook`), equals the full
// assembly (`priceBookOf` of what GET menu serves) at that revision; at the
// end every revision written still replays to the book it had; deltas were
// written (and are small), bases are full books; the retention sweep keeps
// the base of a kept delta, so the head still materialises.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/catalog-price-book-delta.e2e-spec.ts --forceExit
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Logger } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { MenuService } from 'src/modules/menu/menu.service';
import { MenuVariantService } from 'src/modules/menu/menu-variant.service';
import {
  CatalogReader,
  CatalogRepository,
  menuDataOf,
  readMenu,
} from 'src/modules/catalog';
import { canonicalMenu } from 'src/modules/catalog/catalog-normalise';
import { ChangeFeedRetentionService } from 'src/modules/sync-state/change-feed-retention.service';
import { AuditLogService } from 'src/lib/common';
import {
  priceBookOf,
  readPriceBook,
  recordMenuRevision,
  type PriceBook,
} from 'src/lib/sync/price-book';
import { seedCatalogFromBlob } from './helpers/seed-catalog';
import { purgeBusinesses } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const SEEDS = Number(process.env.PRICE_BOOK_DELTA_SEEDS ?? 2);
const STEPS = Number(process.env.PRICE_BOOK_DELTA_STEPS ?? 45);

const BLOB = {
  categories: [
    { id: 'c-wear', name: 'Wear', isActive: true, requiresKitchen: false },
    { id: 'c-acc', name: 'Accessories', isActive: true },
  ],
  items: [
    ...Array.from({ length: 10 }, (_, i) => ({
      id: `p${i}`,
      categoryId: i < 5 ? 'c-wear' : 'c-acc',
      name: `Plain ${i}`,
      price: 100 + i,
      isAvailable: true,
    })),
    {
      id: 's1',
      categoryId: 'c-wear',
      name: 'Style 1',
      price: 999,
      mrp: 1299,
      variantAxes: [{ key: 'size', label: 'Size' }],
      variants: ['S', 'M', 'L', 'XL'].map((size, a) => ({
        id: `s1-${size}`,
        values: { size },
        sortOrder: a,
        ...(size === 'XL' && { price: 1099 }),
      })),
    },
  ],
  modifierGroups: [],
  groups: [],
};

/** A tiny deterministic PRNG so a failing sequence can be replayed. */
function prng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

d('RX-17b: delta price book = full assembly on pos_test', () => {
  let prisma: PrismaService;
  let menu: MenuService;
  let variants: MenuVariantService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businesses: string[] = [];

  const full = async (id: string) => {
    const m = await readMenu(prisma, id);
    return { revision: m.revision, book: priceBookOf(menuDataOf(m)) };
  };
  const same = (a: PriceBook | null, b: PriceBook) => {
    expect(a).not.toBeNull();
    expect(a!.v).toBe(b.v);
    expect(canonicalMenu(a)).toEqual(canonicalMenu(b));
  };

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    const repo = new CatalogRepository(prisma);
    const reader = new CatalogReader(prisma);
    const emitter = { emit: () => true } as never;
    menu = new MenuService(
      prisma,
      {
        uploadImage: () => Promise.resolve({ url: 'https://cdn/x.webp' }),
      } as never,
      {
        saveLegacyIngredients: () => Promise.resolve(undefined),
        deleteForMenuItem: () => Promise.resolve(undefined),
        deleteForOptions: () => Promise.resolve(undefined),
      } as never,
      { create: () => Promise.resolve(undefined) } as never,
      emitter,
      repo,
      reader,
    );
    variants = new MenuVariantService(
      repo,
      reader,
      new AuditLogService(prisma),
      emitter,
    );
    await prisma.user.create({
      data: { id: ownerId, email: `pbd-${run}@example.test`, name: 'Owner' },
    });
  }, 120_000);

  afterAll(async () => {
    if (!prisma) return;
    await purgeBusinesses(prisma, businesses);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  it.each(Array.from({ length: SEEDS }, (_, i) => i + 1))(
    'random edit sequence (seed %i): every revision materialises to the full assembly',
    async (seed) => {
      const rnd = prng(seed * 7919);
      const id = randomUUID();
      businesses.push(id);
      await prisma.business.create({
        data: {
          id,
          name: `PBD ${run}`,
          slug: `pbd-${id.slice(0, 8)}-${run}`,
          type: 'retail',
          ownerId,
          address: {},
          contact: {},
          businessInfo: {},
          settings: {},
        },
      });
      const head = await seedCatalogFromBlob(prisma, id, BLOB);
      await recordMenuRevision(
        prisma,
        id,
        head.revision,
        menuDataOf(await readMenu(prisma, id)),
      );
      const truth = new Map<number, PriceBook>();
      let added = 0;
      const items = async () => (await readMenu(prisma, id)).items;
      const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
      for (let step = 0; step < STEPS; step++) {
        const list = (await items()).filter((i) => !i.variants?.length);
        const op = rnd();
        const kill = rnd() < 0.15; // the full write path
        if (kill) process.env.CATALOG_NARROW_WRITES = 'off';
        try {
          if (op < 0.3 && list.length) {
            await menu.updateItem(
              id,
              pick(list).id,
              { price: 50 + Math.floor(rnd() * 900) } as never,
              ownerId,
            );
          } else if (op < 0.45) {
            const v = pick(['s1-S', 's1-M', 's1-L', 's1-XL']);
            await variants.updateVariant(
              id,
              's1',
              v,
              rnd() < 0.7
                ? ({ price: 900 + Math.floor(rnd() * 400) } as never)
                : ({ isAvailable: rnd() < 0.5 } as never),
              ownerId,
            );
          } else if (op < 0.55 && list.length > 2) {
            await menu.bulkUpdatePrices(
              id,
              ownerId,
              [...new Set([pick(list).id, pick(list).id])].map((itemId) => ({
                itemId,
                newPrice: 10 + Math.floor(rnd() * 500),
              })),
            );
          } else if (op < 0.65) {
            await menu.createItem(
              id,
              {
                name: `Added ${seed}-${++added}`,
                price: 10 + Math.floor(rnd() * 500),
                categoryId: rnd() < 0.5 ? 'c-wear' : 'c-acc',
              } as never,
              ownerId,
            );
          } else if (op < 0.72 && list.length > 4) {
            await menu.deleteItem(id, pick(list).id, ownerId);
          } else if (op < 0.82 && list.length) {
            await menu.toggleItemAvailability(id, pick(list).id, ownerId);
          } else if (op < 0.88) {
            const cat = await menu.getCategoryById(id, 'c-acc');
            await menu.updateCategory(
              id,
              'c-acc',
              { requiresKitchen: !cat.requiresKitchen } as never,
              ownerId,
            );
          } else if (list.length) {
            await menu.updateItem(
              id,
              pick(list).id,
              { name: `Renamed ${step}` } as never,
              ownerId,
            );
          }
        } finally {
          delete process.env.CATALOG_NARROW_WRITES;
        }
        const now = await full(id);
        same(await readPriceBook(prisma, id, now.revision), now.book);
        truth.set(now.revision, now.book);
      }
      // Every revision written still replays to the book it had.
      for (const [rev, book] of truth) {
        same(await readPriceBook(prisma, id, rev), book);
      }
      const rows = await prisma.$queryRaw<
        {
          revision: number;
          base_revision: number | null;
          base_is_full: boolean | null;
          bytes: number;
        }[]
      >`SELECT r.revision, r.base_revision, (b.base_revision IS NULL AND b.revision IS NOT NULL) AS base_is_full,
               octet_length(r.pricing::text) AS bytes
          FROM menu_revisions r
          LEFT JOIN menu_revisions b ON b.business_id = r.business_id AND b.revision = r.base_revision
         WHERE r.business_id = ${id} ORDER BY r.revision`;
      const deltas = rows.filter((r) => r.base_revision !== null);
      expect(deltas.length).toBeGreaterThan(0);
      for (const r of deltas) {
        expect(r.base_is_full).toBe(true);
        expect(Number(r.base_revision)).toBeLessThan(Number(r.revision));
      }
      // The migration's rollback materialises every delta into the same
      // book (run for this business only, then rolled back).
      const rollback = readFileSync(
        join(
          __dirname,
          '../prisma/migrations/20261221600100_rx17b_delta_price_book/rollback.sql',
        ),
        'utf8',
      );
      const update = rollback
        .slice(rollback.indexOf('UPDATE "menu_revisions" d'))
        .split(';')[0];
      expect(update).toContain('AND b."base_revision" IS NULL');
      const ROLLED_BACK = new Error('rolled back');
      await prisma
        .$transaction(async (tx) => {
          const n = await tx.$executeRawUnsafe(
            `${update} AND d."business_id" = $1`,
            id,
          );
          expect(n).toBe(deltas.length);
          for (const [rev, book] of truth) {
            const [row] = await tx.$queryRaw<
              { pricing: PriceBook; base_revision: number | null }[]
            >`SELECT pricing, base_revision FROM menu_revisions
               WHERE business_id = ${id} AND revision = ${rev}`;
            expect(row.base_revision).toBeNull();
            same(row.pricing, book);
          }
          throw ROLLED_BACK;
        })
        .catch((e: unknown) => {
          if (e !== ROLLED_BACK) throw e;
        });
      // Retention far in the future: everything superseded goes, except the
      // head and (when it is a delta) its base.
      const last = rows[rows.length - 1];
      await prisma.$executeRaw`
        UPDATE menu_revisions SET published_at = published_at - interval '400 days'
         WHERE business_id = ${id}`;
      await new ChangeFeedRetentionService(prisma).sweep(new Date());
      const left = await prisma.menuRevision.findMany({
        where: { businessId: id },
        select: { revision: true },
        orderBy: { revision: 'asc' },
      });
      expect(left.map((r) => r.revision)).toEqual(
        last.base_revision !== null
          ? [Number(last.base_revision), Number(last.revision)]
          : [Number(last.revision)],
      );
      const now = await full(id);
      same(await readPriceBook(prisma, id, now.revision), now.book);
    },
    600_000,
  );

  it('a delta whose base was removed is not materialised (the revision counts as not kept)', async () => {
    const id = businesses[0];
    const now = await full(id);
    const p = (await readMenu(prisma, id)).items.find(
      (i) => !i.variants?.length,
    )!.id;
    await menu.updateItem(id, p, { price: 777 } as never, ownerId);
    const after = await full(id);
    const [row] = await prisma.$queryRaw<{ base_revision: number | null }[]>`
      SELECT base_revision FROM menu_revisions
       WHERE business_id = ${id} AND revision = ${after.revision}`;
    expect(row.base_revision).not.toBeNull();
    same(await readPriceBook(prisma, id, after.revision), after.book);
    expect(now.revision).toBeLessThan(after.revision);
    await prisma.$executeRaw`
      DELETE FROM menu_revisions
       WHERE business_id = ${id} AND revision = ${row.base_revision}`;
    expect(await readPriceBook(prisma, id, after.revision)).toBeNull();
    // The next write finds no base to patch on: it writes a full book.
    await menu.updateItem(id, p, { price: 778 } as never, ownerId);
    const next = await full(id);
    const [n] = await prisma.$queryRaw<{ base_revision: number | null }[]>`
      SELECT base_revision FROM menu_revisions
       WHERE business_id = ${id} AND revision = ${next.revision}`;
    expect(n.base_revision).toBeNull();
    same(await readPriceBook(prisma, id, next.revision), next.book);
  }, 120_000);

  it('a delta past its size limit is written as a full book built in the database (a new base)', async () => {
    const id = randomUUID();
    businesses.push(id);
    await prisma.business.create({
      data: {
        id,
        name: `PBD ${run}`,
        slug: `pbd-${id.slice(0, 8)}-${run}`,
        type: 'retail',
        ownerId,
        address: {},
        contact: {},
        businessInfo: {},
        settings: {},
      },
    });
    const blob = {
      ...BLOB,
      items: Array.from({ length: 400 }, (_, i) => ({
        id: `q${i}`,
        categoryId: 'c-wear',
        name: `Quite a long item name number ${i}`,
        price: 100 + i,
        isAvailable: true,
      })),
    };
    const head = await seedCatalogFromBlob(prisma, id, blob);
    await recordMenuRevision(
      prisma,
      id,
      head.revision,
      menuDataOf(await readMenu(prisma, id)),
    );
    const kinds: (number | null)[] = [];
    // Bulk edits of 100 distinct items at a time: the delta passes the
    // limit within a few writes.
    for (let k = 0; k < 4; k++) {
      await menu.bulkUpdatePrices(
        id,
        ownerId,
        Array.from({ length: 100 }, (_, i) => ({
          itemId: `q${k * 100 + i}`,
          newPrice: 500 + k,
        })),
      );
      const now = await full(id);
      same(await readPriceBook(prisma, id, now.revision), now.book);
      const [row] = await prisma.$queryRaw<{ base_revision: number | null }[]>`
        SELECT base_revision FROM menu_revisions
         WHERE business_id = ${id} AND revision = ${now.revision}`;
      kinds.push(row.base_revision === null ? null : Number(row.base_revision));
    }
    // At least one delta, then a full book (null) once it got too big.
    expect(kinds.some((k) => k !== null)).toBe(true);
    expect(kinds.slice(1).some((k) => k === null)).toBe(true);
  }, 120_000);
});
