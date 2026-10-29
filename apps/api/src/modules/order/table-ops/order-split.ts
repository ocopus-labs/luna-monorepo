// CH-7: OrderService.splitOrder as named steps. CH-FX2: everything runs
// under the source's lock, in its transaction: the "every line moves"
// check (then it is a transfer, under the same lock) → validate → the
// table pack's target check → re-price both halves (the paid amount still
// covered) → write the source → create the new order, move its stock rows
// → audit; then its table session and the sockets.
import { AfterCommitEffects } from 'src/lib/orders/order-lifecycle';
import type { OrderSplitContext } from 'src/lib/orders/order-lifecycle';
import type { OrderAuditEntry, OrderItem, OrderPricing } from '../interfaces';
import type {
  CheckedSplit,
  LockedOrder,
  OrderTableOpsDeps,
  SplitOrderInput,
  SplitOrderResult,
  SplitStep,
  SplitTxResult,
  TransferOrderInput,
  TransferTxResult,
  Tx,
} from '../interfaces/order-table-ops.interface';
import { finishTransfer, transferInTx } from './order-transfer';
import { createSplitOrder } from './split-new-order';
import {
  assertSplittable,
  partitionSplitLines,
  requireSplitTarget,
} from './split-guards';
import {
  assertPaidStillCovered,
  liveLines,
  splitOffPricing,
} from './split-pricing';

/** A split that moved every line: the transfer it became. */
interface TransferOutcome {
  kind: 'transfer';
  input: TransferOrderInput;
  moved: TransferTxResult | null;
  effects: AfterCommitEffects;
}

/** A split: the target the table pack accepted and what was written. */
interface SplitOffOutcome {
  kind: 'split';
  checked: CheckedSplit;
  result: SplitTxResult;
}

type SplitOutcome = TransferOutcome | SplitOffOutcome;

/** Every line of the locked order would move: that's a transfer. */
function movesEverything(source: LockedOrder, itemIds: string[]): boolean {
  const items = source.items as unknown as OrderItem[];
  return !items.some((i) => !itemIds.includes(i.id));
}

/** The split's whole move, as a transfer of the order. */
function transferInputOf(input: SplitOrderInput): TransferOrderInput {
  const { actor, orderId, dto } = input;
  return {
    actor: { businessId: actor.businessId, userId: actor.userId },
    orderId,
    dto: { targetTableId: dto.targetTableId },
  };
}

/**
 * ORD-2: the table pack's `beforeSplit` checks the target (available or
 * reserved) in this transaction and starts its session for the new order
 * after commit.
 */
async function checkSplitTarget(
  tx: Tx,
  input: SplitOrderInput,
  effects: AfterCommitEffects,
  deps: OrderTableOpsDeps,
): Promise<CheckedSplit> {
  const split: OrderSplitContext = {
    businessId: input.actor.businessId,
    targetTableId: input.dto.targetTableId,
    staffId: input.actor.userId,
    staffName: input.actor.name,
    afterCommit: effects.add,
  };
  await deps.lifecycle.beforeSplit(tx, split);
  return { split, target: requireSplitTarget(split), effects };
}

/** The source keeps the other lines, its trail notes what left. */
async function writeSplitSource(
  tx: Tx,
  step: SplitStep,
  priced: { pricing: OrderPricing; paidOnSource: number },
  deps: OrderTableOpsDeps,
) {
  const { input, source } = step;
  const sourceAudit = source.auditTrail as unknown as OrderAuditEntry[];
  sourceAudit.push({
    action: 'order.split_out',
    performedBy: input.actor.userId,
    performedAt: step.now,
    details: {
      itemIds: input.dto.itemIds,
      targetTableId: input.dto.targetTableId,
      targetTableNumber: step.target.tableNumber,
      paidOnSource: priced.paidOnSource,
    },
  });
  return deps.writeRepricedOrder(tx, source, input.actor.userId, {
    items: step.lines.itemsToKeep,
    pricing: priced.pricing,
    auditTrail: sourceAudit,
  });
}

async function splitInTx(
  tx: Tx,
  base: Omit<SplitStep, 'lines' | 'now'>,
  deps: OrderTableOpsDeps,
): Promise<SplitTxResult> {
  const { input, source } = base;
  const lines = partitionSplitLines(source, input.dto.itemIds);
  const step: SplitStep = { ...base, lines, now: new Date().toISOString() };
  const existing = source.pricing as unknown as OrderPricing;
  const pricing = deps.repriceFrom(existing, liveLines(lines.itemsToKeep));
  const paidOnSource = await assertPaidStillCovered(tx, source, pricing);
  const newPricing = splitOffPricing(existing, lines.itemsToMove, deps);
  const written = await writeSplitSource(
    tx,
    step,
    { pricing, paidOnSource },
    deps,
  );
  const newOrder = await createSplitOrder(tx, step, newPricing);
  return { updatedSource: written.order, newOrder };
}

/** Under the source's lock: a transfer of every line, or the split. */
async function splitOrTransferInTx(
  tx: Tx,
  input: SplitOrderInput,
  source: LockedOrder,
  deps: OrderTableOpsDeps,
): Promise<SplitOutcome> {
  const effects = new AfterCommitEffects();
  if (movesEverything(source, input.dto.itemIds)) {
    const transfer = transferInputOf(input);
    const step = { input: transfer, order: source, effects };
    const moved = await transferInTx(tx, step, deps);
    return { kind: 'transfer', input: transfer, moved, effects };
  }
  assertSplittable(source, deps);
  const checked = await checkSplitTarget(tx, input, effects, deps);
  const target = checked.target;
  const result = await splitInTx(tx, { input, source, target }, deps);
  return { kind: 'split', checked, result };
}

async function finishSplit(
  input: SplitOrderInput,
  outcome: SplitOffOutcome,
  deps: OrderTableOpsDeps,
): Promise<SplitOrderResult> {
  const businessId = input.actor.businessId;
  const { checked, result } = outcome;
  // Start session on target table (ORD-2: queued by the table pack).
  checked.split.newOrder = {
    id: result.newOrder.id,
    orderNumber: result.newOrder.orderNumber,
  };
  await checked.effects.run();
  deps.gateway.emitOrderUpdated(businessId, result.updatedSource);
  deps.gateway.emitOrderCreated(businessId, result.newOrder);
  return {
    message: 'Order split',
    sourceOrder: result.updatedSource,
    newOrder: result.newOrder,
  };
}

/** Move some lines of an open order onto a new order at another table. */
export async function splitOrder(
  input: SplitOrderInput,
  deps: OrderTableOpsDeps,
): Promise<SplitOrderResult> {
  const outcome = await deps.withLockedOrder(
    input.actor.businessId,
    input.orderId,
    (tx: Tx, source: LockedOrder) =>
      splitOrTransferInTx(tx, input, source, deps),
  );
  if (outcome.kind === 'split') return finishSplit(input, outcome, deps);
  return finishTransfer(outcome.input, outcome.moved, outcome.effects, deps);
}
