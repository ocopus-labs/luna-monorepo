// CQ-29 against a REAL database (pos_test): one style code per product of a
// catalog (the brand's, or an outlet's own), compared without case or
// spaces, as a service check (no unique index). Also the VE-13 repro: a
// brand style made with the pattern `{style}` over Colour × Size is refused
// with VARIANT_GEN_SKU_NOT_UNIQUE, the message the QA found in the URL.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/catalog-style-codes.e2e-spec.ts --forceExit
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');

import { HttpException, Logger } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { MenuService } from 'src/modules/menu/menu.service';
import { MenuVariantService } from 'src/modules/menu/menu-variant.service';
import { MenuVariantGenerateService } from 'src/modules/menu/menu-variant-generate.service';
import {
  BrandCatalogRepository,
  CatalogReader,
  CatalogRepository,
} from 'src/modules/catalog';
import { FranchiseService } from 'src/modules/franchise/franchise.service';
import { BrandCatalogService } from 'src/modules/franchise/brand-catalog.service';
import { StockAvailabilityService } from 'src/modules/inventory/stock-availability.service';
import { AuditLogService } from 'src/lib/common';
import { purgeBusinesses } from './helpers/golden-cleanup';
import { coverOutlets } from './helpers/franchise-coverage';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

async function codeOf(p: Promise<unknown>): Promise<{
  status: number;
  code?: string;
  message?: string;
  details?: Record<string, unknown>;
}> {
  try {
    await p;
  } catch (e) {
    if (e instanceof HttpException) {
      const body = e.getResponse() as {
        code?: string;
        message?: string;
        details?: Record<string, unknown>;
      };
      return {
        status: e.getStatus(),
        code: body.code,
        message: body.message,
        details: body.details,
      };
    }
    throw e;
  }
  throw new Error('expected a rejection');
}

/** The catalog services as Nest wires them, over the real database. */
function wire(prisma: PrismaService) {
  const emitter = { emit: () => true } as never;
  const repo = new CatalogRepository(prisma);
  const brandRepo = new BrandCatalogRepository(prisma, repo);
  const reader = new CatalogReader(prisma);
  const audit = new AuditLogService(prisma);
  const menu = new MenuService(
    prisma,
    {} as never,
    {
      saveLegacyIngredients: () => Promise.resolve(undefined),
      deleteForMenuItem: () => Promise.resolve(undefined),
      deleteForOptions: () => Promise.resolve(undefined),
    } as never,
    audit,
    emitter,
    repo,
    reader,
    brandRepo,
  );
  const stock = new StockAvailabilityService(prisma);
  const outletVariants = new MenuVariantService(
    repo,
    reader,
    audit,
    emitter,
    brandRepo,
    prisma,
  );
  const outletGen = new MenuVariantGenerateService(
    prisma,
    repo,
    reader,
    stock,
    emitter,
    brandRepo,
  );
  const franchises = new FranchiseService(
    prisma,
    {} as never,
    {
      checkMultiLocationAccess: () => Promise.resolve({ allowed: true }),
    } as never,
    {} as never,
    undefined,
    emitter,
    repo,
  );
  const brand = new BrandCatalogService(
    franchises,
    brandRepo,
    menu,
    emitter,
    prisma,
    repo,
    undefined,
    stock,
    outletVariants,
    outletGen,
  );
  return { menu, brand, outletGen };
}

/** A brand owner, the brand and one company outlet of it. */
async function seed(
  prisma: PrismaService,
  ids: { run: string; hq: string; franchiseId: string; store: string },
) {
  const { run, hq, franchiseId, store } = ids;
  await prisma.user.create({
    data: { id: hq, email: `cq29-${run}@example.test`, name: 'HQ' },
  });
  await prisma.franchise.create({
    data: {
      id: franchiseId,
      name: `CQ29 ${run}`,
      slug: `cq29-${run}`,
      ownerId: hq,
    },
  });
  await prisma.franchiseUser.create({
    data: { franchiseId, userId: hq, role: 'franchise_owner' },
  });
  await prisma.business.create({
    data: {
      id: store,
      name: `CQ29 store ${run}`,
      slug: `cq29-store-${run}`,
      type: 'retail',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      ownerId: hq,
      address: { country: 'IN', state: 'Maharashtra', city: 'Pune' },
      contact: {},
      businessInfo: {},
      enabledFeatures: ['pos', 'orders', 'menu'],
      settings: {},
      franchiseId,
      franchiseRelation: 'company',
      hqAccess: 'manager',
      franchiseJoinedAt: new Date(),
    },
  });
  await prisma.businessUser.create({
    data: { businessId: store, userId: hq, role: 'restaurant_owner' },
  });
  await coverOutlets(prisma, [store]);
}

