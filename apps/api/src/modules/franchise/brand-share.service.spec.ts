import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { MenuItem } from 'src/modules/menu';
import { BrandShareService } from './brand-share.service';
import type { ShareWorld } from './brand-share-plan';

jest.mock('src/lib/franchise', () => ({
  ...jest.requireActual<object>('src/lib/franchise'),
  hqScope: jest.fn(),
  recordFranchiseAudit: jest.fn(() => Promise.resolve()),
}));
jest.mock('./brand-share-world', () => ({
  loadShareWorld: jest.fn(),
  loadLinkRecipes: jest.fn(() => Promise.resolve(new Map())),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const lib = require('src/lib/franchise') as {
  hqScope: jest.Mock;
  recordFranchiseAudit: jest.Mock;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const worldMod = require('./brand-share-world') as {
  loadShareWorld: jest.Mock;
};

const NOW = '2026-11-15T10:00:00.000Z';
/** The order the mocked writes ran in, as `step:business` labels. */
type CallLog = string[];
type ItemId = MenuItem['id'];
type BusinessId = ShareWorld['outlets'][number]['businessId'];
const item = (id: ItemId, over: Partial<MenuItem> = {}): MenuItem => ({
  id,
  name: 'Cotton kurta',
  categoryId: 'c1',
  price: 999,
  isAvailable: true,
  sortOrder: 1,
  sku: 'MFFK01',
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});
const menu = (items: MenuItem[]) => ({
  categories: [
    {
      id: 'c1',
      name: 'Kurtas',
      sortOrder: 1,
      isActive: true,
      createdAt: NOW,
      updatedAt: NOW,
    },
  ],
  items,
  modifierGroups: [],
});

function scopeOf(ids: BusinessId[]) {
  const outlets = ids.map((id) => ({
    businessId: id,
    name: id,
    currency: 'INR',
    status: 'active',
    relation: 'company',
    hqAccess: 'manager',
  }));
  return {
    franchiseId: 'f1',
    userId: 'u1',
    role: 'franchise_owner',
    outlets,
    ids,
    byId: new Map(outlets.map((o) => [o.businessId, o])),
  };
}

/** A jest mock that logs `label(args)` into `calls`, then answers `value`. */
function logged<A extends unknown[]>(
  calls: CallLog,
  label: (args: A) => string,
  value: (args: A) => unknown,
) {
  return jest.fn((...args: A) => {
    calls.push(label(args));
    return Promise.resolve(value(args));
  });
}

/** A write mock's arguments: tx, the business (or franchise), the mutation. */
type WriteArgs = [unknown, string, (d: unknown) => unknown];

const BRAND_ROW = {
  id: 'bc',
  franchiseId: 'f1',
  currency: 'INR',
  pricePolicy: 'free',
  priceBandPct: null,
  lockedFields: [],
};

function brandMock(calls: CallLog) {
  return {
    findBrandCatalog: logged(
      calls,
      () => 'lock-brand',
      () => BRAND_ROW,
    ),
    createBrandCatalogInTx: jest.fn(),
    writeBrandInExistingTx: logged<WriteArgs>(
      calls,
      () => 'brand-write',
      ([, , mutate]) => {
        mutate({ categories: [], items: [], modifierGroups: [] });
        return {
          members: [
            { businessId: 'a', revision: 9 },
            { businessId: 'b', revision: 9 },
          ],
        };
      },
    ),
  };
}

function catalogMock(calls: CallLog) {
  return {
    lockHeadInTx: logged(
      calls,
      ([, b]: [unknown, string]) => `head:${b}`,
      () => ({ revision: 1 }),
    ),
    writeInExistingTx: logged<WriteArgs>(
      calls,
      ([, b]) => `archive:${b}`,
      ([, b, mutate]) => {
        mutate({ items: [{ id: b === 'a' ? 'x' : 's' }], groups: [] });
        return { revision: 5 };
      },
    ),
    writeOverrideInTx: logged(
      calls,
      ([, b]: [unknown, string]) => `override:${b}`,
      () => 10,
    ),
  };
}

function setup() {
  const calls: CallLog = [];
  const tx = {
    $executeRaw: jest.fn(() => Promise.resolve(0)),
    auditLog: {
      create: logged(
        calls,
        () => 'audit',
        () => ({}),
      ),
    },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    business: { findMany: jest.fn(() => Promise.resolve([])) },
  };
  const franchises = {
    validateFranchiseAccess: jest.fn(() => Promise.resolve('franchise_owner')),
    assertHqWritable: jest.fn(() => Promise.resolve()),
  };
  const brand = brandMock(calls);
  const catalog = catalogMock(calls);
  const adopter = {
    moveLinkInTx: logged(
      calls,
      ([, l]: [unknown, { businessId: string }]) => `move:${l.businessId}`,
      () => undefined,
    ),
    copyOptionRecipesInTx: jest.fn(() => Promise.resolve(0)),
  };
  const availability = { recompute: jest.fn(() => Promise.resolve([])) };
  const events = {
    emit: jest.fn(() => {
      calls.push('event');
      return true;
    }),
  };
  const svc = new BrandShareService(
    franchises as never,
    prisma as never,
    brand as never,
    catalog as never,
    adopter as never,
    availability as never,
    events as never,
  );
  return { svc, calls, prisma, franchises, catalog, brand, adopter, events };
}

function worldWith(outlets: ShareWorld['outlets']): ShareWorld {
  return {
    brandCatalogId: 'bc',
    currency: 'INR',
    policy: { pricePolicy: 'free', priceBandPct: null, lockedFields: [] },
    brand: { categories: [], items: [], modifierGroups: [] },
    outlets,
  };
}

const outletOf = (
  id: BusinessId,
  items: MenuItem[],
  skip: ShareWorld['outlets'][number]['skip'] = null,
) => ({
  businessId: id,
  name: id,
  skip,
  menu: menu(items),
  aliased: new Set<string>(),
  overrides: new Map(),
  openOrders: new Map(),
});

const OWNER = { franchiseId: 'f1', userId: 'u1' };
const SHARE_X = { businessId: 'a', itemIds: ['x'] };

/** The preview's fingerprint for the mocked world (what the web sends back). */
async function previewed(svc: BrandShareService) {
  return (await svc.previewShare(OWNER, SHARE_X)).planHash;
}

beforeEach(() => {
  jest.clearAllMocks();
  lib.hqScope.mockResolvedValue(scopeOf(['a', 'b']));
});

/** R2-1: an outlet selling one item with its own "Extras" library group. */
function withExtras(at: { outlet: string; item: string; pocketPrice: number }) {
  const groupId = `g-${at.outlet}`;
  const it = item(at.item, { modifierGroupIds: [groupId] });
  const extras = {
    id: groupId,
    name: 'Extras',
    required: false,
    multiSelect: true,
    options: [
      {
        id: `${groupId}-pocket`,
        name: 'Extra pocket',
        price: at.pocketPrice,
        sortOrder: 0,
      },
    ],
    sortOrder: 1,
    createdAt: NOW,
    updatedAt: NOW,
  };
  return {
    ...outletOf(at.outlet, [it]),
    menu: { ...menu([it]), modifierGroups: [extras] },
  };
}

describe('ML-5 BrandShareService isolation', () => {
  it('refuses anyone but a franchise owner before reading any outlet', async () => {
    const t = setup();
    t.franchises.validateFranchiseAccess.mockRejectedValue(
      new ForbiddenException({ code: 'ROLE_REQUIRED' }),
    );
    await expect(
      t.svc.share(
        { franchiseId: 'f1', userId: 'area-mgr' },
        { businessId: 'a', itemIds: ['x'], planHash: 'f'.repeat(64) },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      t.svc.previewMatch({ franchiseId: 'f1', userId: 'viewer' }, {}),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      t.svc.importAccess({ franchiseId: 'f1', userId: 'staff' }, true),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(t.franchises.validateFranchiseAccess).toHaveBeenCalledWith(
      'area-mgr',
      'f1',
      ['franchise_owner'],
    );
    expect(lib.hqScope).not.toHaveBeenCalled();
    expect(t.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('asks hqScope for owner roles only, and 404s a source outside the scope (another brand, another owner)', async () => {
    const t = setup();
    await expect(
      t.svc.share(
        { franchiseId: 'f1', userId: 'u1' },
        {
          businessId: 'other-owners-outlet',
          itemIds: ['x'],
          planHash: 'f'.repeat(64),
        },
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      t.svc.previewShare(
        { franchiseId: 'f1', userId: 'u1' },
        { businessId: 'other-owners-outlet', itemIds: ['x'] },
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(lib.hqScope).toHaveBeenCalledWith(expect.anything(), 'f1', 'u1', {
      roles: ['franchise_owner'],
    });
    expect(t.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('plans only over the outlets of the caller’s scope', async () => {
    const t = setup();
    worldMod.loadShareWorld.mockResolvedValue(
      worldWith([outletOf('a', [item('x')]), outletOf('b', [])]),
    );
    await t.svc.previewShare(
      { franchiseId: 'f1', userId: 'u1' },
      { businessId: 'a', itemIds: ['x'] },
    );
    const [call] = worldMod.loadShareWorld.mock.calls as Array<
      [unknown, { ids: string[] }]
    >;
    const scope = call[1];
    expect(scope.ids).toEqual(['a', 'b']);
  });

  it('writes nothing when a blocker refuses the share (409 CATALOG_SHARE_REFUSED)', async () => {
    const t = setup();
    worldMod.loadShareWorld.mockResolvedValue(
      worldWith([
        outletOf('a', [item('x')]),
        outletOf('f', [item('fx')], 'console_access'),
      ]),
    );
    const planHash = await previewed(t.svc);
    const err = await t.svc
      .share(OWNER, { ...SHARE_X, planHash })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'CATALOG_SHARE_REFUSED',
      details: {
        blockers: [
          expect.objectContaining({
            code: 'code_held_elsewhere',
            businessId: 'f',
          }),
        ],
      },
    });
    expect(t.catalog.writeInExistingTx).not.toHaveBeenCalled();
    expect(t.brand.writeBrandInExistingTx).not.toHaveBeenCalled();
    expect(t.events.emit).not.toHaveBeenCalled();
  });

  it('H4: an apply whose plan moved since the preview is 409 CATALOG_SHARE_PLAN_CHANGED, nothing written', async () => {
    const t = setup();
    worldMod.loadShareWorld.mockResolvedValue(
      worldWith([outletOf('a', [item('x')]), outletOf('b', [item('s')])]),
    );
    const planHash = await previewed(t.svc);
    // The sibling's price changed after the preview.
    worldMod.loadShareWorld.mockResolvedValue(
      worldWith([
        outletOf('a', [item('x')]),
        outletOf('b', [item('s', { price: 949 })]),
      ]),
    );
    const err = await t.svc
      .share(OWNER, { ...SHARE_X, planHash })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'CATALOG_SHARE_PLAN_CHANGED',
    });
    expect(t.catalog.lockHeadInTx).not.toHaveBeenCalled();
    expect(t.catalog.writeInExistingTx).not.toHaveBeenCalled();
    expect(t.brand.writeBrandInExistingTx).not.toHaveBeenCalled();
  });

  it('R3-2: the preview shows the copy’s size and option prices, and the hash binds them', async () => {
    const t = setup();
    const sized = (large: number) =>
      worldWith([
        outletOf('a', [
          item('x', {
            variantAxes: [{ key: 'size', label: 'Size' }],
            variants: [
              { id: 'x-m', values: { size: 'M' }, sortOrder: 0 },
              { id: 'x-l', values: { size: 'L' }, price: large, sortOrder: 1 },
            ],
            modifiers: {
              addOns: [
                { id: 'x-gift', name: 'Gift wrap', price: 50, sortOrder: 0 },
              ],
            },
          }),
        ]),
        outletOf('b', []),
      ]);
    worldMod.loadShareWorld.mockResolvedValue(sized(1100));
    const preview = await t.svc.previewShare(OWNER, SHARE_X);
    expect(preview.items[0]).toMatchObject({
      sizePrices: [
        { label: 'M', price: '999' },
        { label: 'L', price: '1100' },
      ],
      optionPrices: [{ label: 'Gift wrap', price: '50' }],
    });
    // The source's L moved after the preview.
    worldMod.loadShareWorld.mockResolvedValue(sized(1150));
    const err = await t.svc
      .share(OWNER, { ...SHARE_X, planHash: preview.planHash })
      .catch((e: unknown) => e);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'CATALOG_SHARE_PLAN_CHANGED',
    });
  });

  it('R2-1: a share whose sibling sells a shared add-on at another price previews and applies (stable planHash)', async () => {
    const t = setup();
    worldMod.loadShareWorld.mockResolvedValue(
      worldWith([
        withExtras({ outlet: 'a', item: 'x', pocketPrice: 30 }),
        withExtras({ outlet: 'b', item: 's', pocketPrice: 25 }),
      ]),
    );
    const preview = await t.svc.previewShare(OWNER, SHARE_X);
    const sibling = preview.links.find((l) => l.businessId === 'b');
    expect(sibling?.libraryChanges).toMatchObject([
      { name: 'Extra pocket', before: '25', after: '30' },
    ]);
    // The copied group's ids are minted again by every plan; the hash isn't.
    const out = await t.svc.share(OWNER, {
      ...SHARE_X,
      planHash: preview.planHash,
    });
    expect(out.ok).toBe(true);
    expect(t.brand.writeBrandInExistingTx).toHaveBeenCalled();
  });

  it('locks brand then only the written heads in id order, archives before the brand write, then links; events after', async () => {
    const t = setup();
    worldMod.loadShareWorld.mockResolvedValue(
      worldWith([
        outletOf('a', [item('x')]),
        outletOf('b', [item('s', { price: 949 })]),
        outletOf('c', [], 'console_access'),
      ]),
    );
    const planHash = await previewed(t.svc);
    t.calls.length = 0;
    const out = await t.svc.share(OWNER, { ...SHARE_X, planHash });
    expect(t.calls).not.toContain('head:c');
    expect(out.ok).toBe(true);
    expect(
      out.links.map((l) => [l.businessId, l.matchedBy, l.priceKept]),
    ).toEqual([
      ['a', 'source', false],
      ['b', 'code', true],
    ]);
    expect(t.calls.slice(0, 4)).toEqual([
      'lock-brand',
      'head:a',
      'head:b',
      'archive:a',
    ]);
    const at = (c: CallLog[number]) => t.calls.indexOf(c);
    expect(at('archive:b')).toBeLessThan(at('brand-write'));
    expect(at('brand-write')).toBeLessThan(at('move:a'));
    expect(at('move:b')).toBeLessThan(at('override:b'));
    expect(t.calls.filter((c) => c.startsWith('override'))).toEqual([
      'override:b',
    ]);
    expect(at('event')).toBeGreaterThan(at('audit'));
    expect(t.franchises.assertHqWritable).toHaveBeenCalledWith('f1', 'u1');
    expect(lib.recordFranchiseAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        franchiseId: 'f1',
        action: 'franchise.brand_items_shared',
      }),
    );
  });
});
