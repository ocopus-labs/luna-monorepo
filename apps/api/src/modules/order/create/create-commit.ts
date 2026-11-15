// CH-6: the transaction's inputs from the draft, the transaction, and the
// lost-race answers.
import { hasLineDiscounts } from '@ocopus/domain';
import { generateOrderNumber, isUniqueViolation } from 'src/lib/common';
import { AfterCommitEffects } from 'src/lib/orders/order-lifecycle';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type {
  CommittedOrder,
  CreateDraft,
  CreateOrderDeps,
  CreateOrderResult,
  CreateOrderTxParams,
  CreateSaleOutcome,
} from '../interfaces/order-create.interface';
import {
  createClashOf,
  MINTED_NUMBER_ATTEMPTS,
  orderNumberUnavailable,
} from './create-clash';
import { recoverCreateRace } from './create-replay';
import { createOrderTx } from './create-tx';

/**
 * RX-20: the discount the approval was checked for (the bill's, with line
 * discounts) and, then, the amount it takes off.
 */
function approvalParams(d: CreateDraft) {
  const { approval, bill } = d.priced.approval;
  if (!approval) return {};
  return {
    managerApprovalToken: d.place.dto.managerApprovalToken,
    approvalDiscount: bill.discount,
    ...(hasLineDiscounts(d.start.items) && {
      approvalAmount: bill.discount.value,
    }),
  };
}

function deliveryParams(d: CreateDraft) {
  const delivery = d.priced.delivery;
  if (!delivery) return {};
  return {
    deliveryZone: {
      zoneId: delivery.zoneId,
      bandId: delivery.bandId,
      estimatedMinutes: delivery.estimatedMinutes,
      ...(delivery.override && { override: delivery.override }),
    },
  };
}

/** The promotions spent in the transaction: a coupon, points. */
function promotionParams(d: CreateDraft) {
  const { promos, redemption, discountedSubtotal } = d.priced;
  return {
    ...(promos.coupon && { coupon: promos.coupon }),
    ...(redemption && {
      redemption: { points: redemption.points, discountedSubtotal },
    }),
  };
}

/**
 * The pricing menu handed to stock consumption as already read, or none.
 * ML-5 (review round 3): never for an offline command (captured offline or
 * online): its lines may be priced from an older revision's copy of an item
 * since shared with all locations, and that copy must not count as "known"
 * (consumption reads today's menu and follows the alias to the brand
 * item's stock links). Nor for a lenient create.
 */
export function stockMenuItemsFor<T>(
  req: { lenient: boolean; offline?: unknown },
  items: T,
): { stockMenuItems?: T } {
  return req.lenient || req.offline ? {} : { stockMenuItems: items };
}

/** OFF-03a / OFF-05a / ORD-3: the offline command and the instant sale. */
function captureParams(d: CreateDraft, sale: CreateSaleOutcome) {
  const { req } = d;
  return {
    ...stockMenuItemsFor(req, d.lines.menu.items),
    ...(req.settle && { settle: req.settle, sale }),
    ...(req.offline && { offline: req.offline }),
    ...(d.ctx.trackingToken && { trackingToken: d.ctx.trackingToken }),
  };
}

function orderParams(d: CreateDraft) {
  const { req, records } = d;
  return {
    businessId: req.businessId,
    staffId: req.staffId,
    staffName: req.staffName,
    dto: d.place.dto,
    context: req.context,
    options: req.options,
    orderNumber: d.start.orderNumber,
    now: req.now,
    currency: d.ctx.outlet?.currency ?? 'INR',
    // Read with the outlet, so the call number and the plan month need no
    // extra round-trip inside the transaction.
    timezone: d.ctx.outlet?.timezone ?? null,
    inventory: d.ctx.inventory,
    quotaHint: records.quotaHint,
    table: d.place.table,
    orderItems: d.start.items,
    pricing: d.priced.pricing,
    discountsApplied: records.discountsApplied,
    estimatedCompletionTime: records.estimatedCompletionTime,
    timestamps: records.timestamps,
    auditTrail: records.auditTrail,
    earnings: records.earnings,
    idempotencyKey: req.idempotencyKey ?? null,
    idempotencyHash: req.fingerprint,
  };
}

function txParamsOf(
  d: CreateDraft,
  run: Omit<CommittedOrder, 'order'>,
): CreateOrderTxParams {
  const sales = d.lines.sales;
  return {
    initialStatus: d.records.initialStatus,
    stock: run.stock,
    lifecycle: d.place.lifecycle,
    effects: run.effects,
    ...captureParams(d, run.sale),
    ...orderParams(d),
    ...promotionParams(d),
    ...approvalParams(d),
    ...(sales?.salesStaffId && { salesStaffId: sales.salesStaffId }),
    ...(d.app && { app: d.app }),
    ...deliveryParams(d),
  };
}

type CommitOutcome = CommittedOrder | { replay: CreateOrderResult };

const freshRun = (): Omit<CommittedOrder, 'order'> => ({
  sale: {},
  effects: new AfterCommitEffects(),
  stock: { states: [] },
});

/**
 * What a transaction attempt writes onto the offline command (its flags,
 * notes, cap and takings), put back as it was before a retry, so a
 * rolled-back attempt leaves nothing behind.
 */
function offlineSnapshot(offline: OfflineContext | undefined): () => void {
  if (!offline) return () => undefined;
  const { flags, notes, noop, cap, takings, result } = offline;
  const kept = { flags: new Set(flags), notes: { ...notes } };
  return () => {
    Object.assign(offline, { noop, cap, takings, result });
    offline.flags = new Set(kept.flags);
    offline.notes = { ...kept.notes };
  };
}

/**
 * CH-6b: a random number the server minted (the order's, a payment's) that
 * another row already holds rolls the whole attempt back; it is tried
 * again with a fresh number, a bounded number of times, then a clear 503.
 */
const mintedNumberClash = (error: unknown): boolean =>
  isUniqueViolation(error) && createClashOf(error) === 'minted_number';

/**
 * The transaction, or the answer to a lost race (everything above rolled
 * back). `sale` is what the instant sale recorded; `effects` what the
 * packs' hooks queued (floor and board events, the booking link, ORD-2);
 * `stock` the availability changes (BE-INV-08).
 */
export async function commitOrder(
  d: CreateDraft,
  deps: CreateOrderDeps,
  attempt = 1,
): Promise<CommitOutcome> {
  const run = freshRun();
  const restore = offlineSnapshot(d.req.offline);
  try {
    const order = await createOrderTx(deps, txParamsOf(d, run));
    return { ...run, order };
  } catch (error) {
    if (!mintedNumberClash(error)) {
      return { replay: await recoverCreateRace(error, d.req, d.app, deps) };
    }
    restore();
    if (attempt >= MINTED_NUMBER_ATTEMPTS) throw orderNumberUnavailable();
    d.start.orderNumber = generateOrderNumber();
    return commitOrder(d, deps, attempt + 1);
  }
}