d('CQ-29 style codes on pos_test', () => {
  jest.setTimeout(300_000);
  let prisma: PrismaService;
  let menu: MenuService;
  let brand: BrandCatalogService;
  let outletGen: MenuVariantGenerateService;
  const run = randomUUID().slice(0, 8);
  const hq = randomUUID();
  const franchiseId = randomUUID();
  const store = randomUUID();
  const style = `MF${run.slice(0, 4).toUpperCase()}`;
  /** The same code in another case and spacing. */
  const spaced = `${style.slice(0, 2).toLowerCase()} ${style.slice(2).toLowerCase()}`;
  let bCat: string;
  let lCat: string;
  let kurti: string;

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    ({ menu, brand, outletGen } = wire(prisma));
    await seed(prisma, { run, hq, franchiseId, store });
    await brand.create(franchiseId, 'INR', hq);
    bCat = (await brand.createCategory(franchiseId, { name: 'Ethnic' }, hq)).id;
    lCat = (await menu.createCategory(store, { name: 'Local' }, hq)).id;
    kurti = (
      await brand.createItem(
        franchiseId,
        {
          name: 'Festive kurti',
          price: 1899,
          categoryId: bCat,
          styleCode: style,
        },
        hq,
      )
    ).id;
  });

  afterAll(async () => {
    if (!prisma) return;
    await purgeBusinesses(prisma, [store]);
    await prisma.catalog.deleteMany({ where: { franchiseId } });
    await prisma.franchiseUser.deleteMany({ where: { franchiseId } });
    await prisma.franchise.deleteMany({ where: { id: franchiseId } });
    await prisma.user.deleteMany({ where: { id: hq } });
    await prisma.$disconnect();
  });

  it('VE-13 repro: {style} over Colour × Size is VARIANT_GEN_SKU_NOT_UNIQUE, the sentence the URL carried', async () => {
    const out = await codeOf(
      brand.generateVariants(
        franchiseId,
        kurti,
        {
          axes: [
            { key: 'colour', label: 'Colour', values: ['Red', 'Green'] },
            { key: 'size', label: 'Size', values: ['S', 'M', 'L'] },
          ],
          skuPattern: '{style}',
          barcode: 'internal',
        } as never,
        hq,
      ),
    );
    expect(out).toMatchObject({
      status: 400,
      code: 'VARIANT_GEN_SKU_NOT_UNIQUE',
    });
    expect(out.message).toBe(
      `The SKU pattern gives ${style} to both Red / S and Red / M. Add the missing axis to the pattern.`,
    );
  });

  it('brand: a second item with the code (any case or spacing) is a 409, by create or generate; the same item re-saves it', async () => {
    expect(
      await codeOf(
        brand.createItem(
          franchiseId,
          {
            name: 'Kurti copy',
            price: 999,
            categoryId: bCat,
            styleCode: spaced,
          },
          hq,
        ),
      ),
    ).toMatchObject({
      status: 409,
      code: 'CATALOG_STYLE_CODE_TAKEN',
      details: { field: 'styleCode', item: 'Festive kurti' },
    });
    await expect(
      brand.updateItem(franchiseId, kurti, { styleCode: style }, hq),
    ).resolves.toBeDefined();
    const plain = (
      await brand.createItem(
        franchiseId,
        { name: 'Plain kurta', price: 799, categoryId: bCat },
        hq,
      )
    ).id;
    expect(
      await codeOf(
        brand.generateVariants(
          franchiseId,
          plain,
          {
            axes: [{ key: 'size', label: 'Size', values: ['S'] }],
            styleCode: style.toLowerCase(),
            barcode: 'none',
          } as never,
          hq,
        ),
      ),
    ).toMatchObject({ status: 409, code: 'CATALOG_STYLE_CODE_TAKEN' });
  });

  it('outlet: its own catalog is apart from the brand’s; a second local item is a 409 by edit or generate; archiving frees the code', async () => {
    const first = await menu.createItem(
      store,
      { name: 'Local kurti', price: 999, categoryId: lCat, styleCode: style },
      hq,
    );
    expect(first.styleCode).toBe(style);
    const other = await menu.createItem(
      store,
      { name: 'Local tee', price: 499, categoryId: lCat },
      hq,
    );
    // An edit of one item (otherwise a narrowed write) still sees them all.
    expect(
      await codeOf(menu.updateItem(store, other.id, { styleCode: spaced }, hq)),
    ).toMatchObject({ status: 409, code: 'CATALOG_STYLE_CODE_TAKEN' });
    expect(
      await codeOf(
        outletGen.generate(
          store,
          other.id,
          {
            axes: [{ key: 'size', label: 'Size', values: ['S'] }],
            styleCode: style,
            barcode: 'none',
          } as never,
          hq,
        ),
      ),
    ).toMatchObject({ status: 409, code: 'CATALOG_STYLE_CODE_TAKEN' });
    // Unrelated edits of the item holding the code go through.
    await expect(
      menu.updateItem(store, first.id, { price: 1099 }, hq),
    ).resolves.toMatchObject({ price: 1099 });
    await menu.deleteItem(store, first.id, hq);
    await expect(
      menu.updateItem(store, other.id, { styleCode: spaced }, hq),
    ).resolves.toMatchObject({ styleCode: spaced });
  });
});
