import type { MenuItem, PublicStorefront, StoreMenu } from '@ocopus/client-core';

/**
 * The dishes the home shows (CX2): the owner's picks in their order, on the
 * menu and on sale now, else suggestions the same way the menu page picks
 * them (tagged best/popular/chef, then top rated, then with a photo), up to
 * six. None when the owner turned the row off for the online pages.
 */
export function pickFeatured(
  menu: StoreMenu | null,
  storefront: Pick<PublicStorefront, 'featured' | 'recommended'>,
): { items: MenuItem[]; owners: boolean } {
  if (!menu || storefront.recommended === false) return { items: [], owners: false };
  const all = menu.categories.flatMap((c) => c.items);
  const ids = storefront.featured?.itemIds ?? [];
  if (ids.length) {
    const byId = new Map(all.map((i) => [i.id, i]));
    const items = ids.map((id) => byId.get(id)).filter((i): i is MenuItem => !!i && i.isAvailable);
    if (items.length) return { items: items.slice(0, 6), owners: true };
  }
  const available = all.filter((i) => i.isAvailable);
  const tagged = available.filter((i) => i.tags.some((t) => /best|popular|chef|recommend/i.test(t)));
  const rated = available
    .filter((i) => !tagged.includes(i) && i.avgRating !== null)
    .sort((a, b) => (b.avgRating ?? 0) - (a.avgRating ?? 0));
  const pictured = available.filter((i) => !tagged.includes(i) && !rated.includes(i) && i.image);
  const items = [...tagged, ...rated, ...pictured].slice(0, 6);
  // Fewer than two suggestions isn't a row worth showing.
  return { items: items.length >= 2 ? items : [], owners: false };
}
