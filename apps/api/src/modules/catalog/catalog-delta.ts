import { CATALOG_DELTA_MAX_ITEMS } from '@ocopus/domain';

type WithItems = { items?: ReadonlyArray<{ id?: unknown }> | null };

/**
 * RX-17 (CAT-10a): the wire ids of the items that differ between two
 * effective menus (added, removed or any field changed, compared as the
 * wire serialises them), sorted. `null` when more than
 * `CATALOG_DELTA_MAX_ITEMS` changed: recorded as "not recorded", so devices
 * refetch the menu (a delta that large saves nothing). Pure.
 */
export function changedItemIds(
  before: WithItems,
  after: WithItems,
): string[] | null {
  const was = new Map<string, string>();
  for (const item of before.items ?? []) {
    if (typeof item?.id === 'string') was.set(item.id, JSON.stringify(item));
  }
  const changed = new Set<string>();
  const seen = new Set<string>();
  for (const item of after.items ?? []) {
    if (typeof item?.id !== 'string') continue;
    seen.add(item.id);
    if (was.get(item.id) !== JSON.stringify(item)) changed.add(item.id);
  }
  for (const id of was.keys()) if (!seen.has(id)) changed.add(id);
  if (changed.size > CATALOG_DELTA_MAX_ITEMS) return null;
  return [...changed].sort();
}
