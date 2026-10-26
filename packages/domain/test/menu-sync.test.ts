import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  applyCatalogDelta,
  createHubRuntime,
  foldMenuDelta,
  hubApply,
  localOrderFromHub,
  menuProjection,
  type CatalogDeltaChanges,
  type OfflineCommand,
} from '../src';
// @ts-expect-error -- a plain .mjs build script without types
import { OUT } from '../scripts/build-hub-runtime.mjs';

// RX-18 (CAT-10b): what a device does with a menu delta for the copy it holds
// (client-core and the hub make the same decision), and the hub runtime's
// `syncMenu`, checked against the bundle the Rust hub embeds.

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolve(here, 'fixtures/hub-menu-sync.json');

const item = (id: string, createdAt: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: id,
  price: 10,
  categoryId: 'c1',
  createdAt,
  sortOrder: 0,
  ...extra,
});

const HELD = {
  revision: 4,
  menuVersion: 1,
  projection: 'w2.staff',
  lastPublished: '2026-10-01T00:00:00.000Z',
  categories: [{ id: 'c1', requiresKitchen: false }],
  modifierGroups: [],
  groups: [],
  totalCategories: 1,
  totalItems: 2,
  totalModifierGroups: 0,
  items: [item('a', '2026-01-01'), item('b', '2026-01-02', { price: 25 })],
};

const delta = (over: Partial<CatalogDeltaChanges> = {}): CatalogDeltaChanges => ({
  full: false,
  since: 4,
  revision: 6,
  menuVersion: 1,
  projection: 'w2.staff',
  lastPublished: '2026-10-01T00:00:00.000Z',
  items: [item('b', '2026-01-02', { price: 30 }), item('c', '2026-01-03', { foodCost: 3, commissionValue: 2 })],
  removedItemIds: ['a'],
  categories: [{ id: 'c1', requiresKitchen: false }],
  modifierGroups: [],
  groups: [],
  ...over,
});

const UNCHANGED = delta({ revision: 4, items: [], removedItemIds: [] });

describe('menuProjection', () => {
  it('is the wire level and whether the role reads commission', () => {
    expect(menuProjection('staff', '2')).toBe('w2.staff');
    expect(menuProjection('manager', '2')).toBe('w2.commission');
    expect(menuProjection('restaurant_owner', ['2'])).toBe('w2.commission');
    expect(menuProjection(null, undefined)).toBe('w1.staff');
    expect(menuProjection('cashier', 'garbage')).toBe('w1.staff');
  });
});

describe('foldMenuDelta', () => {
  it('applies a delta (the same fold as applyCatalogDelta) and keeps the projection', () => {
    const fold = foldMenuDelta(HELD, delta());
    expect(fold.kind).toBe('applied');
    if (fold.kind !== 'applied') return;
    expect(fold.menu).toEqual(applyCatalogDelta(HELD, delta()));
    expect(fold.menu.items.map((i) => [i.id, i.price])).toEqual([
      ['b', 30],
      ['c', 10],
    ]);
    expect(fold.menu.projection).toBe('w2.staff');
    expect(HELD.items).toHaveLength(2);
  });

  it('nothing moved: the same object back, so a device skips re-storing it', () => {
    const fold = foldMenuDelta(HELD, UNCHANGED);
    expect(fold).toEqual({ kind: 'unchanged', menu: HELD });
    expect(fold.kind === 'unchanged' && fold.menu).toBe(HELD);
  });

  it('a same-revision answer whose small collections differ is applied, not skipped', () => {
    for (const over of [
      { posLayout: { tabs: [{ id: 't' }] } },
      { categories: [{ id: 'c1', requiresKitchen: true }] },
      { lastPublished: '2026-10-02T00:00:00.000Z' },
      { menuVersion: 2 },
      { groups: [{ id: 'q' }] },
    ]) {
      expect(foldMenuDelta(HELD, { ...UNCHANGED, ...over }).kind).toBe('applied');
    }
  });

  it('resyncs in full: server full, gap, another projection, unknown shape', () => {
    expect(foldMenuDelta(HELD, { full: true, since: 4, revision: 9 })).toEqual({ kind: 'resync', reason: 'full' });
    expect(foldMenuDelta(HELD, delta({ since: 3 }))).toEqual({ kind: 'resync', reason: 'gap' });
    expect(foldMenuDelta(HELD, delta({ projection: 'w2.commission' }))).toEqual({
      kind: 'resync',
      reason: 'projection',
    });
    // A copy saved before the server echoed its projection is refetched once.
    const { projection: _p, ...unstamped } = HELD;
    expect(foldMenuDelta(unstamped, delta())).toEqual({ kind: 'resync', reason: 'projection' });
    // An older API that doesn't echo it either: still folds.
    const { projection: _q, ...oldApi } = delta();
    expect(foldMenuDelta(unstamped, oldApi).kind).toBe('applied');
    for (const bad of [
      null,
      'x',
      { ...delta(), items: [{ name: 'no id' }] },
      { ...delta(), removedItemIds: [1] },
      { ...delta(), categories: undefined },
      { ...delta(), revision: 3 },
      { ...delta(), full: 'no' },
    ]) {
      expect(foldMenuDelta(HELD, bad)).toEqual({ kind: 'resync', reason: 'shape' });
    }
  });
});

