// CH-8: a round written inside the order's transaction: the order still
// takes items → the new lines (ids, tax, MRP) → the re-priced bill → the
// trail → the order's status after the new lines → the round's idempotency
// key → re-priced write + stock.
import { BadRequestException } from '@nestjs/common';
import { canAddItems } from '@ocopus/domain';
import type { OrderAuditEntry, OrderItem, OrderPricing } from '../interfaces';
import type {
  DerivedOrderStatus,
  LockedOrder,
  OrderItemsDeps,
  PricedRound,
  RoundStep,
  RoundTxResult,
  Tx,
} from '../interfaces/order-items.interface';
import { assertEditableOrder, liveLines, stockScopeOf } from './item-common';
import { assertNewLineIds, buildRoundLines, rateRoundLines } from './add-lines';

/**
 * Open while `active`, and on an order the kitchen has nothing on (only
 * ready-to-serve lines: the water went first, food follows).
 */
function assertTakesItems(existing: LockedOrder): void {
  const open = canAddItems({
    status: existing.status,
    items: existing.items as unknown as OrderItem[],
  });
  if (!open) throw new BadRequestException('Cannot modify a non-active order');
}

function roundTrailEntry(step: RoundStep): OrderAuditEntry {
  const { round, newItems } = step;
  return {
    action: 'order.items_added',
    performedBy: round.input.actor.userId,
    performedAt: step.now,
    details: {
      itemsAdded: newItems.length,
      newItemNames: newItems.map((i) => i.name),
      ...(step.afterPayment && { afterPayment: true }),
      ...(round.overridden.size > 0 && {
        soldOverStock: newItems
          .filter((i) => i.stockOverride)
          .map((i) => i.name),
      }),
    },
  };
}

/**
 * A kitchen line on an order that was `ready`/`serving` (only ready-to-serve
 * lines so far) sends it back to the kitchen; ready-to-serve lines alone
 * re-derive (served water + a new cola → `ready`).
 */
function moveAfterRound(
  step: RoundStep,
  deps: Pick<OrderItemsDeps, 'statusAfterAddingItems' | 'deriveOrderStatus'>,
): DerivedOrderStatus | null {
  const { existing } = step;
  const moved = deps.statusAfterAddingItems(
    existing,
    step.newItems,
    step.allItems,
    (items, current) =>
      deps.deriveOrderStatus(items, current, existing.orderType),
  );
  if (moved) {
    step.auditTrail.push({
      action: `order.auto_status_${moved.status}`,
      performedBy: 'system',
      performedAt: step.now,
      details: {
        trigger: 'items_added',
        previousStatus: existing.status,
      },
    });
  }
  return moved;
}

/**
 * The key, in the order's own transaction: a concurrent copy of this round
 * waited on the order lock and fails here on the unique key (P2002), so the
 * round is added once.
 */
async function recordRoundKey(tx: Tx, step: RoundStep): Promise<void> {
  const { round, existing } = step;
  if (!round.idempotencyKey) return;
  await tx.orderRound.create({
    data: {
      businessId: round.input.actor.businessId,
      orderId: existing.id,
      idempotencyKey: round.idempotencyKey,
      idempotencyHash: round.fingerprint,
      itemIds: step.newItems.map((i) => i.id),
      createdBy: round.input.actor.userId,
    },
  });
}

/** The order taking the round: its checks, then the round's new lines. */
async function startRound(
  tx: Tx,
  round: PricedRound,
  existing: LockedOrder,
  deps: OrderItemsDeps,
): Promise<RoundStep> {
  assertEditableOrder(existing, deps);
  assertTakesItems(existing);
  const afterPayment = deps.assertCanEditSettledOrder(
    existing,
    round.input.actor.member,
  );
  const now = new Date().toISOString();
  const existingItems = existing.items as unknown as OrderItem[];
  const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];
  const onOrder = { round, existing };
  assertNewLineIds(onOrder, deps);
  const newItems = buildRoundLines(onOrder, deps);
  await rateRoundLines(tx, onOrder, newItems, deps);
  const allItems = [...existingItems, ...newItems];
  return { round, existing, afterPayment, newItems, allItems, auditTrail, now };
}

export async function roundTx(
  tx: Tx,
  round: PricedRound,
  existing: LockedOrder,
  deps: OrderItemsDeps,
): Promise<RoundTxResult> {
  const step = await startRound(tx, round, existing, deps);
  const pricing = deps.repriceFrom(
    existing.pricing as unknown as OrderPricing,
    liveLines(step.allItems),
  );
  step.auditTrail.push(roundTrailEntry(step));
  const moved = moveAfterRound(step, deps);
  await recordRoundKey(tx, step);
  const written = await deps.withStock(
    tx,
    await deps.writeRepricedOrder(tx, existing, round.input.actor.userId, {
      items: step.allItems,
      pricing,
      auditTrail: step.auditTrail,
      ...(moved && {
        status: moved.status,
        timestamps: moved.timestamps,
      }),
    }),
    stockScopeOf(round.input.actor, existing),
  );
  return { ...written, moved, previousStatus: existing.status };
}
