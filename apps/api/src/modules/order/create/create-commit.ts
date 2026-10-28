// CH-6: the transaction's inputs from the draft, the transaction, and the
// lost-race answers.
import { hasLineDiscounts } from '@ocopus/domain';
import { AfterCommitEffects } from 'src/lib/orders/order-lifecycle';
import type {
  CommittedOrder,
  CreateDraft,
  CreateOrderDeps,
  CreateOrderResult,
  CreateOrderTxParams,
  CreateSaleOutcome,
} from '../interfaces/order-create.interface';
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

/** OFF-03a / OFF-05a / ORD-3: the offline command and the instant sale. */
function captureParams(d: CreateDraft, sale: CreateSaleOutcome) {
  const { req } = d;
  return {
    ...(!req.lenient && { stockMenuItems: d.lines.menu.items }),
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

/**
 * The transaction, or the answer to a lost race (everything above rolled
 * back). `sale` is what the instant sale recorded; `effects` what the
 * packs' hooks queued (floor and board events, the booking link, ORD-2);
 * `stock` the availability changes (BE-INV-08).
 */
export async function commitOrder(
  d: CreateDraft,
  deps: CreateOrderDeps,
): Promise<CommittedOrder | { replay: CreateOrderResult }> {
  const run: Omit<CommittedOrder, 'order'> = {
    sale: {},
    effects: new AfterCommitEffects(),
    stock: { states: [] },
  };
  try {
    const order = await createOrderTx(deps, txParamsOf(d, run));
    return { ...run, order };
  } catch (error) {
    return { replay: await recoverCreateRace(error, d.req, d.app, deps) };
  }
}
