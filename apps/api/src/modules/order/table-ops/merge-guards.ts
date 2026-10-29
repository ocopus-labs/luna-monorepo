// CH-7: what must hold before two orders merge (CH-FX2: one currency).
import type { BusinessId, OrderId } from '@ocopus/domain';
import { BadRequestException } from '@nestjs/common';
import { orderFlowOf } from '@ocopus/domain';
import {
  MONEY_EPSILON,
  assertNoArmedGatewayAttempt,
  clearGatewayAttempts,
  deriveOrderPaymentState,
  loadOrderPayments,
} from 'src/lib/payments';
import { assertAppOrderEditable } from '../order-aggregator';
import type {
  LockedOrder,
  MergePair,
  OrderTableOpsDeps,
  Tx,
} from '../interfaces/order-table-ops.interface';

/** Statuses an order can't be merged in (either side). */
const UNMERGEABLE_STATUSES = ['completed', 'cancelled', 'pending_approval'];

export function assertNotSelfMerge(
  targetOrderId: OrderId,
  sourceOrderId: OrderId,
): void {
  if (targetOrderId === sourceOrderId) {
    throw new BadRequestException('Cannot merge an order with itself');
  }
}

function assertMergeableOrder(
  o: LockedOrder,
  deps: Pick<OrderTableOpsDeps, 'assertInvoiceNotIssued'>,
): void {
  assertAppOrderEditable(o);
  deps.assertInvoiceNotIssued(o);
  if (UNMERGEABLE_STATUSES.includes(o.status)) {
    throw new BadRequestException(
      `Order ${o.orderNumber} is ${o.status} and cannot be merged`,
    );
  }
}

/**
 * CH-FX2: money in two currencies can't share one bill: the source's lines
 * are priced in its currency, the target is charged in its own.
 */
function assertSameCurrency(pair: MergePair): void {
  const { target, source } = pair;
  if (target.currency === source.currency) return;
  throw new BadRequestException({
    code: 'ORDER_MERGE_CURRENCY_MISMATCH',
    message: `Order ${source.orderNumber} is in ${source.currency} and order ${target.orderNumber} in ${target.currency}, so they can't be merged.`,
    details: {
      sourceCurrency: source.currency,
      targetCurrency: target.currency,
    },
  });
}

/**
 * ORD-1: a kitchen order's lines can't join a `direct` one (counter,
 * service) or the other way round: the flows have different states. Then
 * both orders must be open, editable and not invoiced, in one currency.
 */
export function assertMergeable(
  pair: MergePair,
  deps: Pick<OrderTableOpsDeps, 'assertInvoiceNotIssued'>,
): void {
  const { target, source } = pair;
  if (orderFlowOf(target.orderType) !== orderFlowOf(source.orderType)) {
    throw new BadRequestException(
      `Order ${source.orderNumber} and order ${target.orderNumber} can't be merged: one goes through the kitchen and the other doesn't.`,
    );
  }
  for (const o of [target, source]) assertMergeableOrder(o, deps);
  assertSameCurrency(pair);
}

/**
 * Payments can't move between orders; merging a paid source would leave
 * its money on a cancelled order (ORD-10). Nor a card/online charge that
 * may have taken money (BE-POS-06); an unarmed one goes with the cancelled
 * source.
 */
export async function assertSourceUnpaid(
  tx: Tx,
  businessId: BusinessId,
  source: LockedOrder,
): Promise<void> {
  const sourceState = deriveOrderPaymentState(
    Number((source.pricing as { total?: unknown })?.total ?? 0),
    await loadOrderPayments(tx, source),
  );
  if (sourceState.grossPaid > MONEY_EPSILON) {
    throw new BadRequestException(
      `Order ${source.orderNumber} already has payments. Merge the other way round, or refund it first.`,
    );
  }
  await assertNoArmedGatewayAttempt(tx, businessId, source.id);
  await clearGatewayAttempts(tx, businessId, source.id);
}
