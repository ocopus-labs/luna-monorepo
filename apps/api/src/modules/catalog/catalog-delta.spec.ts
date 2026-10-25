// RX-17 (CAT-10a): the writer records which items a revision changed.
import { CATALOG_DELTA_MAX_ITEMS } from '@ocopus/domain';
import { changedItemIds } from './catalog-delta';

const item = (id: string, price = 1, extra: Record<string, unknown> = {}) => ({
  id,
  name: id,
  price,
  ...extra,
});

describe('changedItemIds', () => {
  it('added, removed and edited items (any field, nested too), sorted', () => {
    const before = {
      items: [
        item('a'),
        item('b'),
        item('c', 1, { variants: [{ id: 'v1', price: 5 }] }),
        item('d'),
      ],
    };
    const after = {
      items: [
        item('d'),
        item('b', 2),
        item('c', 1, { variants: [{ id: 'v1', price: 6 }] }),
        item('e'),
      ],
    };
    expect(changedItemIds(before, after)).toEqual(['a', 'b', 'c', 'e']);
  });

  it('nothing changed: an empty list (recorded), not null', () => {
    const m = { items: [item('a'), item('b')] };
    expect(changedItemIds(m, structuredClone(m))).toEqual([]);
    expect(changedItemIds({ items: [] }, {})).toEqual([]);
  });

  it('more than CATALOG_DELTA_MAX_ITEMS: null (devices refetch the menu)', () => {
    const after = {
      items: Array.from({ length: CATALOG_DELTA_MAX_ITEMS + 1 }, (_, i) =>
        item(`i${i}`),
      ),
    };
    expect(changedItemIds({ items: [] }, after)).toBeNull();
    expect(
      changedItemIds({ items: [] }, { items: after.items.slice(1) }),
    ).toHaveLength(CATALOG_DELTA_MAX_ITEMS);
  });
});
