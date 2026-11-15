// ML-5 "Share with all locations" (VE-1) acceptance, against a REAL database
// (pos_test):
//
// - share: an outlet's own kurta (sizes, SKUs, barcode, HSN, GST, Hindi
//   name) becomes a brand item; the outlet's item is linked (archived,
//   alias, its size stock recipes moved to the brand sizes, on-hand
//   untouched); a sibling's item with the same SKU is linked too and keeps
//   its own price (override); a console-only franchisee and another brand's
//   outlet are never touched;
// - the preview writes nothing; a second share is refused `already_shared`;
// - isolation: a non-member, a viewer and another brand's outlet are
//   refused before anything is read or written;
// - match: an outlet item with the brand item's style code is linked;
// - brand import: a row whose SKU an outlet sells as its own item is a row
//   to fix (`outlet_item`), a new one lands in the brand catalog.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/catalog-share.e2e-spec.ts --forceExit
import { HttpException, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { MenuService } from 'src/modules/menu/menu.service';
import type { MenuData, MenuItem } from 'src/modules/menu/interfaces';
import {
  BrandCatalogRepository,
  CatalogAdoptRepository,
  CatalogReader,
  CatalogRepository,
} from 'src/modules/catalog';
import { FranchiseService } from 'src/modules/franchise/franchise.service';
import { BrandCatalogService } from 'src/modules/franchise/brand-catalog.service';
import { BrandShareService } from 'src/modules/franchise/brand-share.service';
import { BrandItemsImportService } from 'src/modules/bulk-import/brand-items.import';
import { StockAvailabilityService } from 'src/modules/inventory/stock-availability.service';
import { purgeBusinesses } from './helpers/golden-cleanup';
import { coverFranchises } from './helpers/franchise-coverage';
import { deleteTestFranchiseAuditRows } from './helpers/audit-maintenance';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

async function statusOf(p: Promise<unknown>): Promise<{
  status: number;
  code?: string;
  details?: { blockers?: Array<{ code: string; businessId?: string }> };
}> {
  try {
    await p;
  } catch (e) {
    if (e instanceof HttpException) {
      const body = e.getResponse() as { code?: string; details?: never };
      return { status: e.getStatus(), code: body.code, details: body.details };
    }
    throw e;
  }
  throw new Error('expected a rejection');
}

d('ML-5 share with all locations on pos_test', () => {
  jest.setTimeout(300_000);
  let prisma: PrismaService;
  let menu: MenuService;
  let repo: CatalogRepository;
  let brand: BrandCatalogService;
  let share: BrandShareService;
  let imports: BrandItemsImportService;
  const events: Array<[string, unknown]> = [];
  const run = randomUUID().slice(0, 8);
  const owner = randomUUID();
  const stranger = randomUUID();
  const viewer = randomUUID();
  const brandF = randomUUID();
  const brandG = randomUUID();
  const storeA = randomUUID(); // company store, the source
  const storeB = randomUUID(); // company store, same kurta (same SKU)
  const franchisee = randomUUID(); // console access only
  const gStore = randomUUID(); // another owner's brand
  const businesses = [storeA, storeB, franchisee, gStore];
  const sku = (s: string) => `${s}-${run}`.toUpperCase();
  const stockM = randomUUID();
  const stockBM = randomUUID();

  const business = (
    id: string,
    o: {
      franchiseId: string;
      relation?: 'company' | 'franchisee';
      ownerId?: string;
    },
  ) =>
    prisma.business.create({
      data: {
        id,
        name: `ML5 ${id.slice(0, 4)} ${run}`,
        slug: `ml5-${id.slice(0, 8)}-${run}`,
        type: 'clothing',
        ownerId: o.ownerId ?? owner,
        address: {},
        contact: {},
        businessInfo: {},
        settings: {},
        timezone: 'Asia/Kolkata',
        franchiseId: o.franchiseId,
        franchiseRelation: o.relation ?? 'company',
        hqAccess: o.relation === 'franchisee' ? 'console' : 'manager',
        franchiseJoinedAt: new Date(),
      },
    });

  /** A local item with sizes written straight through the CAT-3 writer. */
  const localItem = async (
    businessId: string,
    over: Partial<MenuItem> & { variants?: MenuItem['variants'] },
  ): Promise<MenuItem> => {
    const now = new Date().toISOString();
    const id = randomUUID();
    const out = await repo.write(businessId, (draft: MenuData) => {
      let cat = draft.categories.find((c) => c.name === 'Kurtas');
      if (!cat) {
        cat = {
          id: randomUUID(),
          name: 'Kurtas',
          sortOrder: 1,
          isActive: true,
          createdAt: now,
          updatedAt: now,
        };
        draft.categories.push(cat);
      }
      draft.items.push({
        id,
        name: 'Cotton kurta',
        categoryId: cat.id,
        price: 999,
        isAvailable: true,
        sortOrder: draft.items.length + 1,
        createdAt: now,
        updatedAt: now,
        ...over,
      });
      return id;
    });
    return out.menu.items.find((i) => i.id === id);
  };

  const stockItem = (it: {
    id: string;
    businessId: string;
    code: string;
    qty: number;
  }) =>
    prisma.inventoryItem.create({
      data: {
        id: it.id,
        businessId: it.businessId,
        name: `Kurta ${it.code}`,
        sku: it.code,
        category: 'Retail',
        kind: 'retail',
        currentStock: it.qty,
        minimumStock: 0,
        unit: 'pc',
        costPerUnit: 400,
        totalValue: it.qty * 400,
        baseUnit: 'pc',
        displayUnit: 'piece',
        stockBase: it.qty,
        avgCostBase: 400,
      },
    });
  /** A variant's 1 pc stock recipe (the RX-13 link). */
  const variantRecipe = async (link: {
    businessId: string;
    item: MenuItem;
    inventoryItemId: string;
  }) => {
    const { businessId } = link;
    const r = await prisma.recipe.create({
      data: {
        businessId,
        ownerType: 'catalog_option',
        menuItemId: link.item.id,
        optionId: link.item.variants[0].id,
        mode: 'replace',
      },
    });
    await prisma.recipeLine.create({
      data: {
        businessId,
        recipeId: r.id,
        inventoryItemId: link.inventoryItemId,
        qty: 1,
        unit: 'pc',
        qtyBase: 1,
      },
    });
    return r.id;
  };

  const ownItems = (businessId: string) =>
    prisma.$queryRaw<Array<{ id: string; archived: boolean }>>`
      SELECT t.id, t.archived_at IS NOT NULL AS archived FROM catalog_items t
        JOIN catalogs c ON c.id = t.catalog_id WHERE c.business_id = ${businessId}
       ORDER BY t.id`;
  const snapshot = async () => ({
    brand: await prisma.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM catalog_items t JOIN catalogs c ON c.id = t.catalog_id
       WHERE c.franchise_id = ${brandF}`,
    a: await ownItems(storeA),
    b: await ownItems(storeB),
    aliases: await prisma.catalogItemAlias.count({
      where: { businessId: { in: businesses } },
    }),
    recipes: await prisma.recipe.findMany({
      where: { businessId: { in: businesses } },
      orderBy: { id: 'asc' },
      select: { id: true, menuItemId: true, optionId: true },
    }),
  });

  const NOHASH = '0'.repeat(64);
  const caller = () => ({ franchiseId: brandF, userId: owner });
  /** What the web does: preview, then apply with the preview's `planHash`. */
  const shareNow = async (req: { businessId: string; itemIds: string[] }) =>
    share.share(caller(), {
      ...req,
      planHash: (await share.previewShare(caller(), req)).planHash,
    });
  const matchNow = async () =>
    share.match(caller(), {
      planHash: (await share.previewMatch(caller(), {})).planHash,
    });

  let x: MenuItem;
  let s: MenuItem;
  let fx: MenuItem;
  let xRecipe: string;
  let sRecipe: string;

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    const emitter = { emit: (n: string, e: unknown) => events.push([n, e]) };
    repo = new CatalogRepository(prisma);
    const brandRepo = new BrandCatalogRepository(prisma, repo);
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
      emitter as never,
      repo,
      new CatalogReader(prisma),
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
      emitter as never,
      repo,
    );
    brand = new BrandCatalogService(
      franchises,
      brandRepo,
      menu,
      emitter as never,
      prisma,
      repo,
    );
    const availability = new StockAvailabilityService(prisma);
    share = new BrandShareService(
      franchises,
      prisma,
      brandRepo,
      repo,
      new CatalogAdoptRepository(repo),
      availability,
      emitter as never,
    );
    imports = new BrandItemsImportService(prisma, brandRepo, emitter as never);

    for (const [id, name] of [
      [owner, 'Vikram'],
      [stranger, 'Stranger'],
      [viewer, 'Viewer'],
    ]) {
      await prisma.user.create({
        data: { id, email: `ml5-${id.slice(0, 8)}-${run}@example.test`, name },
      });
    }
    for (const [id, by] of [
      [brandF, owner],
      [brandG, stranger],
    ]) {
      await prisma.franchise.create({
        data: {
          id,
          name: `Brand ${run}`,
          slug: `ml5-${id.slice(0, 8)}-${run}`,
          ownerId: by,
        },
      });
      await prisma.franchiseUser.create({
        data: { franchiseId: id, userId: by, role: 'franchise_owner' },
      });
    }
    await prisma.franchiseUser.create({
      data: { franchiseId: brandF, userId: viewer, role: 'viewer' },
    });
    await business(storeA, { franchiseId: brandF });
    await business(storeB, { franchiseId: brandF });
    await business(franchisee, { franchiseId: brandF, relation: 'franchisee' });
    await business(gStore, { franchiseId: brandG, ownerId: stranger });
    await coverFranchises(prisma, [brandF, brandG]);

    x = await localItem(storeA, {
      styleCode: `MF${run}`,
      taxCode: '6211',
      customTaxRate: 5,
      translations: { hi: { name: 'सूती कुर्ता' } },
      variantAxes: [{ key: 'size', label: 'Size' }],
      variants: [
        {
          id: randomUUID(),
          values: { size: 'M' },
          sku: sku('MF-M'),
          barcode: undefined,
          sortOrder: 0,
        },
        {
          id: randomUUID(),
          values: { size: 'L' },
          sku: sku('MF-L'),
          price: 1099,
          sortOrder: 1,
        },
      ],
    });
    s = await localItem(storeB, {
      price: 949,
      variantAxes: [{ key: 'size', label: 'Size' }],
      variants: [
        {
          id: randomUUID(),
          values: { size: 'M' },
          sku: sku('MF-M'),
          sortOrder: 0,
        },
      ],
    });
    fx = await localItem(franchisee, { sku: sku('FR-ONLY') });
    await localItem(storeB, { name: 'B dupatta', sku: sku('B-ONLY') });
    await localItem(gStore, { sku: sku('MF-M') });

    await stockItem({
      id: stockM,
      businessId: storeA,
      code: sku('MF-M'),
      qty: 12,
    });
    await stockItem({
      id: stockBM,
      businessId: storeB,
      code: sku('MF-M'),
      qty: 4,
    });
    xRecipe = await variantRecipe({
      businessId: storeA,
      item: x,
      inventoryItemId: stockM,
    });
    sRecipe = await variantRecipe({
      businessId: storeB,
      item: s,
      inventoryItemId: stockBM,
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await deleteTestFranchiseAuditRows(prisma, [brandF, brandG]);
    await purgeBusinesses(prisma, businesses);
    await prisma.catalog.deleteMany({
      where: { franchiseId: { in: [brandF, brandG] } },
    });
    await prisma.franchise.deleteMany({
      where: { id: { in: [brandF, brandG] } },
    });
    await prisma.user.deleteMany({
      where: { id: { in: [owner, stranger, viewer] } },
    });
    await prisma.$disconnect();
  });

  it('refuses a non-member, a viewer and another brand’s outlet before reading anything', async () => {
    const req = { businessId: storeA, itemIds: [x.id] };
    expect(
      (
        await statusOf(
          share.previewShare({ franchiseId: brandF, userId: stranger }, req),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await statusOf(
          share.share(
            { franchiseId: brandF, userId: viewer },
            { ...req, planHash: NOHASH },
          ),
        )
      ).status,
    ).toBe(403);
    // Another owner's outlet named under our brand: not in our scope, 404.
    expect(
      (
        await statusOf(
          share.share(
            { franchiseId: brandF, userId: owner },
            { businessId: gStore, itemIds: [x.id], planHash: NOHASH },
          ),
        )
      ).status,
    ).toBe(404);
    // Our outlet named under someone else's brand: no access there.
    expect(
      (
        await statusOf(
          share.share(
            { franchiseId: brandG, userId: owner },
            { ...req, planHash: NOHASH },
          ),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await statusOf(
          share.importAccess({ franchiseId: brandF, userId: viewer }, false),
        )
      ).status,
    ).toBe(403);
  });

  it('previews the share and writes nothing', async () => {
    const before = await snapshot();
    const view = await share.previewShare(
      { franchiseId: brandF, userId: owner },
      { businessId: storeA, itemIds: [x.id] },
    );
    expect(view.ok).toBe(true);
    expect(view.brandCatalog).toEqual({ exists: false, currency: 'INR' });
    expect(view.items).toEqual([
      expect.objectContaining({
        sourceItemId: x.id,
        name: 'Cotton kurta',
        variants: 2,
        newCategory: true,
      }),
    ]);
    // The source first, then each sibling.
    expect(
      view.links.map((l) => [l.businessId, l.localItemId, l.matchedBy]),
    ).toEqual([
      [storeA, x.id, 'source'],
      [storeB, s.id, 'code'],
    ]);
    const sib = view.links.find((l) => l.businessId === storeB);
    expect(sib).toMatchObject({
      priceBefore: '949',
      priceAfter: '949',
      priceKept: true,
      recipesMoved: 1,
      variantsAdded: 1,
    });
    expect(view.outlets.find((o) => o.businessId === franchisee)).toMatchObject(
      { status: 'skipped', reason: 'console_access' },
    );
    expect(view.outlets.some((o) => o.businessId === gStore)).toBe(false);
    expect(await snapshot()).toEqual(before);
  });

  let y = '';
  let yM = '';
  let fBefore: Array<{ id: string; archived: boolean }> = [];
  let gBefore: Array<{ id: string; archived: boolean }> = [];

  it('shares: the brand item carries codes, HSN, GST and translations', async () => {
    fBefore = await ownItems(franchisee);
    gBefore = await ownItems(gStore);
    const out = await shareNow({ businessId: storeA, itemIds: [x.id] });
    expect(out.ok).toBe(true);
    y = out.items[0].brandItemId;

    const brandRead = await brand.get(brandF, owner);
    const item = brandRead.menu.items.find((i) => i.id === y);
    expect(item).toMatchObject({
      name: 'Cotton kurta',
      styleCode: `MF${run}`,
      taxCode: '6211',
      price: 999,
    });
    expect(Number(item.customTaxRate)).toBe(5);
    expect(item.translations).toMatchObject({ hi: { name: 'सूती कुर्ता' } });
    expect(item.variants.map((v) => v.sku).sort()).toEqual(
      [sku('MF-L'), sku('MF-M')].sort(),
    );
    yM = item.variants.find((v) => v.sku === sku('MF-M')).id;
  });

  it('links the source and the sibling: archived, aliased, stock recipes on the brand size', async () => {
    expect((await ownItems(storeA)).find((i) => i.id === x.id)?.archived).toBe(
      true,
    );
    expect((await ownItems(storeB)).find((i) => i.id === s.id)?.archived).toBe(
      true,
    );
    const aliases = await prisma.catalogItemAlias.findMany({
      where: { businessId: { in: [storeA, storeB] } },
      orderBy: { businessId: 'asc' },
    });
    expect(aliases.map((a) => [a.aliasId, a.itemId]).sort()).toEqual(
      [
        [x.id, y],
        [s.id, y],
      ].sort(),
    );
    for (const [id, biz] of [
      [xRecipe, storeA],
      [sRecipe, storeB],
    ]) {
      const r = await prisma.recipe.findFirst({
        where: { id, businessId: biz },
      });
      expect(r).toMatchObject({ menuItemId: y, optionId: yM });
    }
  });

  it("never moves stock, and keeps each outlet's price", async () => {
    expect(
      Number(
        (await prisma.inventoryItem.findUnique({ where: { id: stockM } }))
          .stockBase,
      ),
    ).toBe(12);
    expect(
      Number(
        (await prisma.inventoryItem.findUnique({ where: { id: stockBM } }))
          .stockBase,
      ),
    ).toBe(4);

    // Store B keeps what its guests pay (an override), store A sells the brand price.
    const bMenu = await menu.getMenu(storeB);
    expect(bMenu.items.find((i) => i.id === y)?.price).toBe(949);
    const aMenu = await menu.getMenu(storeA);
    expect(aMenu.items.find((i) => i.id === y)?.price).toBe(999);
    expect(aMenu.items.some((i) => i.id === x.id)).toBe(false);
  });

  it('leaves the console franchisee and the other brand alone, and audits', async () => {
    expect(await ownItems(franchisee)).toEqual(fBefore);
    expect(await ownItems(gStore)).toEqual(gBefore);
    expect(fx.id).toBeTruthy();
    // Audit rows on both outlets, one franchise row; events after commit.
    expect(
      await prisma.auditLog.count({
        where: {
          businessId: { in: [storeA, storeB] },
          action: 'catalog.brand_shared',
        },
      }),
    ).toBe(2);
    expect(
      await prisma.franchiseAuditLog.count({
        where: { franchiseId: brandF, action: 'franchise.brand_items_shared' },
      }),
    ).toBe(1);
    expect(
      events.some(([n]) => n === 'catalog.changed' || n.startsWith('catalog')),
    ).toBe(true);
  });

  it('refuses the same share again (already_shared) without writing', async () => {
    const before = await snapshot();
    const r = await statusOf(shareNow({ businessId: storeA, itemIds: [x.id] }));
    expect(r).toMatchObject({ status: 409, code: 'CATALOG_SHARE_REFUSED' });
    expect(r.details?.blockers?.[0].code).toBe('already_shared');
    expect(await snapshot()).toEqual(before);
  });

  it('matches an outlet item to an existing brand item by style code', async () => {
    const cat = (await brand.get(brandF, owner)).menu.categories[0].id;
    const y2 = await brand.createItem(
      brandF,
      { name: 'Anarkali', price: 1499, categoryId: cat, styleCode: `AK${run}` },
      owner,
    );
    const local = await localItem(storeB, {
      name: 'Anarkali kurti',
      styleCode: `ak${run}`,
      price: 1399,
    });
    const preview = await share.previewMatch(
      { franchiseId: brandF, userId: owner },
      {},
    );
    expect(
      preview.links.map((l) => [
        l.businessId,
        l.localItemId,
        l.brandItemId,
        l.matchedBy,
      ]),
    ).toEqual([[storeB, local.id, y2.id, 'style']]);
    const done = await matchNow();
    expect(done).toMatchObject({ ok: true, remaining: 0, totalLinks: 1 });
    expect(
      (await ownItems(storeB)).find((i) => i.id === local.id)?.archived,
    ).toBe(true);
    expect(
      (await share.previewMatch({ franchiseId: brandF, userId: owner }, {}))
        .totalLinks,
    ).toBe(0);
  });

  it('imports a sheet at brand level, refusing a code an outlet sells as its own', async () => {
    const file = {
      buffer: Buffer.from(
        `Name,Category,SKU,Price,HSN\r\nNew stole,Accessories,${sku('IMP-1')},499,6214\r\nB dupatta,Accessories,${sku('B-ONLY')},299,6214\r\n`,
      ),
      originalname: 'brand.csv',
    };
    const mapping = JSON.stringify({
      name: 0,
      category: 1,
      sku: 2,
      price: 3,
      hsn: 4,
    });
    const dry = await imports.dryRun(brandF, file, mapping, 'INR');
    expect(dry.counts).toMatchObject({ create: 1, error: 1 });
    expect(dry.rows.find((r) => r.action === 'error')?.issues[0]).toMatchObject(
      { code: 'outlet_item' },
    );
    const batch = await imports.applyBatch(brandF, file, mapping, 0);
    expect(batch).toMatchObject({
      done: true,
      counts: { create: 1, error: 1 },
    });
    const items = (await brand.get(brandF, owner)).menu.items;
    expect(items.find((i) => i.sku === sku('IMP-1'))).toMatchObject({
      name: 'New stole',
      taxCode: '6214',
    });
    expect(items.some((i) => i.sku === sku('B-ONLY'))).toBe(false);
    // The same file again changes nothing.
    const again = await imports.applyBatch(brandF, file, mapping, 0);
    expect(again.counts).toMatchObject({ create: 0, skip: 1, error: 1 });
  });
});
