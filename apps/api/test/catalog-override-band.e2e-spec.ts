// Outlet overrides of a brand item under a banded price policy, against a
// REAL database (pos_test), through the real brand repository: an in-band
// override saves, an out-of-band one is refused (item and variant), with
// the catalog writes narrowed (default) and in full (kill switch), and the
// outlet's menu and price book carry only the in-band price.
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/catalog-override-band.e2e-spec.ts --forceExit
import { randomUUID } from 'crypto';
import { BadRequestException, Logger } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  BrandCatalogRepository,
  CatalogRepository,
  menuDataOf,
  readMenu,
} from 'src/modules/catalog';
import { canonicalMenu } from 'src/modules/catalog/catalog-normalise';
import { priceBookOf, readPriceBook } from 'src/lib/sync/price-book';
import { purgeBusinesses } from './helpers/golden-cleanup';
import { countQueries } from './helpers/query-count';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

d('outlet overrides within the brand band on pos_test', () => {
  let prisma: PrismaService;
  let repo: CatalogRepository;
  let brand: BrandCatalogRepository;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const franchiseId = randomUUID();
  const outlet = randomUUID();

  const book = async () => {
    const [row] = await prisma.$queryRaw<{ revision: number }[]>`
      SELECT revision FROM menu_revisions WHERE business_id = ${outlet}
       ORDER BY revision DESC LIMIT 1`;
    // RX-17b: materialised (a v3 row is a delta).
    return (await readPriceBook(
      prisma,
      outlet,
      Number(row.revision),
    )) as ReturnType<typeof priceBookOf>;
  };

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    repo = new CatalogRepository(prisma);
    brand = new BrandCatalogRepository(prisma, repo);
    await prisma.user.create({
      data: { id: ownerId, email: `band-${run}@example.test`, name: 'Owner' },
    });
    await prisma.franchise.create({
      data: {
        id: franchiseId,
        name: `Band ${run}`,
        slug: `band-${run}`,
        ownerId,
      },
    });
    await prisma.business.create({
      data: {
        id: outlet,
        name: `Band outlet ${run}`,
        slug: `band-o-${run}`,
        type: 'retail',
        ownerId,
        address: {},
        contact: {},
        businessInfo: {},
        settings: {},
        franchiseId,
        franchiseRelation: 'company',
        hqAccess: 'manager',
        franchiseJoinedAt: new Date(),
      },
    });
    await brand.createBrandCatalog(franchiseId, 'INR');
    await brand.setBrandPolicy(franchiseId, {
      pricePolicy: 'band',
      priceBandPct: 10,
    });
    await brand.writeBrand(franchiseId, (draft) => {
      draft.categories.push({ id: `band-c-${run}`, name: 'Kurtas' } as never);
      draft.items.push({
        id: `band-kurta-${run}`,
        categoryId: `band-c-${run}`,
        name: 'Kurta',
        price: 1000,
        isAvailable: true,
        variantAxes: [{ key: 'size', label: 'Size' }],
        variants: [
          { id: `band-kurta-${run}-m`, values: { size: 'M' }, sortOrder: 0 },
          { id: `band-kurta-${run}-l`, values: { size: 'L' }, sortOrder: 1 },
        ],
      } as never);
    });
  }, 120_000);

  afterAll(async () => {
    if (!prisma) return;
    delete process.env.CATALOG_NARROW_WRITES;
    await purgeBusinesses(prisma, [outlet]);
    await prisma.catalog.deleteMany({ where: { franchiseId } });
    await prisma.franchise.deleteMany({ where: { id: franchiseId } });
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  const modes: Array<[string, string | undefined]> = [
    ['narrowed', undefined],
    ['full', 'off'],
  ];
  it.each(modes)(
    'in band saves, out of band is refused (item and variant; %s)',
    async (_mode: string, flag: string | undefined) => {
      if (flag) process.env.CATALOG_NARROW_WRITES = flag;
      else delete process.env.CATALOG_NARROW_WRITES;
      const item = `band-kurta-${run}`;
      const variant = `${item}-m`;
      const inBand = flag ? '1040' : '1050';
      await brand.writeOutletOverride(
        outlet,
        'item',
        item,
        { price: inBand },
        null,
      );
      await brand.writeOutletOverride(
        outlet,
        'variant',
        variant,
        { price: inBand },
        null,
      );
      // The in-band writes took the price-book patch path (bumpRevisionInTx
      // itemsOnly), not only the full rebuild.
      await brand.writeOutletOverride(
        outlet,
        'item',
        item,
        { price: '1001' },
        null,
      );
      const { statements } = await countQueries(() =>
        brand.writeOutletOverride(
          outlet,
          'item',
          item,
          { price: inBand },
          null,
        ),
      );
      expect(statements.some((q) => /^\s*WITH prev AS/.test(q))).toBe(true);
      for (const [kind, id] of [
        ['item', item],
        ['variant', variant],
      ] as const) {
        // Below the band too.
        await expect(
          brand.writeOutletOverride(
            outlet,
            kind,
            id,
            { price: '899.99' },
            null,
          ),
        ).rejects.toMatchObject({
          response: { code: 'CATALOG_PRICE_OUT_OF_BAND' },
        });
        await expect(
          brand.writeOutletOverride(outlet, kind, id, { price: '1500' }, null),
        ).rejects.toBeInstanceOf(BadRequestException);
        await expect(
          brand.writeOutletOverride(outlet, kind, id, { price: '1500' }, null),
        ).rejects.toMatchObject({
          response: { code: 'CATALOG_PRICE_OUT_OF_BAND' },
        });
      }
      const menu = await readMenu(prisma, outlet);
      const wire = menu.items.find((i) => i.id === item);
      expect(wire?.price).toBe(Number(inBand));
      expect(wire?.variants?.find((v) => v.id === variant)?.price).toBe(
        Number(inBand),
      );
      // The book of the head revision is the menu's.
      expect(canonicalMenu(await book())).toEqual(
        canonicalMenu(priceBookOf(menuDataOf(menu))),
      );
    },
    120_000,
  );
});