const KIT = { tax: { mode: 'flat' }, flatRate: 0 };

function sellB(n: number): OfflineCommand {
  return {
    v: 1,
    id: `0192f3a1-7c00-7abc-8def-c0${String(n).padStart(10, '0')}`,
    businessId: 'biz-0001',
    deviceId: 'till-a',
    seq: n,
    prevHash: '',
    actorUserId: 'u-1',
    capturedAt: '2026-10-26T10:00:00.000Z',
    clock: { skewMs: 0, highWater: '2026-10-26T10:00:00.000Z' },
    grantId: 'g-1',
    menuRevision: 6,
    kind: 'order.create',
    dependsOn: [],
    payload: {
      orderType: 'takeaway',
      items: [{ menuItemId: 'b', name: 'b', quantity: 1, basePrice: 1 }],
      offline: {
        orderId: `0192f3a1-7c00-7abc-8def-a0${String(n).padStart(10, '0')}`,
        lineIds: [`0192f3a1-7c00-7abc-8def-d0${String(n).padStart(10, '0')}`],
      },
    },
    sig: 'x',
  } as unknown as OfflineCommand;
}

type Runtime = ReturnType<typeof createHubRuntime>;

/** The steps the Rust hub replays: each delta and the runtime's answer. */
function runSync(
  rt: Runtime,
): { delta: unknown; answer: string; priceOfB: number | null; orders: Record<string, unknown> }[] {
  const steps = [
    { full: true, since: 4, revision: 9 },
    delta({ since: 3 }),
    delta({ projection: 'w2.commission' }),
    UNCHANGED,
    delta(),
    // Now at 6: the same delta again is a gap.
    delta(),
    delta({ since: 6, revision: 6, items: [], removedItemIds: [] }),
  ];
  return steps.map((d) => {
    const answer = rt.syncMenu(JSON.stringify(d));
    const sold = JSON.parse(rt.apply('{}', JSON.stringify(sellB(1)))) as { orders: Record<string, unknown> };
    const order = localOrderFromHub(Object.values(sold.orders)[0] as Record<string, unknown>);
    return { delta: d, answer, priceOfB: order?.items[0]?.basePrice ?? null, orders: sold.orders };
  });
}

