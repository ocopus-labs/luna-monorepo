// CH-8: OrderService.updateItemQuantity as named steps, in the one
// transaction `withLockedOrder` opens: the order still takes edits → the
// line → fewer is a void (approval) → more checks stock → the line scaled →
// re-priced write + stock; then the stock state and the socket event.
import { BadRequestException } from '@nestjs/common';
import { optionIdsOf } from 'src/lib/inventory';
import { roundMoney } from 'src/lib/payments';
import type { OrderAuditEntry, OrderItem, OrderPricing } from '../interfaces';
import type {
  ItemQuantityInput,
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

/** The line whose quantity changes, on the order read under its lock. */
interface QuantityLine {
  input: ItemQuantityInput;
  existing: LockedOrder;
  item: OrderItem;
}

/** QA P1-7: fewer of a line the kitchen already has is a void of part of it. */
function approveFewer(
  tx: Tx,
  line: QuantityLine,
  deps: OrderItemsDeps,
): Promise<string | null> {
  const { input, existing, item } = line;
  if (input.dto.quantity >= item.quantity) return Promise.resolve(null);
  const { actor, orderId, dto } = input;
  return deps.requireOrderActionApproval(tx, {
    businessId: actor.businessId,
    orderId,
    staffId: actor.userId,
    actor: actor.member,
    action: 'void',
    sentToKitchen: deps.lineSentToKitchen(existing, item),
    token: dto.managerApprovalToken,
    itemId: item.id,
  });
}

/** More of an out dish is the same till decision as a new line (D5). */
async function checkMoreStock(
  input: ItemQuantityInput,
  item: OrderItem,
  deps: Pick<OrderItemsDeps, 'consumption'>,
): Promise<void> {
  if (input.dto.quantity <= item.quantity) return;
  const { overridden } = await deps.consumption.checkLines(
    input.actor.businessId,
    'pos',
    [
      {
        lineIndex: 0,
        menuItemId: item.menuItemId,
        name: item.name,
        optionIds: optionIdsOf(item.modifiers, item.variantId),
        stockOverride: input.dto.stockOverride === true,
      },
    ],
    new Map(),
  );
  if (overridden.length) item.stockOverride = true;
}

/**
 * The line at its new quantity; returns the old one. RX-20: a fixed line
 * discount scales with the line, so a quantity change never turns it into a
 * bigger share of the line (5 × ₹200 with ₹200 off cut to 1 is ₹40 off).
 */
function scaleLine(item: OrderItem, quantity: number): number {
  const oldQuantity = item.quantity;
  item.quantity = quantity;
  if (item.lineDiscount?.type === 'fixed') {
    item.lineDiscount = {
      ...item.lineDiscount,
      value: roundMoney((item.lineDiscount.value * quantity) / oldQuantity),
    };
  }
  item.totalPrice = roundMoney((item.totalPrice / oldQuantity) * quantity);
  return oldQuantity;
}

interface QuantityChange {
  oldQuantity: number;
  afterPayment: boolean;
  lessApprovedBy: string | null;
}

function quantityTrailEntry(
  input: ItemQuantityInput,
  change: QuantityChange,
): OrderAuditEntry {
  return {
    action: 'order.item_quantity_updated',
    performedBy: input.actor.userId,
    performedAt: new Date().toISOString(),
    details: {
      itemId: input.dto.itemId,
      oldQuantity: change.oldQuantity,
      newQuantity: input.dto.quantity,
      ...(change.afterPayment && { afterPayment: true }),
      ...(change.lessApprovedBy && {
        approvedBy: change.lessApprovedBy,
        approval: 'manager_pin',
      }),
    },
  };
}

async function quantityTx(
  tx: Tx,
  input: ItemQuantityInput,
  existing: LockedOrder,
  deps: OrderItemsDeps,
): Promise<StockedWrite> {
  assertEditableOrder(existing, deps);
  assertActiveOrder(existing);
  const items = existing.items as unknown as OrderItem[];
  const item = findLine(items, input.dto.itemId);
  if (item.status === 'cancelled') {
    throw new BadRequestException('Cannot change a cancelled item');
  }
  const afterPayment = deps.assertCanEditSettledOrder(
    existing,
    input.actor.member,
  );
  const lessApprovedBy = await approveFewer(
    tx,
    { input, existing, item },
    deps,
  );
  await checkMoreStock(input, item, deps);
  const oldQuantity = scaleLine(item, input.dto.quantity);

  const pricing = deps.repriceFrom(
    existing.pricing as unknown as OrderPricing,
    liveLines(items),
  );
  const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];
  auditTrail.push(
    quantityTrailEntry(input, { oldQuantity, afterPayment, lessApprovedBy }),
  );
  return deps.withStock(
    tx,
    await deps.writeRepricedOrder(tx, existing, input.actor.userId, {
      items,
      pricing,
      auditTrail,
    }),
    stockScopeOf(input.actor, existing),
  );
}

export async function updateItemQuantity(
  input: ItemQuantityInput,
  deps: OrderItemsDeps,
) {
  const { businessId } = input.actor;
  const result = await deps.withLockedOrder(
    businessId,
    input.orderId,
    (tx, existing) => quantityTx(tx, input, existing, deps),
  );
  return repricedAnswer(deps, businessId, 'Item quantity updated', result);
}
