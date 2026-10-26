import { describe, expect, it, vi } from 'vitest';
import { applyCatalogDelta, priceSubmittedLines, reducerContextFrom } from '@ocopus/domain/browser';
import { fetchPosMenuRawSince, offlineReducerContext, type PosMenuRaw } from '../src';

// RX-17 (CAT-10a): the till's menu query fetches only what changed since the
// copy it holds (restored from the device store), folds it in, and falls
// back to the full menu on a gap, a mismatched delta or a failure. The
// pricing kit and the order pricing read the folded menu exactly like a
// fresh one.

const ok = (data: unknown) => ({
  data,
  error: undefined,
  response: new Response(null, { status: 200 }),
});
const fail = (status: number) => ({
  data: undefined,
  error: { message: 'nope' },
  response: new Response(null, { status }),
});

const item = (
  id: string,
  price: number,
  createdAt: string,
  extra: Record<string, unknown> = {},
) => ({
  id,
  name: id,
  price,
  categoryId: 'c',
  isAvailable: true,
  sortOrder: 0,
  createdAt,
  updatedAt: createdAt,
  ...extra,
});

const held = {
  menuVersion: 1,
  revision: 7,
  totalCategories: 1,
  totalItems: 3,
  totalModifierGroups: 0,
  categories: [
    { id: 'c', name: 'Wear', sortOrder: 0, isActive: true, createdAt: '', updatedAt: '' },
  ],
  modifierGroups: [],
  groups: [],
  items: [
    item('tee', 499, '2026-10-01T00:00:00.000Z'),
    item('jeans', 1999, '2026-10-02T00:00:00.000Z', {
      variantAxes: [{ key: 'size', label: 'Size' }],
      variants: [
        { id: 'j-30', values: { size: '30' }, sortOrder: 0 },
        { id: 'j-32', values: { size: '32' }, price: 2099, sortOrder: 1 },
      ],
    }),
    item('socks', 99, '2026-10-03T00:00:00.000Z'),
  ],
} as unknown as PosMenuRaw;

/** The server's menu at revision 9 and the delta 7 → 9. */
const fresh = {
  ...held,
  revision: 9,
  menuVersion: 1.1,
  totalItems: 3,
  items: [
    item('tee', 549, '2026-10-01T00:00:00.000Z'),
    item('jeans', 1999, '2026-10-02T00:00:00.000Z', {
      variantAxes: [{ key: 'size', label: 'Size' }],
      variants: [
        { id: 'j-30', values: { size: '30' }, sortOrder: 0 },
        { id: 'j-32', values: { size: '32' }, price: 2199, sortOrder: 1 },
      ],
    }),
    item('cap', 299, '2026-10-04T00:00:00.000Z'),
  ],
} as unknown as PosMenuRaw;
const delta = {
  full: false,
  since: 7,
  revision: 9,
  menuVersion: 1.1,
  items: [fresh.items[2], fresh.items[0], fresh.items[1]],
  removedItemIds: ['socks'],
  categories: fresh.categories,
  modifierGroups: [],
  groups: [],
};

function client(routes: Record<string, unknown>) {
  const GET = vi.fn((path: string) => Promise.resolve(routes[path] ?? fail(404)));
  return { client: { api: { GET } } as never, GET };
}

const MENU = '/api/v1/business/{businessId}/menu';
const CHANGES = '/api/v1/business/{businessId}/menu/changes';

describe('fetchPosMenuRawSince', () => {
  it('asks for the changes since the held revision and folds them in (= the full menu)', async () => {
    const c = client({ [CHANGES]: ok(delta), [MENU]: ok(fresh) });
    const out = await fetchPosMenuRawSince(c.client, 'b1', held);
    expect(c.GET).toHaveBeenCalledTimes(1);
    expect(c.GET).toHaveBeenCalledWith(CHANGES, {
      params: { path: { businessId: 'b1' }, query: { since: 7 } },
    });
    expect(out).toEqual(fresh);
    // The held copy is untouched (it may be the query cache's frozen data).
    expect(held.items).toHaveLength(3);
    expect(held.revision).toBe(7);
  });

  it('the pricing kit and order pricing read the folded menu like a fresh one', async () => {
    const out = await fetchPosMenuRawSince(client({ [CHANGES]: ok(delta) }).client, 'b1', held);
    expect(offlineReducerContext(out, null)).toEqual(reducerContextFrom(fresh, null));
    const lines = [
      { menuItemId: 'jeans', variantId: 'j-32', name: 'jeans', quantity: 2, basePrice: 2199 },
    ];
    expect(priceSubmittedLines(out as never, lines as never)).toEqual(
      priceSubmittedLines(fresh as never, lines as never),
    );
  });

  it('full, a delta from another revision, or a failed call: the full menu', async () => {
    for (const changes of [
      ok({ full: true, since: 7, revision: 9 }),
      ok({ ...delta, since: 6 }),
      fail(404),
      fail(500),
    ]) {
      const c = client({ [CHANGES]: changes, [MENU]: ok(fresh) });
      await expect(fetchPosMenuRawSince(c.client, 'b1', held)).resolves.toEqual(fresh);
      expect(c.GET).toHaveBeenLastCalledWith(MENU, { params: { path: { businessId: 'b1' } } });
    }
  });

  it('no held copy (or one without a revision): straight to the full menu', async () => {
    for (const h of [undefined, null, { ...held, revision: undefined } as unknown as PosMenuRaw]) {
      const c = client({ [MENU]: ok(fresh) });
      await expect(fetchPosMenuRawSince(c.client, 'b1', h)).resolves.toEqual(fresh);
      expect(c.GET).toHaveBeenCalledTimes(1);
      expect(c.GET).toHaveBeenCalledWith(MENU, { params: { path: { businessId: 'b1' } } });
    }
  });

  it('applyCatalogDelta refuses a delta that does not start at the menu', () => {
    expect(() => applyCatalogDelta(held, { ...delta, since: 8 } as never)).toThrow();
  });
});
