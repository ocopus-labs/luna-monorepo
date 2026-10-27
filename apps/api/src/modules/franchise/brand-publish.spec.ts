import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { TenantContext } from 'src/lib/tenant';
import { BrandPublishService } from './brand-publish.service';

const hqScope = jest.fn<Promise<unknown>, unknown[]>();
const recordFranchiseAudit = jest.fn<Promise<void>, unknown[]>(() =>
  Promise.resolve(),
);
jest.mock('src/lib/franchise', () => ({
  ...jest.requireActual<object>('src/lib/franchise'),
  hqScope: (...a: unknown[]) => hqScope(...a),
  recordFranchiseAudit: (...a: unknown[]) => recordFranchiseAudit(...a),
}));
const ensure = jest.fn<Promise<unknown>, unknown[]>();
jest.mock('src/modules/inventory', () => ({
  ...jest.requireActual<object>('src/modules/inventory'),
  ensureBrandVariantStockInTx: (...a: unknown[]) => ensure(...a),
}));

/**
 * RX-40: publishing the brand catalog to outlets. HQ owner access and the
 * coverage gate come first; outlets come only from `hqScope` (body ids are
 * passed to it to intersect); uncovered, other-currency and paused outlets
 * are skipped with a reason; each published outlet is its own transaction in
 * its own tenant scope (brand row lock, revision bump, stock links at a
 * retail outlet with Inventory, never at a console-only franchisee) with a
 * tenant audit row; one franchise audit row per call.
 */

type Outlet = {
  businessId: string;
  name: string;
  status: string;
  currency: string;
  coverage: 'covered' | 'grace' | 'uncovered';
  relation: 'company' | 'franchisee';
  hqAccess: 'console' | 'manager';
};

const outlet = (id: string, over: Partial<Outlet> = {}): Outlet => ({
  businessId: id,
  name: `Outlet ${id}`,
  status: 'active',
  currency: 'INR',
  coverage: 'covered',
  relation: 'company',
  hqAccess: 'manager',
  ...over,
});

function setup(
  opts: {
    outlets?: Outlet[];
    deny?: 'access' | 'coverage';
    noCatalog?: boolean;
    types?: Record<string, { type: string; inventory: boolean }>;
  } = {},
) {
  hqScope.mockReset();
  recordFranchiseAudit.mockClear();
  ensure.mockReset();
  hqScope.mockResolvedValue({ outlets: opts.outlets ?? [] });
  ensure.mockResolvedValue({
    linked: 2,
    inventoryItemIds: ['ii1', 'ii2'],
    menuItemIds: ['m1'],
  });
  const franchises = {
    validateFranchiseAccess: jest.fn(() =>
      opts.deny === 'access'
        ? Promise.reject(new ForbiddenException('no'))
        : Promise.resolve('franchise_owner'),
    ),
    assertHqWritable: jest.fn(() =>
      opts.deny === 'coverage'
        ? Promise.reject(new ForbiddenException('plan'))
        : Promise.resolve(),
    ),
  };
  const tenants: Array<string | undefined> = [];
  const stores: Array<ReturnType<typeof TenantContext.get>> = [];
  const tx = {
    $queryRaw: jest.fn(() =>
      Promise.resolve([{ itemId: 'm1', variantId: 'v1' }]),
    ),
    auditLog: { create: jest.fn(() => Promise.resolve({})) },
  };
  const prisma = {
    business: {
      findUnique: jest.fn(({ where }: { where: { id: string } }) => {
        const t = opts.types?.[where.id] ?? { type: 'retail', inventory: true };
        return Promise.resolve({
          type: t.type,
          enabledFeatures: t.inventory ? ['inventory'] : [],
          settings: {},
        });
      }),
    },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => {
      tenants.push(TenantContext.getBusinessId());
      stores.push(TenantContext.get());
      return fn(tx);
    }),
  };
  const brand = {
    findBrandCatalog: jest.fn(() =>
      Promise.resolve(opts.noCatalog ? null : { id: 'cat-b', currency: 'INR' }),
    ),
  };
  let rev = 10;
  const catalog = {
    lockBrandCatalogsInTx: jest.fn(() => Promise.resolve(['cat-b'])),
    bumpRevisionInTx: jest.fn(() => Promise.resolve(++rev)),
  };
  const availability = { recompute: jest.fn(() => Promise.resolve([])) };
  const emitter = { emit: jest.fn(() => true) };
  const svc = new BrandPublishService(
    franchises as never,
    prisma as never,
    brand as never,
    catalog as never,
    availability as never,
    emitter as never,
  );
  return {
    svc,
    franchises,
    prisma,
    catalog,
    availability,
    tx,
    tenants,
    stores,
  };
}

