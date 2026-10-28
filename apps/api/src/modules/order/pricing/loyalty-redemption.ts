// CH-9: OrderService.setLoyaltyRedemption as named steps, in the one
// transaction `withLockedOrder` opens and the statement order it always had:
// guards → the old redemption given back → re-price → the new one spent →
// re-price → audit → write; then the socket.
import { UnprocessableEntityException } from '@nestjs/common';
import { roundMoney } from 'src/lib/payments';
import type { OrderAuditEntry, OrderItem, OrderPricing } from '../interfaces';
import type {
  LockedOrder,
  OrderPricingDeps,
  PromotionChange,
  SetLoyaltyRedemptionInput,
  Tx,
} from '../interfaces/order-pricing.interface';
import { assertAppOrderEditable } from '../order-aggregator';
import { assertPromotionsEditable } from './promotion-guards';
import { emitIfChanged } from './promotion-emit';

/** One points change under the order's lock. */
interface PointsStep {
  tx: Tx;
  input: SetLoyaltyRedemptionInput;
  existing: LockedOrder;
  pricing: OrderPricing;
}

function customerRequired(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'LOYALTY_CUSTOMER_REQUIRED',
    message: 'Attach the customer to redeem points.',
  });
}

function assertPointsEditable(
  input: SetLoyaltyRedemptionInput,
  existing: LockedOrder,
  deps: OrderPricingDeps,
): void {
  assertAppOrderEditable(existing);
  deps.assertInvoiceNotIssued(existing);
  assertPromotionsEditable(
    existing,
    input.dto.expectedUpdatedAt,
    'LOYALTY_REDEMPTION_LOCKED',
  );
}

async function releasePrevious(step: PointsStep, deps: OrderPricingDeps) {
  const prev = step.pricing.loyaltyRedemption;
  if (!prev) return;
  const { actor, orderId, dto } = step.input;
  await deps.loyalty.releaseRedemptionTx(step.tx, {
    businessId: actor.businessId,
    orderId,
    redemption: prev,
    reason: dto.points > 0 ? 'redemption changed' : 'redemption removed',
    userId: actor.userId,
  });
}

/** The new points spent (key `redeem:<orderId>[:<n>]`) and priced on. */
async function redeemPoints(
  step: PointsStep,
  next: OrderPricing,
  items: OrderItem[],
  deps: OrderPricingDeps,
): Promise<OrderPricing> {
  const { tx, existing } = step;
  const { actor, orderId, dto } = step.input;
  const businessId = actor.businessId;
  const priorRedeems = await tx.loyaltyTransaction.count({
    where: { businessId, orderId, type: 'redeem' },
  });
  const lr = await deps.loyalty.redeemForOrderTx(tx, {
    businessId,
    orderId,
    orderNumber: existing.orderNumber,
    customerId: existing.customerId,
    points: dto.points,
    discountedSubtotal: roundMoney(next.subtotal - next.discountAmount),
    seq: priorRedeems + 1,
    userId: actor.userId,
  });
  return deps.repriceFrom({ ...next, loyaltyRedemption: lr }, items);
}

function pushPointsTrail(step: PointsStep, next: OrderPricing) {
  const { dto, actor } = step.input;
  const prev = step.pricing.loyaltyRedemption;
  const auditTrail = step.existing.auditTrail as unknown as OrderAuditEntry[];
  auditTrail.push({
    action: dto.points > 0 ? 'order.points_redeemed' : 'order.points_removed',
    performedBy: actor.userId,
    performedAt: new Date().toISOString(),
    details: {
      points: dto.points,
      value: next.loyaltyRedemption?.value ?? 0,
      ...(prev && { previousPoints: prev.points }),
    },
  });
  return auditTrail;
}

async function changePoints(
  step: PointsStep,
  deps: OrderPricingDeps,
): Promise<PromotionChange> {
  const { tx, existing, pricing, input } = step;
  await releasePrevious(step, deps);
  const items = (existing.items as unknown as OrderItem[]).filter(
    (i) => i.status !== 'cancelled',
  );
  let next = deps.repriceFrom(
    { ...pricing, loyaltyRedemption: undefined },
    items,
  );
  if (input.dto.points > 0) next = await redeemPoints(step, next, items, deps);
  const auditTrail = pushPointsTrail(step, next);
  const written = await deps.writeRepricedOrder(
    tx,
    existing,
    input.actor.userId,
    {
      pricing: next,
      auditTrail,
      promotionsSettled: true,
    },
  );
  return { order: written.order, changed: true };
}

async function pointsInTx(
  tx: Tx,
  existing: LockedOrder,
  input: SetLoyaltyRedemptionInput,
  deps: OrderPricingDeps,
): Promise<PromotionChange> {
  assertPointsEditable(input, existing, deps);
  const pricing = existing.pricing as unknown as OrderPricing;
  const points = input.dto.points;
  if ((pricing.loyaltyRedemption?.points ?? 0) === points) {
    return { order: existing, changed: false };
  }
  if (points > 0 && !existing.customerId) throw customerRequired();
  return changePoints({ tx, input, existing, pricing }, deps);
}

/**
 * Set (or remove, `points: 0`) the points paid on an unpaid order
 * (BE-CUS-01/02). Under the order lock: the old redemption is given back
 * and the new one spent in one transaction, the bill is re-priced (points
 * after the coupon/manual discount, before service charge and tax), and
 * the same points again is a no-op.
 */
export async function setLoyaltyRedemption(
  input: SetLoyaltyRedemptionInput,
  deps: OrderPricingDeps,
) {
  const { actor, orderId } = input;
  const result = await deps.withLockedOrder(
    actor.businessId,
    orderId,
    (tx, existing) => pointsInTx(tx, existing, input, deps),
  );
  return emitIfChanged(actor.businessId, result, deps);
}
