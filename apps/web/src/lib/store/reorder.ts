import type { ReorderResult, StoreMenu } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import type { CartState } from './cart-state.svelte';

/**
 * Put a past order's lines in the cart (ONL-FR-55): each line keeps its
 * options (already re-resolved at today's prices by the API) and is checked
 * against this menu. Returns what to tell the customer.
 */
export function applyReorder(cart: CartState, menu: StoreMenu, result: ReorderResult): string {
  const items = new Map(menu.categories.flatMap((c) => c.items).map((i) => [i.id, i]));
  let added = 0;
  let plain = 0;
  for (const line of result.items) {
    const item = items.get(line.menuItemId);
    if (!item || !item.isAvailable) continue;
    const mods = (line.modifiers ?? {}) as {
      size?: { id: string; name: string; price: number };
      spiceLevel?: { id: string; name: string; price: number };
      addOns?: { id: string; name: string; price: number }[];
      removals?: string[];
      specialInstructions?: string;
    };
    cart.add(
      {
        menuItemId: item.id,
        name: item.name,
        image: item.image,
        veg: item.veg,
        basePrice: item.price,
        ...(mods.size && { size: mods.size }),
        ...(mods.spiceLevel && { spiceLevel: mods.spiceLevel }),
        addOns: mods.addOns ?? [],
        removals: mods.removals ?? [],
        ...(mods.specialInstructions && { specialInstructions: mods.specialInstructions }),
        quantity: line.quantity,
      },
      'reorder',
    );
    added += 1;
    if (line.optionsChanged) plain += 1;
  }
  const missing = result.unavailable.filter(Boolean);
  const parts = [added > 0 ? m.store_reorder_added({ count: added }) : m.store_reorder_nothing()];
  if (plain > 0) parts.push(m.store_reorder_changed({ count: plain }));
  if (missing.length > 0) parts.push(m.store_reorder_missing({ items: missing.join(', ') }));
  return parts.join(' ');
}
