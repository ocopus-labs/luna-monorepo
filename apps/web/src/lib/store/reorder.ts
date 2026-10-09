import type { ReorderResult, StoreMenu } from '@ocopus/client-core';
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
    const m = (line.modifiers ?? {}) as {
      size?: { id: string; name: string; price: number };
      spiceLevel?: { id: string; name: string; price: number };
      addOns?: { id: string; name: string; price: number }[];
      removals?: string[];
      specialInstructions?: string;
    };
    cart.add({
      menuItemId: item.id,
      name: item.name,
      image: item.image,
      veg: item.veg,
      basePrice: item.price,
      ...(m.size && { size: m.size }),
      ...(m.spiceLevel && { spiceLevel: m.spiceLevel }),
      addOns: m.addOns ?? [],
      removals: m.removals ?? [],
      ...(m.specialInstructions && { specialInstructions: m.specialInstructions }),
      quantity: line.quantity,
    });
    added += 1;
    if (line.optionsChanged) plain += 1;
  }
  const missing = result.unavailable.filter(Boolean);
  const parts = [
    added > 0
      ? `Added ${added} ${added === 1 ? 'item' : 'items'} from your last order.`
      : 'Nothing from your last order is available now.',
  ];
  if (plain > 0) parts.push(`${plain} had options that changed; check them in your cart.`);
  if (missing.length > 0) parts.push(`Not available: ${missing.join(', ')}.`);
  return parts.join(' ');
}
