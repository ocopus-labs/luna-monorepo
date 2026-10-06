/**
 * The library modifier groups attached to a menu item (BE-43), resolved from
 * the item's ordered `modifierGroupIds` against the menu's `modifierGroups`.
 * Ids with no group (a group deleted out from under a stale blob) are skipped.
 * Shared by the staff catalog and the public storefront menus.
 */
export function resolveAttachedModifierGroups<G extends { id: string }>(
  item: { modifierGroupIds?: readonly string[] | null },
  groups: ReadonlyArray<G> | null | undefined,
): G[] {
  const byId = new Map((groups ?? []).map((g) => [g.id, g]));
  return (item.modifierGroupIds ?? [])
    .map((id) => byId.get(id))
    .filter((g): g is G => g !== undefined);
}
