// CH-9: OrderService.applyDiscount as named steps, in the one transaction
// `withLockedOrder` opens and the statement order it always had: guards →
// the discount judged (RX-20 line discounts, the STAFF cap; offline: the
// grant's caps) → a manager's approval used once → re-price → discount row
// and audit → write; then the socket.
import { BadRequestException, ConflictException } from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';
import {
  billDiscountForApproval,
  hasLineDiscounts,
  netSubtotal,
  OPEN_ORDER_STATUSES,
  type OrderStatus,
} from '@ocopus/domain';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import {
  consumeManagerApproval,
  discountAmountOn,
} from 'src/modules/manager-approval';
import type {
  OrderAuditEntry,
  OrderDiscount,
  OrderItem,
  OrderPricing,
} from '../interfaces';
import type {
  ApplyDiscountInput,
  DiscountApprovals,
  JudgedDiscount,
  LockedOrder,
  OrderPricingDeps,
  RepricedWriteResult,
  Tx,
} from '../interfaces/order-pricing.interface';
import { assertAppOrderEditable } from '../order-aggregator';
import { assertDiscountAllowed } from './discount-rules';
import { hasCouponLine } from './promotion-guards';

/** One discount under the order's lock. */
interface DiscountStep {
  tx: Tx;
  input: ApplyDiscountInput;
  existing: LockedOrder;
  /** The order was settled: a manager edits it after payment. */
  afterPayment: boolean;
}

function capturedOffline(offline: OfflineContext | undefined): boolean {
  return Boolean(offline) && !offline.online;
}

function assertOpen(existing: LockedOrder): void {
  // Any open bill takes a discount, as a coupon or points do (the bill is
  // often discounted at the end, once the food is out): not only an
  // `active` one. A ready-to-serve order starts `ready`.
  if (!OPEN_ORDER_STATUSES.includes(existing.status as OrderStatus)) {
    throw new BadRequestException('Cannot modify a closed order');
  }
}

/**
 * No stacking with a coupon (BE-CUS-22): remove the coupon first. Checked
 * before the manager cap, so the cashier hears the real reason.
 */
function assertNoCoupon(existing: LockedOrder): void {
  const coupon = (existing.pricing as unknown as OrderPricing | null)?.coupon;
  if (!coupon && !hasCouponLine(existing)) return;
  throw new ConflictException({
    code: 'COUPON_DISCOUNT_LOCKED',
    message: 'A coupon is applied. Remove the coupon first.',
  });
}

function assertDiscountable(
  input: ApplyDiscountInput,
  existing: LockedOrder,
  deps: OrderPricingDeps,
): boolean {
  assertAppOrderEditable(existing);
  deps.assertInvoiceNotIssued(existing);
  assertOpen(existing);
  const afterPayment = deps.assertCanEditSettledOrder(existing, input.caller);
  assertNoCoupon(existing);
  return afterPayment;
}

/**
 * RX-20: with line discounts on the bill, the cap and the approval judge
 * them together with this discount (one fixed figure on the gross lines,
 * `billDiscountForApproval`), the order discount's own range on the net
 * subtotal; without them, exactly as before.
 */
function judgeDiscount(
  input: ApplyDiscountInput,
  activeItems: OrderItem[],
): JudgedDiscount {
  const own = { type: input.dto.type, value: input.dto.value };
  const lined = hasLineDiscounts(activeItems);
  if (lined) {
    assertDiscountAllowed(own, netSubtotal(activeItems), {
      role: USER_ROLES.RESTAURANT_OWNER,
    });
  }
  const bill = billDiscountForApproval(activeItems, own) ?? {
    discount: own,
    subtotal: netSubtotal(activeItems),
  };
  return { discount: bill.discount, subtotal: bill.subtotal, lined };
}

/**
 * Offline, the grant's caps and a manager's device-PIN approval replace the
 * approval token (§9). Online, above the STAFF cap a manager's token is used
 * once, inside this order's transaction (BE-POS-03), against the discount
 * priced on the order's current items (BE-NAT-01 cap).
 */
async function discountApprovals(
  step: DiscountStep,
  judged: JudgedDiscount,
  deps: OrderPricingDeps,
): Promise<DiscountApprovals> {
  const { input } = step;
  const { actor, offline } = input;
  const offlineApprovedBy = capturedOffline(offline)
    ? await deps.applyOfflineDiscountPolicy(
        actor.businessId,
        offline,
        judged.discount,
        judged.subtotal,
      )
    : null;
  const needsApproval = capturedOffline(offline)
    ? false
    : assertDiscountAllowed(
        judged.discount,
        judged.subtotal,
        input.caller,
        !!input.dto.managerApprovalToken,
      );
  const approval = needsApproval ? await consumeApproval(step, judged) : null;
  return { approval, offlineApprovedBy };
}