describe('BrandPublishService (RX-40)', () => {
  it('checks owner access and the coverage gate before reading any outlet', async () => {
    for (const deny of ['access', 'coverage'] as const) {
      const { svc, prisma } = setup({ deny, outlets: [outlet('b1')] });
      await expect(svc.publish('fr-1', 'u-1')).rejects.toThrow(
        ForbiddenException,
      );
      expect(hqScope).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    }
  });

  it('scopes outlets through hqScope as an owner, passing body ids to intersect', async () => {
    const { svc } = setup({ outlets: [outlet('b1')] });
    await svc.publish('fr-1', 'u-1', ['b1', 'elsewhere']);
    expect(hqScope).toHaveBeenCalledWith(expect.anything(), 'fr-1', 'u-1', {
      roles: ['franchise_owner'],
      businessIds: ['b1', 'elsewhere'],
    });
  });

  it('404s when the brand has no catalog', async () => {
    const { svc } = setup({ noCatalog: true, outlets: [outlet('b1')] });
    await expect(svc.publish('fr-1', 'u-1')).rejects.toThrow(NotFoundException);
  });

  it('skips uncovered, grace, other-currency and paused outlets with a reason', async () => {
    const { svc, prisma } = setup({
      outlets: [
        outlet('b1', { coverage: 'uncovered' }),
        outlet('b2', { coverage: 'grace' }),
        outlet('b3', { currency: 'AED' }),
        outlet('b4', { status: 'suspended' }),
      ],
    });
    const { outlets } = await svc.publish('fr-1', 'u-1');
    expect(outlets.map((o) => [o.businessId, o.status, o.reason])).toEqual([
      ['b1', 'skipped', 'not_covered'],
      ['b2', 'skipped', 'not_covered'],
      ['b3', 'skipped', 'other_currency'],
      ['b4', 'skipped', 'inactive'],
    ]);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(recordFranchiseAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'franchise.brand_published',
        details: expect.objectContaining({ published: [] }),
      }),
    );
  });

  it('QA HQ-4: a one-outlet publish names its outlet and outcome on the franchise audit row', async () => {
    const { svc } = setup({ outlets: [outlet('b1')] });
    await svc.publish('fr-1', 'u-1', ['b1']);
    expect(recordFranchiseAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'franchise.brand_published',
        businessId: 'b1',
        details: expect.objectContaining({
          status: 'published',
          published: ['b1'],
        }),
      }),
    );

    const skipped = setup({ outlets: [outlet('b2', { currency: 'AED' })] });
    await skipped.svc.publish('fr-1', 'u-1', ['b2']);
    expect(recordFranchiseAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        businessId: 'b2',
        details: expect.objectContaining({
          status: 'skipped',
          reason: 'other_currency',
        }),
      }),
    );
  });

  it('QA HQ-4: a many-outlet publish keeps one unnamed row with the lists', async () => {
    const { svc } = setup({ outlets: [outlet('b1'), outlet('b2')] });
    await svc.publish('fr-1', 'u-1');
    const entry = recordFranchiseAudit.mock.calls[0][1] as {
      businessId: string | null;
      details: Record<string, unknown>;
    };
    expect(entry.businessId).toBeNull();
    expect(entry.details).not.toHaveProperty('status');
    expect(entry.details.published).toEqual(['b1', 'b2']);
  });

  it('publishes each outlet in its own transaction and tenant scope: lock, bump, link, recompute, audit', async () => {
    const { svc, catalog, availability, tx, tenants } = setup({
      outlets: [outlet('b1'), outlet('b2')],
    });
    const { outlets } = await svc.publish('fr-1', 'u-1');
    expect(tenants).toEqual(['b1', 'b2']);
    expect(catalog.lockBrandCatalogsInTx).toHaveBeenCalledWith(tx, ['fr-1']);
    expect(catalog.bumpRevisionInTx).toHaveBeenNthCalledWith(1, tx, 'b1');
    expect(ensure).toHaveBeenCalledWith(
      tx,
      'b1',
      [{ itemId: 'm1', variantId: 'v1' }],
      'u-1',
    );
    expect(availability.recompute).toHaveBeenCalledWith(
      tx,
      'b1',
      { menuItemIds: ['m1'] },
      expect.any(Number),
    );
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessId: 'b1',
        action: 'catalog.brand_published',
      }),
    });
    expect(outlets).toEqual([
      expect.objectContaining({
        businessId: 'b1',
        status: 'published',
        revision: 11,
        stockLinked: 2,
        stockNote: null,
      }),
      expect.objectContaining({ businessId: 'b2', revision: 12 }),
    ]);
  });

  it('bumps but never links stock at a restaurant, without Inventory, or at a console-only franchisee', async () => {
    const { svc, catalog } = setup({
      outlets: [
        outlet('b1'),
        outlet('b2'),
        outlet('b3', { relation: 'franchisee', hqAccess: 'console' }),
      ],
      types: {
        b1: { type: 'restaurant', inventory: true },
        b2: { type: 'retail', inventory: false },
        b3: { type: 'retail', inventory: true },
      },
    });
    const { outlets } = await svc.publish('fr-1', 'u-1');
    expect(ensure).not.toHaveBeenCalled();
    expect(catalog.bumpRevisionInTx).toHaveBeenCalledTimes(3);
    expect(outlets.map((o) => o.stockNote)).toEqual([
      'not_retail',
      'inventory_off',
      'console_access',
    ]);
  });

  it('skips an outlet that left the brand before its transaction (re-checked under the lock)', async () => {
    const { svc, catalog, tx } = setup({ outlets: [outlet('b1')] });
    tx.$queryRaw.mockResolvedValueOnce([]);
    const { outlets } = await svc.publish('fr-1', 'u-1');
    expect(outlets[0]).toMatchObject({
      status: 'skipped',
      reason: 'not_in_brand',
    });
    expect(catalog.bumpRevisionInTx).not.toHaveBeenCalled();
    expect(ensure).not.toHaveBeenCalled();
  });

  it('keeps the caller context (impersonation) in each outlet scope', async () => {
    const { svc, tenants, stores } = setup({ outlets: [outlet('b1')] });
    await TenantContext.run({ impersonatorId: 'adm-1' }, () =>
      svc.publish('fr-1', 'u-1'),
    );
    expect(tenants).toEqual(['b1']);
    expect(stores[0]).toMatchObject({
      businessId: 'b1',
      impersonatorId: 'adm-1',
      crossTenant: false,
    });
  });

  it('previews for any member without writing', async () => {
    const { svc, prisma, franchises } = setup({
      outlets: [outlet('b1'), outlet('b2', { coverage: 'uncovered' })],
    });
    const { outlets } = await svc.preview('fr-1', 'u-1');
    expect(outlets.map((o) => [o.status, o.reason])).toEqual([
      ['ready', null],
      ['skipped', 'not_covered'],
    ]);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(franchises.assertHqWritable).not.toHaveBeenCalled();
  });
});
