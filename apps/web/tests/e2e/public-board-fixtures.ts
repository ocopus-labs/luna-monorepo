import type { Owner } from './catalog-fixtures';
import { createOrder, orderStatus, restaurantOwner, type SeededOrder } from './orders-fixtures';
import { seedPosMenu, type PosMenuSeed } from './pos-fixtures';

/**
 * The public order board through the real API (public-display-tracking-brief
 * §4, BE-PUB-01..05): a restaurant with a small menu, the board switch and
 * ready window written through Settings' own endpoint, and takeaway orders
 * moved through the kitchen statuses.
 */

export interface BoardHost {
  host: Owner;
  menu: PosMenuSeed;
}

export async function boardHost(tag: string, name: string): Promise<BoardHost> {
  const host = await restaurantOwner(tag, name);
  const menu = await seedPosMenu(host);
  return { host, menu };
}

/** `PATCH …/settings` `display` (MANAGER+), as the Order board settings section saves it. */
export async function setBoard(
  host: Owner,
  display: { publicBoard?: boolean; readyWindowMinutes?: number },
): Promise<void> {
  await host.call('PATCH', `/api/v1/business/${host.business.id}/settings`, { display });
}

/**
 * A takeaway Paneer tikka: shows in Preparing once placed (POS orders start
 * `active`). Food, not a drink: `seedPosMenu`'s Drinks are ready to serve, so
 * a drinks-only order is `ready` as it is placed.
 */
export async function takeaway(b: BoardHost): Promise<SeededOrder> {
  return createOrder(b.host, {
    orderType: 'takeaway',
    items: [{ menuItemId: b.menu.paneer, name: 'Paneer tikka', quantity: 1, basePrice: 260 }],
  });
}

/** Through the kitchen: `active` → `preparing` → `ready` (one step at a time). */
export async function markReady(b: BoardHost, order: SeededOrder): Promise<void> {
  try {
    await orderStatus(b.host, order.id, 'preparing');
  } catch {
    // Already preparing (or sent back): go straight on.
  }
  await orderStatus(b.host, order.id, 'ready');
}

/**
 * Collected, then recalled to Ready (BE-ORD-08): the API's way back into
 * Ready, which writes a new `readyAt`.
 */
export async function completeAndRecall(b: BoardHost, order: SeededOrder): Promise<void> {
  await orderStatus(b.host, order.id, 'completed');
  await b.host.call('POST', `/api/v1/business/${b.host.business.id}/orders/${order.id}/recall`, {});
}

/** What the board shows for an order (D7): the daily number, else the last part. */
export function boardNumber(o: { orderNumber: string; dailyNumber?: number | null }): string {
  return o.dailyNumber ? String(o.dailyNumber) : (o.orderNumber.split('-').at(-1) ?? o.orderNumber);
}
