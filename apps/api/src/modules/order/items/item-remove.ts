// CH-8: OrderService.removeItemFromOrder as named steps, in the one
// transaction `withLockedOrder` opens: the order still takes edits → the
// line, never the last live one → paid-order and void rules → the discount
// share → re-priced write, the line's stock back (or wasted); then the stock
// state and the socket event.
import { BadRequestException } from '@nestjs/common';
import type { OrderAuditEntry, OrderItem, OrderPricing } from '../interfaces';
import type {
  ItemRef,
  LockedOrder,
  OrderItemsDeps,
  StockedWrite,
  Tx,
} from '../interfaces/order-items.interface';
import {
  assertActiveOrder,
  assertEditableOrder,
  findLine,
  liveLines,
  repricedAnswer,
  stockScopeOf,
} from './item-common';

/** The line coming off, and the order's lines without it. */
interface Removal {
  input: ItemRef;
  existing: LockedOrder;
  items: OrderItem[];
  itemToRemove: OrderItem;
  filteredItems: OrderItem[];
}

function takeLineOff(input: ItemRef, existing: LockedOrder): Removal {
  const items = existing.items as unknown as OrderItem[];
  const itemToRemove = findLine(items, input.itemId);
  const filteredItems = items.filter((i) => i.id !== input.itemId);
  if (liveLines(filteredItems).length === 0) {
    throw new BadRequestException(
      'Cannot remove the last item. Cancel the order instead.',
    );
  }
  return { input, existing, items, itemToRemove, filteredItems };
}

/**
 * QA P1-7: removing a line the kitchen already has is a void after the KOT.
 * Below MANAGER it goes through Void (cancel the line) with a manager's
 * approval; this route carries no token, so it refuses.
 */
async function approveRemoval(
  tx: Tx,
  r: Removal,
  deps: OrderItemsDeps,
): Promise<void> {
  const { actor, orderId } = r.input;
  await deps.requireOrderActionApproval(tx, {
    businessId: actor.businessId,
    orderId,
    staffId: actor.userId,
    actor: actor.member,
    action: 'void',
    sentToKitchen: deps.lineSentToKitchen(r.existing, r.itemToRemove),
    itemId: r.itemToRemove.id,
  });
}

function removalTrailEntry(r: Removal, afterPayment: boolean): OrderAuditEntry {
  return {
    action: 'order.item_removed',
    performedBy: r.input.actor.userId,
    performedAt: new Date().toISOString(),
    details: {
      itemId: r.input.itemId,
      itemName: r.itemToRemove.name,
      ...(afterPayment && { afterPayment: true }),
    },
  };
}

async function removeTx(
  tx: Tx,
  input: ItemRef,
  existing: LockedOrder,
  deps: OrderItemsDeps,
): Promise<StockedWrite> {
  assertEditableOrder(existing, deps);
  assertActiveOrder(existing);
  const r = takeLineOff(input, existing);
  const afterPayment = deps.assertCanEditSettledOrder(
    existing,
    input.actor.member,
  );
  await approveRemoval(tx, r, deps);
  const existingPricing = existing.pricing as unknown as OrderPricing;
  // RX-20: a STAFF removal can't leave the bill's discounts above the cap.
  deps.assertLineDiscountShareKept(
    r.items,
    r.filteredItems,
    existingPricing,
    input.actor.member,
  );
  const pricing = deps.repriceFrom(existingPricing, liveLines(r.filteredItems));
  const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];
  auditTrail.push(removalTrailEntry(r, afterPayment));
  // The removed line's stock comes back, or is waste if the kitchen had
  // started it (D3). Built before the write: nothing in the write touches
  // the removed line (it isn't in `filteredItems`).
  const removed = {
    ...r.itemToRemove,
    cancelledAfterPrep: deps.kitchenStarted(r.itemToRemove),
  };
  return deps.withStock(
    tx,
    await deps.writeRepricedOrder(tx, existing, input.actor.userId, {
      items: r.filteredItems,
      pricing,
      auditTrail,
    }),
    stockScopeOf(input.actor, existing),
    [removed],
  );
}

export async function removeItemFromOrder(
  input: ItemRef,
  deps: OrderItemsDeps,
) {
  const { businessId } = input.actor;
  const result = await deps.withLockedOrder(
    businessId,
    input.orderId,
    (tx, existing) => removeTx(tx, input, existing, deps),
  );
  return repricedAnswer(deps, businessId, 'Item removed from order', result);
}
