import * as z from 'zod';
import {
  zCreateOrderDto,
  zOrderItemDto,
  zQuoteOrderDto,
} from '../generated/zod.gen';

/**
 * The order-item contract (docs/frontend/prd/_inputs/order-item-contract.md),
 * pinned server-side by apps/api `order-money.spec.ts`. Applies to
 * `POST /business/:businessId/orders` and `/orders/quote`; online and QR
 * checkouts price through the same engine.
 *
 * Two layers:
 *  1. Shape (`orderItemSchema`, `createOrderRequestSchema`,
 *     `quoteOrderRequestSchema`): what the client may send. The create DTO's
 *     ignored money fields (`taxRate`, `serviceCharge`) are omitted so a
 *     client can't start relying on them; totals always come from the quote.
 *  2. Against the menu (`orderItemsAgainstMenu`): the same checks the server
 *     makes, with the same messages, so a saved cart (session/local storage,
 *     offline queue) is re-resolved against the current menu before it is
 *     sent instead of failing with a 400 at checkout.
 */

/** One option object `{ id, name, price }` copied unchanged from the menu. */
export const modifierOptionSchema = z.object({
  id: z.string().min(1, 'Modifier option id is required'),
  name: z.string().min(1),
  price: z.number().min(0),
});

export const orderItemSchema = zOrderItemDto.extend({
  menuItemId: z.string().min(1),
  quantity: z.number().int().min(1),
  modifiers: z
    .object({
      size: modifierOptionSchema.optional(),
      spiceLevel: modifierOptionSchema.optional(),
      addOns: z.array(modifierOptionSchema).optional(),
      preparation: z.array(z.string()).optional(),
      removals: z.array(z.string()).optional(),
      specialInstructions: z.string().max(1000).optional(),
    })
    .optional(),
});
export type OrderItemInput = z.infer<typeof orderItemSchema>;

const items = z.array(orderItemSchema).min(1, 'Add at least one item').max(200);

export const createOrderRequestSchema = zCreateOrderDto
  .omit({ taxRate: true, serviceCharge: true })
  .extend({ items });
export type CreateOrderRequest = z.infer<typeof createOrderRequestSchema>;

export const quoteOrderRequestSchema = zQuoteOrderDto.extend({ items });
export type QuoteOrderRequest = z.infer<typeof quoteOrderRequestSchema>;

// ── Against the current menu ───────────────────────────────────────────

interface MenuOption {
  id: string;
  price: number;
}

/** The slice of `GET …/menu` the checks need. */
export interface MenuForPricing {
  items: Array<{
    id: string;
    name: string;
    price: number;
    isAvailable?: boolean;
    modifiers?: {
      sizes?: MenuOption[];
      spiceLevels?: MenuOption[];
      addOns?: MenuOption[];
    } | null;
  }>;
  modifierGroups?: Array<{ options: MenuOption[] }>;
}

/**
 * Mirrors `OrderService` item validation: every option id is looked up in one
 * flat index built from every item's sizes/spice levels/add-ons and every
 * modifier group's options, exactly as the server does.
 */
export function orderItemsAgainstMenu(menu: MenuForPricing) {
  const optionPrices = new Map<string, number>();
  for (const group of menu.modifierGroups ?? []) {
    for (const o of group.options) optionPrices.set(o.id, o.price);
  }
  for (const mi of menu.items) {
    for (const o of [
      ...(mi.modifiers?.sizes ?? []),
      ...(mi.modifiers?.spiceLevels ?? []),
      ...(mi.modifiers?.addOns ?? []),
    ]) {
      optionPrices.set(o.id, o.price);
    }
  }
  const menuItems = new Map(menu.items.map((mi) => [mi.id, mi]));

  return z.array(orderItemSchema).superRefine((list, ctx) => {
    list.forEach((item, i) => {
      const issue = (message: string, ...path: (string | number)[]) =>
        ctx.addIssue({ code: 'custom', message, path: [i, ...path] });
      const menuItem = menuItems.get(item.menuItemId);
      if (!menuItem) {
        issue(`Menu item "${item.name}" (${item.menuItemId}) not found`, 'menuItemId');
        return;
      }
      if (menuItem.isAvailable === false) {
        issue(`Menu item "${menuItem.name}" is currently unavailable`, 'menuItemId');
      }
      if (item.basePrice !== menuItem.price) {
        issue(
          `Price mismatch for "${menuItem.name}": submitted ${item.basePrice}, actual ${menuItem.price}`,
          'basePrice',
        );
      }
      const check = (
        option: { id: string; name: string; price: number } | undefined,
        unknown: string,
        label: string,
        ...path: (string | number)[]
      ) => {
        if (!option) return;
        const expected = optionPrices.get(option.id);
        if (expected === undefined) issue(unknown, 'modifiers', ...path);
        else if (option.price !== expected) {
          issue(
            `Price mismatch for ${label} "${option.name}": submitted ${option.price}, actual ${expected}`,
            'modifiers',
            ...path,
          );
        }
      };
      const m = item.modifiers;
      check(m?.size, `Unknown size modifier "${m?.size?.name}" for "${menuItem.name}"`, 'size', 'size');
      check(
        m?.spiceLevel,
        `Unknown spice modifier "${m?.spiceLevel?.name}" for "${menuItem.name}"`,
        'spice level',
        'spiceLevel',
      );
      m?.addOns?.forEach((addOn, j) =>
        check(addOn, `Unknown add-on "${addOn.name}" for "${menuItem.name}"`, 'add-on', 'addOns', j),
      );
    });
  });
}
