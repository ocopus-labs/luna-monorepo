// CH-8: OrderService.addItemsToOrder (a round) as named steps: an idempotent
// retry is answered before anything else (menu prices, stock, whether the
// order still takes items), so a round that already went in is replayed even
// if the order moved on since → the round priced → one transaction under the
// order's lock (`add-write.ts`); a lost race to a concurrent copy replays the
// winner → the stock state, the status event and the socket event.
import { isUniqueViolation } from 'src/lib/common';
import { OrderStatusChangedEvent } from 'src/lib/events';
import { emitCatalogStockState } from 'src/lib/events/inventory.events';
import type {
  AddItemsInput,
  OrderItemsDeps,
  PricedRound,
  RoundTxResult,
} from '../interfaces/order-items.interface';
import {
  priceRound,
  replayRound,
  roundKeyOf,
  type RoundKey,
} from './add-round';
import { roundTx } from './add-write';
import { withRefundDue } from './item-common';

/** Lost the race to a concurrent copy of this round: replay the winner. */
async function replayLostRace(
  error: unknown,
  input: AddItemsInput,
  key: RoundKey,
  deps: OrderItemsDeps,
) {
  const raced = !!key.idempotencyKey && isUniqueViolation(error);
  const replay = raced ? await replayRound(input, key, deps) : null;
  if (replay) return replay;
  throw error;
}

function writeRound(round: PricedRound, deps: OrderItemsDeps) {
  const { input } = round;
  return deps
    .withLockedOrder(
      input.actor.businessId,
      input.orderId,
      (tx, existing) => roundTx(tx, round, existing, deps),
      input.offline,
    )
    .catch((error: unknown) => replayLostRace(error, input, round, deps));
}

function finishRound(
  input: AddItemsInput,
  result: RoundTxResult,
  deps: OrderItemsDeps,
) {
  const { businessId } = input.actor;
  emitCatalogStockState(deps.events, businessId, result.stockStates);
  if (result.moved) {
    deps.events.emit(
      'order.status_changed',
      new OrderStatusChangedEvent(
        businessId,
        input.orderId,
        result.previousStatus,
        result.moved.status,
        result.order,
      ),
    );
  }
  deps.gateway.emitOrderUpdated(businessId, result.order);
  return withRefundDue('Items added to order', result);
}

export async function addItemsToOrder(
  input: AddItemsInput,
  deps: OrderItemsDeps,
) {
  const key = roundKeyOf(input);
  if (key.idempotencyKey) {
    const replay = await replayRound(input, key, deps);
    if (replay) return replay;
  }
  const round = await priceRound(input, key, deps);
  const result = await writeRound(round, deps);
  if ('idempotentReplay' in result) return result;
  return finishRound(input, result, deps);
}
