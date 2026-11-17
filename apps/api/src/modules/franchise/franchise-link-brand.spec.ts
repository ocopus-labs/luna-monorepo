import { FranchiseService } from './franchise.service';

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
// The HQ write gate reads the brand's outlets; these specs stub other rows.
jest
  .spyOn(FranchiseService.prototype, 'assertHqWritable')
  .mockResolvedValue(undefined);

/**
 * CAT-8b: the deprecated `sync-menu` / `menu-template` routes are thin
 * aliases of "link the outlets to the brand catalog": owner-only, the brand
 * catalog row locked first, each named member outlet's revision bumped (no
 * menu blob or catalog row written, nothing copied), outlets outside the
 * franchise ignored, 404 without a brand menu. The real-DB path is in
 * test/catalog-adopt.e2e-spec.ts.
 */
function setup(opts: { role?: string; brand?: boolean } = {}) {
  const calls: string[] = [];
  // Called as a tagged template: (strings, ...values).
  const queryRaw = jest.fn((_strings: unknown, ...values: unknown[]) => {
    calls.push('members');
    const only = values[2] as string[];
    const all = values[1] === true;
    return Promise.resolve(
      [
        { id: 'b-1', linked: true },
        { id: 'b-2', linked: false },
      ].filter((r) => all || only.includes(r.id)),
    );
  });
  const tx = {
    $queryRaw: queryRaw,
    franchiseAuditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    franchise: {
      findUnique: jest.fn().mockResolvedValue({ status: 'active' }),
    },
    franchiseUser: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          opts.role === undefined ? null : { role: opts.role },
        ),
    },
    catalogHead: { updateMany: jest.fn() },
    $executeRaw: jest.fn(),
    franchiseAuditLog: {
      create: jest.fn().mockResolvedValue({ id: 'fa-1' }),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    franchiseUserOutlet: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    franchiseInvite: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const catalog = {
    lockBrandCatalogsInTx: jest.fn(() => {
      calls.push('lock');
      return Promise.resolve(opts.brand === false ? [] : ['cat-brand']);
    }),
    bumpRevisionInTx: jest.fn((_tx: unknown, id: string) => {
      calls.push(`bump:${id}`);
      return Promise.resolve(id === 'b-1' ? 8 : 3);
    }),
  };
  const events = { emit: jest.fn() };
  const service = new FranchiseService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    undefined,
    events as never,
    catalog as never,
  );
  return { service, prisma, catalog, events, calls };
}

describe('CAT-8b deprecated sync-menu / menu-template = link to brand', () => {
  it('bumps every member outlet after locking the brand catalog, copies nothing', async () => {
    const { service, prisma, catalog, events, calls } = setup({
      role: 'franchise_owner',
    });
    const res = await service.pushMenuToLocations('f-1', 'u-owner');
    expect(res).toEqual({
      deprecated: true,
      message: expect.any(String),
      outlets: [
        { businessId: 'b-1', revision: 8, linked: true },
        { businessId: 'b-2', revision: 3, linked: false },
      ],
    });
    expect(calls).toEqual(['lock', 'members', 'bump:b-1', 'bump:b-2']);
    expect(catalog.lockBrandCatalogsInTx).toHaveBeenCalledWith(
      expect.anything(),
      ['f-1'],
    );
    expect(prisma.catalogHead.updateMany).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(events.emit).toHaveBeenCalledTimes(2);
  });

  it('only the named outlets, re-scoped to the franchise', async () => {
    const { service, calls } = setup({ role: 'franchise_owner' });
    const res = await service.pushMenuToLocations('f-1', 'u-owner', [
      'b-2',
      'elsewhere',
    ]);
    expect(res.outlets.map((o) => o.businessId)).toEqual(['b-2']);
    expect(calls).toEqual(['lock', 'members', 'bump:b-2']);
  });

  it('menu-template ignores its body and links every outlet', async () => {
    const { service, calls } = setup({ role: 'franchise_owner' });
    const res = await service.updateMenuTemplate(
      'f-1',
      { categories: ['x'] },
      'u-owner',
    );
    expect(res.outlets).toHaveLength(2);
    expect(calls).toEqual(['lock', 'members', 'bump:b-1', 'bump:b-2']);
  });

  it('404 without a brand menu, nothing bumped', async () => {
    const { service, catalog } = setup({
      role: 'franchise_owner',
      brand: false,
    });
    await expect(
      service.pushMenuToLocations('f-1', 'u-owner'),
    ).rejects.toMatchObject({ status: 404 });
    expect(catalog.bumpRevisionInTx).not.toHaveBeenCalled();
  });

  it.each([
    [null, 'FRANCHISE_ACCESS_DENIED'],
    ['viewer', 'ROLE_REQUIRED'],
  ])('a %s gets 403 %s and nothing runs', async (role, code) => {
    const { service, prisma } = setup({ role: role ?? undefined });
    await expect(
      service.pushMenuToLocations('f-1', 'u-x'),
    ).rejects.toMatchObject({ status: 403, response: { code } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