describe('hub runtime syncMenu', () => {
  it('setKit swaps the kit and keeps the menu (also after a fold)', () => {
    const rt = createHubRuntime();
    const charged = JSON.stringify({ ...KIT, flatRate: 18, serviceChargeRate: 10 });
    expect(rt.setKit(charged)).toBe(-1);
    rt.setContext(JSON.stringify(HELD), JSON.stringify(KIT));
    const plain = JSON.parse(rt.apply('{}', JSON.stringify(sellB(3)))) as unknown;
    expect(rt.setKit(charged)).toBe(4);
    const withCharge = JSON.parse(rt.apply('{}', JSON.stringify(sellB(3)))) as unknown;
    expect(withCharge).not.toEqual(plain);
    const fresh = createHubRuntime();
    fresh.setContext(JSON.stringify(HELD), charged);
    expect(withCharge).toEqual(JSON.parse(fresh.apply('{}', JSON.stringify(sellB(3)))));
    // A delta folded after keeps the swapped kit.
    rt.syncMenu(JSON.stringify(delta()));
    fresh.setContext(JSON.stringify(applyCatalogDelta(HELD, delta())), charged);
    expect(JSON.parse(rt.apply('{}', JSON.stringify(sellB(3))))).toEqual(
      JSON.parse(fresh.apply('{}', JSON.stringify(sellB(3)))),
    );
  });

  it('without a menu set, asks for the whole menu', () => {
    expect(createHubRuntime().syncMenu(JSON.stringify(delta()))).toBe('!none');
  });

  it('folds into the menu last set, re-prices with it and serves the STAFF projection', () => {
    const rt = createHubRuntime();
    expect(rt.setContext(JSON.stringify(HELD), JSON.stringify(KIT))).toBe(4);
    expect(rt.syncMenu('not json')).toBe('!shape');
    expect(rt.syncMenu(JSON.stringify(UNCHANGED))).toBe('=');
    const out = rt.syncMenu(JSON.stringify(delta()));
    const menu = JSON.parse(out) as typeof HELD;
    expect(menu.revision).toBe(6);
    expect(menu.items.map((i) => i.id)).toEqual(['b', 'c']);
    expect(menu.items[1]).not.toHaveProperty('foodCost');
    expect(menu.items[1]).not.toHaveProperty('commissionValue');
    // The reducer prices with the folded menu (b went 25 → 30).
    const sold = hubApply({}, sellB(2), null);
    expect(Object.keys(sold.orders)).toHaveLength(1);
    const viaRuntime = JSON.parse(rt.apply('{}', JSON.stringify(sellB(2)))) as { orders: Record<string, unknown> };
    expect(localOrderFromHub(Object.values(viaRuntime.orders)[0] as Record<string, unknown>)!.items[0]!.basePrice).toBe(30);
    // The stored copy folds the same as a fresh projection of the server's menu.
    const fresh = createHubRuntime();
    expect(JSON.parse(fresh.projectMenu(JSON.stringify(applyCatalogDelta(HELD, delta()))))).toEqual(menu);
    // A delta from the old revision is now a gap.
    expect(rt.syncMenu(JSON.stringify(delta()))).toBe('!gap');
  });

  it('the bundle answers like the module; the Rust fixture is current (UPDATE_HUB_FIXTURE=1 rewrites it)', () => {
    const viaModule = createHubRuntime();
    viaModule.setContext(JSON.stringify(HELD), JSON.stringify(KIT));
    const sandbox: Record<string, unknown> = {};
    vm.createContext(sandbox);
    vm.runInContext(readFileSync(OUT as string, 'utf8'), sandbox);
    const viaBundle = sandbox.LunaHub as Runtime;
    viaBundle.setContext(JSON.stringify(HELD), JSON.stringify(KIT));
    const steps = runSync(viaModule);
    expect(runSync(viaBundle)).toEqual(steps);
    expect(steps.map((s) => s.answer.slice(0, 1))).toEqual(['!', '!', '!', '=', '{', '!', '=']);
    expect(steps.map((s) => s.priceOfB)).toEqual([25, 25, 25, 25, 30, 30, 30]);
    const fixture = {
      $comment:
        'RX-18 hub parity: the Rust hub sets this menu and kit, feeds these menu deltas through the embedded runtime and must get these answers and prices (generated by packages/domain/test/menu-sync.test.ts).',
      menu: HELD,
      kit: KIT,
      sell: sellB(1),
      steps,
    };
    const text = `${JSON.stringify(fixture, null, 2)}\n`;
    if (process.env.UPDATE_HUB_FIXTURE === '1' || !existsSync(FIXTURE)) writeFileSync(FIXTURE, text);
    expect(readFileSync(FIXTURE, 'utf8').replace(/\r\n/g, '\n')).toBe(text);
  });
});
