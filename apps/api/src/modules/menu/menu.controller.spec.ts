import { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { FeatureAccessGuard } from 'src/lib/common/guards/feature-access.guard';
import { MenuController } from './menu.controller';
import { MenuService } from './menu.service';
import { MenuStarterLibraryService } from './menu-starter-library.service';

/**
 * HTTP-level checks for the catalog controller, through Nest's real router,
 * validation pipe and the global FeatureAccessGuard:
 *
 *  - BE-17: `PATCH items/bulk-price` used to be declared after
 *    `PATCH items/:itemId`, so Express matched it as an item edit with
 *    `itemId = "bulk-price"` and bulk price never ran.
 *  - The catalog gate is `menu` OR `services`; the till's reads are not gated.
 */

const service = {
  getMenu: jest.fn().mockResolvedValue({ items: [] }),
  getItems: jest.fn().mockResolvedValue({ items: [], total: 0 }),
  updateItem: jest.fn().mockResolvedValue({ id: 'x' }),
  bulkUpdatePrices: jest
    .fn()
    .mockResolvedValue({ updatedCount: 1, items: [{ id: 'item-1' }] }),
  bulkUpdateAvailability: jest.fn().mockResolvedValue([{ id: 'item-1' }]),
  attachItemModifierGroup: jest
    .fn()
    .mockResolvedValue({ item: { id: 'item-1' }, modifierGroups: [] }),
  getFavorites: jest.fn().mockResolvedValue({ favorites: [] }),
  getPOSLayout: jest.fn().mockResolvedValue({ posLayout: null }),
  getItemById: jest.fn(),
  getItemByBarcode: jest.fn(),
};

const starter = {
  add: jest.fn().mockResolvedValue({
    version: 1,
    categoriesCreated: 1,
    itemsCreated: 1,
    needsPrice: 0,
    skipped: 0,
    variantsCreated: 0,
  }),
};

let enabledFeatures: string[] = ['pos', 'menu'];
let role = 'manager';

/** A stored item from before inventory phase A, still carrying cost. */
const legacyItem = () => ({
  id: 'item-1',
  name: 'Paneer tikka',
  price: 240,
  commissionType: 'percentage',
  commissionValue: 12,
  foodCost: 92.5,
  ingredients: [
    {
      inventoryItemId: 'inv-1',
      inventoryItemName: 'Paneer',
      quantityUsed: 0.15,
      unit: 'kg',
      costPerUnit: 380,
    },
  ],
});
const COST_KEYS = /"(foodCost|costPerUnit|ingredients)"/;

describe('MenuController over HTTP', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [MenuController],
      providers: [
        { provide: MenuService, useValue: service },
        { provide: MenuStarterLibraryService, useValue: starter },
        { provide: APP_GUARD, useClass: FeatureAccessGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    // Stand-ins for the session and the business context the real guards set.
    app.use((req: any, _res: unknown, next: () => void) => {
      req.session = { user: { id: 'user-1' } };
      req.businessUser = {
        role,
        business: { enabledFeatures, featureGraceExpiresAt: null },
      };
      next();
    });
    await app.init();
  });

  afterAll(() => app.close());

  beforeEach(() => {
    jest.clearAllMocks();
    enabledFeatures = ['pos', 'menu'];
    role = 'manager';
  });

  const base = '/business/biz-1/menu';

  it('PATCH items/bulk-price reaches bulk price, not the item edit (BE-17)', async () => {
    const res = await request(app.getHttpServer())
      .patch(`${base}/items/bulk-price`)
      .send({ updates: [{ itemId: 'item-1', newPrice: 120.5 }] })
      .expect(200);

    expect(service.bulkUpdatePrices).toHaveBeenCalledWith('biz-1', 'user-1', [
      { itemId: 'item-1', newPrice: 120.5 },
    ]);
    expect(service.updateItem).not.toHaveBeenCalled();
    expect(res.body).toMatchObject({
      updatedCount: 1,
      items: [{ id: 'item-1' }],
    });
  });

  it('PATCH items/:itemId still reaches the item edit', async () => {
    await request(app.getHttpServer())
      .patch(`${base}/items/item-1`)
      .send({ price: 99 })
      .expect(200);
    expect(service.updateItem).toHaveBeenCalledWith(
      'biz-1',
      'item-1',
      expect.objectContaining({ price: 99 }),
      'user-1',
      expect.any(Object),
    );
    expect(service.bulkUpdatePrices).not.toHaveBeenCalled();
  });

  it('bulk price with a bad price is a 400 and writes nothing', async () => {
    await request(app.getHttpServer())
      .patch(`${base}/items/bulk-price`)
      .send({ updates: [{ itemId: 'item-1', newPrice: null }] })
      .expect(400);
    expect(service.bulkUpdatePrices).not.toHaveBeenCalled();
  });

  it('PATCH items/:itemId refuses a null price (BE-18)', async () => {
    await request(app.getHttpServer())
      .patch(`${base}/items/item-1`)
      .send({ price: null })
      .expect(400);
    expect(service.updateItem).not.toHaveBeenCalled();
  });

  it('POST items/bulk-availability takes a validated body', async () => {
    await request(app.getHttpServer())
      .post(`${base}/items/bulk-availability`)
      .send({ itemIds: ['item-1'], isAvailable: false })
      .expect(200);
    expect(service.bulkUpdateAvailability).toHaveBeenCalledWith(
      'biz-1',
      ['item-1'],
      false,
      'user-1',
    );
  });

  it('GET items passes search, filter and paging to the service', async () => {
    await request(app.getHttpServer())
      .get(
        `${base}/items?q=paneer&categoryId=cat-1&isAvailable=true&page=2&limit=25`,
      )
      .expect(200);
    expect(service.getItems).toHaveBeenCalledWith('biz-1', 'cat-1', {
      q: 'paneer',
      isAvailable: true,
      page: 2,
      limit: 25,
      offset: undefined,
    });
  });

  it('POST items/:itemId/modifier-groups attaches a group', async () => {
    await request(app.getHttpServer())
      .post(`${base}/items/item-1/modifier-groups`)
      .send({ modifierGroupId: 'mg-1', position: 0 })
      .expect(200);
    expect(service.attachItemModifierGroup).toHaveBeenCalledWith(
      'biz-1',
      'item-1',
      'mg-1',
      0,
      'user-1',
    );
  });

  describe('POST starter-library (RX-71)', () => {
    it('passes ids and prices only: an HSN or rate in the body never reaches the service', async () => {
      const res = await request(app.getHttpServer())
        .post(`${base}/starter-library`)
        .send({
          items: [
            { id: 'kirana.atta-5kg', price: 310, hsn: '0000', gst: 0 },
            { id: 'kirana.salt-1kg' },
          ],
        })
        .expect(200);
      expect(starter.add).toHaveBeenCalledWith('biz-1', 'user-1', [
        { id: 'kirana.atta-5kg', price: 310 },
        { id: 'kirana.salt-1kg' },
      ]);
      expect(res.body).toMatchObject({ itemsCreated: 1, version: 1 });
    });

    it.each([
      [{ items: [] }],
      [{ items: [{ id: 'Not An Id' }] }],
      [{ items: [{ id: 'kirana.atta-5kg', price: -1 }] }],
      [{ items: [{ id: 'kirana.atta-5kg', price: 1.234 }] }],
    ])('refuses %j', async (body) => {
      await request(app.getHttpServer())
        .post(`${base}/starter-library`)
        .send(body)
        .expect(400);
      expect(starter.add).not.toHaveBeenCalled();
    });

    it('is closed when the catalog feature is off', async () => {
      enabledFeatures = ['pos'];
      await request(app.getHttpServer())
        .post(`${base}/starter-library`)
        .send({ items: [{ id: 'kirana.atta-5kg' }] })
        .expect(403);
      expect(starter.add).not.toHaveBeenCalled();
    });
  });

  describe('feature gate: menu | services', () => {
    it('403 FEATURE_DISABLED on catalog routes when neither is enabled', async () => {
      enabledFeatures = ['pos'];
      const res = await request(app.getHttpServer())
        .get(`${base}/items`)
        .expect(403);
      expect(res.body).toMatchObject({ code: 'FEATURE_DISABLED' });
      expect(service.getItems).not.toHaveBeenCalled();
    });

    it('opens through `services` for a service vertical', async () => {
      enabledFeatures = ['pos', 'services'];
      await request(app.getHttpServer()).get(`${base}/items`).expect(200);
    });

    it('leaves the till reads open with the catalog off', async () => {
      enabledFeatures = ['pos'];
      await request(app.getHttpServer()).get(base).expect(200);
      await request(app.getHttpServer()).get(`${base}/favorites`).expect(200);
      await request(app.getHttpServer()).get(`${base}/pos-layout`).expect(200);
    });
  });

  describe('menu reads carry no cost (BE-READ-00, staff money rule)', () => {
    beforeEach(() => {
      role = 'staff';
      service.getMenu.mockResolvedValue({
        categories: [],
        items: [legacyItem(), { id: 'item-2', name: 'Chai', price: 30 }],
        modifierGroups: [],
        revision: 4,
      });
      service.getItems.mockResolvedValue({ items: [legacyItem()], total: 1 });
      service.getItemById.mockResolvedValue(legacyItem());
      service.getItemByBarcode.mockResolvedValue(legacyItem());
    });

    it('GET /menu drops legacy ingredients and foodCost for STAFF', async () => {
      const res = await request(app.getHttpServer()).get(base).expect(200);
      expect(JSON.stringify(res.body)).not.toMatch(COST_KEYS);
      // Commission rules (staff pay) go too, for every role below manager.
      expect(res.body.items).toEqual([
        { id: 'item-1', name: 'Paneer tikka', price: 240 },
        { id: 'item-2', name: 'Chai', price: 30 },
      ]);
      expect(res.body.revision).toBe(4);
    });

    it('also for ACCOUNTANT and for managers (no screen reads cost here)', async () => {
      for (const r of ['accountant', 'manager', 'restaurant_owner']) {
        role = r;
        const res = await request(app.getHttpServer()).get(base).expect(200);
        expect(JSON.stringify(res.body)).not.toMatch(COST_KEYS);
        expect(res.body.items[0].commissionValue).toBe(
          r === 'accountant' ? undefined : 12,
        );
      }
    });

    it('every item read is cost-free: list, detail, barcode lookup', async () => {
      const server = app.getHttpServer();
      for (const path of [
        `${base}/items`,
        `${base}/items/item-1`,
        `${base}/lookup?barcode=890`,
      ]) {
        const res = await request(server).get(path).expect(200);
        expect(JSON.stringify(res.body)).not.toMatch(COST_KEYS);
        expect(JSON.stringify(res.body)).not.toContain('commission');
        expect(JSON.stringify(res.body)).toContain('Paneer tikka');
      }
    });
  });
});
