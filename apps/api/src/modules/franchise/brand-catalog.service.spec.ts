import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { BrandCatalogService } from './brand-catalog.service';
import { BrandPublishService } from './brand-publish.service';
import { BrandCatalogController } from './brand-catalog.controller';
import { FRANCHISE_ROLES } from './franchise.service';

// RX-36: every outlet is on Enterprise here (coverage has its own specs).
jest.mock('src/lib/billing', () => {
  const actual: Record<string, unknown> = jest.requireActual('src/lib/billing');
  return {
    ...actual,
    outletCoverage: jest.fn((_p: unknown, ids: readonly string[]) =>
      Promise.resolve(
        new Map(
          ids.map((id) => [
            id,
            {
              businessId: id,
              state: 'covered',
              via: 'plan',
              scope: 'franchise',
              graceUntil: null,
            },
          ]),
        ),
      ),
    ),
  };
});

/**
 * CAT-8a: HQ access is checked before anything touches the brand catalog
 * (foundations plan §3.4): writes need `franchise_owner`, reads any member;
 * the brand write owner is built only from the route's franchise id.
 */

function setup(deny = false) {
  const franchises = {
    // RX-36: coverage is tested in franchise-coverage specs.
    assertHqWritable: jest.fn(() => Promise.resolve()),
    brandCatalogPricesIncludeTax: jest.fn(() => Promise.resolve(true)),
    validateFranchiseAccess: jest.fn(() =>
      deny
        ? Promise.reject(
            new ForbiddenException({ code: 'FRANCHISE_ACCESS_DENIED' }),
          )
        : Promise.resolve('franchise_owner'),
    ),
  };
  const brand = {
    readBrandCatalog: jest.fn(() =>
      Promise.resolve({ catalog: { currency: 'INR' }, menu: {} }),
    ),
    createBrandCatalog: jest.fn(() => Promise.resolve({ id: 'c' })),
    setBrandPolicy: jest.fn(() =>
      Promise.resolve({
        catalog: { id: 'c' },
        members: [{ businessId: 'b1', revision: 3 }],
      }),
    ),
  };
  const menu = {
    createItem: jest.fn(() => Promise.resolve({ id: 'i' })),
    updateItem: jest.fn(() => Promise.resolve({ id: 'i' })),
    deleteItem: jest.fn(() => Promise.resolve()),
    bulkUpdatePrices: jest.fn(() =>
      Promise.resolve({ updatedCount: 0, items: [] }),
    ),
    createCategory: jest.fn(() => Promise.resolve({ id: 'c' })),
    deleteGroup: jest.fn(() => Promise.resolve()),
  };
  const events: unknown[] = [];
  const svc = new BrandCatalogService(
    franchises as never,
    brand as never,
    menu as never,
    { emit: (...a: unknown[]) => events.push(a) } as never,
  );
  return { svc, franchises, brand, menu, events };
}

describe('BrandCatalogService (CAT-8a)', () => {
  it('writes check franchise_owner, then call the CAT-3 mutation with the brand owner', async () => {
    const { svc, franchises, menu } = setup();
    await svc.createItem(
      'fr-1',
      { name: 'X', price: 1, categoryId: 'c' },
      'u-1',
    );
    expect(franchises.validateFranchiseAccess).toHaveBeenCalledWith(
      'u-1',
      'fr-1',
      FRANCHISE_ROLES.OWNER,
    );
    expect(menu.createItem).toHaveBeenCalledWith(
      expect.objectContaining({ franchiseId: 'fr-1' }),
      expect.anything(),
      'u-1',
      undefined,
    );
    await svc.bulkUpdatePrices('fr-1', [{ itemId: 'i', newPrice: 2 }], 'u-1');
    expect(menu.bulkUpdatePrices).toHaveBeenCalledWith(
      expect.objectContaining({ franchiseId: 'fr-1' }),
      'u-1',
      [{ itemId: 'i', newPrice: 2 }],
    );
  });

  it('reads accept any HQ member', async () => {
    const { svc, franchises } = setup();
    await svc.get('fr-1', 'u-2');
    expect(franchises.validateFranchiseAccess).toHaveBeenCalledWith(
      'u-2',
      'fr-1',
      FRANCHISE_ROLES.MEMBER,
    );
  });

  it('UI-0: a brand with no catalog yet is started: false, not a 404', async () => {
    const { svc, brand, franchises } = setup();
    expect(await svc.get('fr-1', 'u-2')).toEqual({
      started: true,
      catalog: { currency: 'INR' },
      menu: {},
      pricesIncludeTax: true,
    });
    expect(franchises.brandCatalogPricesIncludeTax).toHaveBeenCalledWith(
      'fr-1',
      'INR',
    );
    brand.readBrandCatalog.mockImplementationOnce(() =>
      Promise.reject(new NotFoundException('This brand has no menu yet.')),
    );
    expect(await svc.get('fr-1', 'u-2')).toEqual({
      started: false,
      catalog: null,
      menu: null,
      pricesIncludeTax: null,
    });
    brand.readBrandCatalog.mockImplementationOnce(() =>
      Promise.reject(new Error('db down')),
    );
    await expect(svc.get('fr-1', 'u-2')).rejects.toThrow('db down');
  });

  it('a refused caller reaches nothing', async () => {
    const { svc, brand, menu } = setup(true);
    await expect(
      svc.createCategory('fr-1', { name: 'X' }, 'stranger'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.get('fr-1', 'stranger')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      svc.setPolicy('fr-1', { pricePolicy: 'locked' }, 'stranger'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(menu.createCategory).not.toHaveBeenCalled();
    expect(brand.readBrandCatalog).not.toHaveBeenCalled();
    expect(brand.setBrandPolicy).not.toHaveBeenCalled();
  });

  it('a policy change tells the outlets it moved', async () => {
    const { svc, events } = setup();
    const out = await svc.setPolicy('fr-1', { pricePolicy: 'free' }, 'u-1');
    expect(out.outletsUpdated).toBe(1);
    expect(events).toEqual([
      [
        'catalog.changed',
        expect.objectContaining({ businessId: 'b1', revision: 3 }),
      ],
    ]);
  });

  it('every controller handler goes through the service (no handler reaches a repository)', () => {
    const proto = BrandCatalogController.prototype as unknown as Record<
      string,
      unknown
    >;
    const handlers = Object.getOwnPropertyNames(proto).filter(
      (k) => k !== 'constructor' && typeof proto[k] === 'function',
    );
    expect(handlers.length).toBeGreaterThanOrEqual(17);
    const ctor: unknown = Reflect.getMetadata(
      'design:paramtypes',
      BrandCatalogController,
    );
    // RX-40: publish goes through its own service, which checks HQ access
    // and coverage first as well; still no repository in the controller.
    expect(ctor).toEqual([BrandCatalogService, BrandPublishService]);
  });
});
