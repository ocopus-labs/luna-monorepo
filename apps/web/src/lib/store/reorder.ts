import type { ReorderDiff } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import type { CartState } from './cart-state.svelte';

/**
 * Put a past order's lines in the cart (ONL-FR-55, CX4): the lines of the
 * reorder diff that are on today's menu, each with its options (already
 * re-resolved at today's prices by the API) and today's base price. The
 * guest saw what changed first (`ReorderDialog`) unless nothing did. The
 * quote prices the cart; nothing here is a total. Returns the status line.
 */
export function applyReorder(cart: CartState, diff: ReorderDiff): string {
  let added = 0;
  for (const { line, item } of diff.add) {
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
  }
  return added > 0 ? m.store_reorder_in_cart({ count: added }) : m.store_reorder_nothing();
}