function consumeApproval(step: DiscountStep, judged: JudgedDiscount) {
  const { input } = step;
  return consumeManagerApproval(step.tx, {
    businessId: input.actor.businessId,
    token: input.dto.managerApprovalToken,
    requestedByUserId: input.caller?.userId ?? null,
    discount: judged.discount,
    discountAmount: judged.lined
      ? judged.discount.value
      : discountAmountOn(judged.discount, judged.subtotal),
    orderId: input.orderId,
  });
}

function approvedByOf(approvals: DiscountApprovals) {
  return {
    ...(approvals.approval && {
      approvedBy: approvals.approval.approverUserId,
    }),
    ...(approvals.offlineApprovedBy && {
      approvedBy: approvals.offlineApprovedBy,
    }),
  };
}

/**
 * CH-FX2: the receipt's discount lines (`discountsApplied`) follow the
 * pricing, which replaces the discount: the manual row (and any earlier
 * offline write-off folded into it) is replaced by one row for the
 * discount now in force, none when it was cleared (a value of 0; a value
 * that takes nothing off an empty bill still gets its row, as the pricing
 * keeps it). Coupon rows stay (a coupon can't be on the bill here,
 * `assertNoCoupon`).
 */
function replaceDiscountRow(
  step: DiscountStep,
  amount: number,
  approvals: DiscountApprovals,
): OrderDiscount[] {
  const { dto } = step.input;
  const previous =
    (step.existing.discountsApplied as unknown as OrderDiscount[] | null) ?? [];
  const kept = previous.filter((d) => Boolean(d.couponId));
  if (!(Number(dto.value) > 0)) return kept;
  return [
    ...kept,
    {
      id: uuidv4(),
      code: dto.code,
      type: dto.type,
      value: dto.value,
      amount,
      reason: dto.reason,
      ...approvedByOf(approvals),
    },
  ];
}

function offlineSource(offline: OfflineContext | undefined) {
  if (!offline) return {};
  return {
    source: offline.online ? 'online' : 'offline',
    capturedAt: offline.capturedAt.toISOString(),
  };
}

function pushDiscountTrail(
  step: DiscountStep,
  amount: number,
  approvals: DiscountApprovals,
): OrderAuditEntry[] {
  const { dto, actor, offline } = step.input;
  const auditTrail = step.existing.auditTrail as unknown as OrderAuditEntry[];
  auditTrail.push({
    action: 'order.discount_applied',
    performedBy: actor.userId,
    performedAt: new Date().toISOString(),
    details: {
      type: dto.type,
      value: dto.value,
      amount,
      ...approvedByOf(approvals),
      ...(approvals.offlineApprovedBy && { approval: 'offline_device_pin' }),
      ...offlineSource(offline),
      ...(step.afterPayment && { afterPayment: true }),
    },
  });
  return auditTrail;
}

async function discountInTx(
  tx: Tx,
  existing: LockedOrder,
  input: ApplyDiscountInput,
  deps: OrderPricingDeps,
): Promise<RepricedWriteResult> {
  const afterPayment = assertDiscountable(input, existing, deps);
  const step: DiscountStep = { tx, input, existing, afterPayment };
  const items = existing.items as unknown as OrderItem[];
  const activeItems = items.filter((i) => i.status !== 'cancelled');
  const judged = judgeDiscount(input, activeItems);
  const approvals = await discountApprovals(step, judged, deps);
  // The new discount replaces the previous one (it is not stacked).
  const pricing = deps.repriceFrom(
    {
      ...(existing.pricing as unknown as OrderPricing),
      discountType: input.dto.type,
      discountValue: input.dto.value,
    },
    activeItems,
  );
  const discountsApplied = replaceDiscountRow(
    step,
    pricing.discountAmount,
    approvals,
  );
  const auditTrail = pushDiscountTrail(step, pricing.discountAmount, approvals);
  return deps.writeRepricedOrder(tx, existing, input.actor.userId, {
    pricing,
    discountsApplied,
    auditTrail,
  });
}

/**
 * Apply (replace) the order discount on an open bill. OFF-03a: `offline`
 * is a discount replayed from a device; the grant's caps and a manager's
 * device-PIN approval replace the approval token (§9).
 */
export async function applyDiscount(
  input: ApplyDiscountInput,
  deps: OrderPricingDeps,
) {
  const { actor, orderId, offline } = input;
  const result = await deps.withLockedOrder(
    actor.businessId,
    orderId,
    (tx, existing) => discountInTx(tx, existing, input, deps),
    offline,
  );
  deps.gateway.emitOrderUpdated(actor.businessId, result.order);
  return {
    message: 'Discount applied',
    order: result.order,
    ...(result.state.excess > 0 && { refundDue: result.state.excess }),
  };
}
