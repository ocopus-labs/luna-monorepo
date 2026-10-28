// CH-6: the schemes running at the sale (RX-21), the discount approval
// (the STAFF cap, a manager's grant or an offline device PIN) and the
// delivery fee (BE-24).
import {
  billDiscountForApproval,
  hasLineDiscounts,
  itemsWithPromotions,
  lineDiscountAmount,
  linePromotedAmount,
  netSubtotal,
  type PromotionRule,
} from '@ocopus/domain';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import type { ApprovalGrant } from 'src/modules/manager-approval';
import type { OrderDeliveryCharge } from 'src/lib/orders/order-lifecycle';
import type { AggregatorOrder } from '../order-aggregator';
import type { OrderItem } from '../interfaces';
import type {
  CreateApproval,
  CreateBasis,
  CreateOrderDeps,
  CreateRequest,
} from '../interfaces/order-create.interface';
import { saleTimeOf } from './create-request';

/**
 * Never on an app order (the app priced it) or an appointment's checkout
 * (work billed at the booked price).
 */
const schemesSkipped = (req: CreateRequest, app: AggregatorOrder | null) =>
  !!app || req.options?.orderSource === 'appointment';

/** A line's own discount is on what the schemes left of it. */
function rebaseLineDiscount(item: OrderItem): void {
  if (!item.lineDiscount) return;
  item.lineDiscount = {
    ...item.lineDiscount,
    amount: lineDiscountAmount(linePromotedAmount(item), item.lineDiscount),
  };
}

/**
 * RX-21: the schemes running when the sale happened (a trusted offline
 * capture, else now), applied to the lines first: price rules, so the
 * STAFF cap judges discounts on the bill after them.
 */
export async function applyRunningSchemes(
  b: CreateBasis,
  deps: CreateOrderDeps,
): Promise<PromotionRule[]> {
  const schemes = schemesSkipped(b.req, b.app)
    ? []
    : await deps.runningSchemes(
        b.req.businessId,
        b.ctx.outlet,
        saleTimeOf(b.req, deps),
      );
  if (schemes.length === 0) return schemes;
  const items = b.start.items;
  items.splice(0, items.length, ...itemsWithPromotions(items, schemes));
  for (const item of items) rebaseLineDiscount(item);
  return schemes;
}

type BillDiscount = NonNullable<CreateApproval['bill']>;

/**
 * Above the STAFF cap the discount needs a manager's PIN approval; it is
 * checked here and used (single-use) inside the order transaction.
 */
async function checkOnlineApproval(
  b: CreateBasis,
  bill: BillDiscount,
  deps: CreateOrderDeps,
): Promise<ApprovalGrant | null> {
  const { req } = b;
  const { dto } = b.place;
  const items = b.start.items;
  const actor = { role: req.context?.actorRole, userId: req.staffId };
  // The order discount's own range is on the net subtotal.
  if (dto.discount && hasLineDiscounts(items)) {
    deps.assertDiscountAllowed(dto.discount, netSubtotal(items), {
      role: USER_ROLES.RESTAURANT_OWNER,
    });
  }
  const needsApproval = deps.assertDiscountAllowed(
    bill.discount,
    bill.subtotal,
    actor,
    !!dto.managerApprovalToken,
  );
  if (!needsApproval) return null;
  return deps.checkManagerApproval({
    businessId: req.businessId,
    token: dto.managerApprovalToken,
    discount: bill.discount,
    subtotal: bill.subtotal,
    actor,
  });
}

/**
 * RX-20: with line discounts, the cap and the approval judge everything
 * taken off the bill as one fixed discount on the gross subtotal
 * (`billDiscountForApproval`); without them, the order discount alone.
 * Offline, the grant's caps and the manager's device-PIN approval stand in
 * for a server-held approval token (offline-write-brief §9).
 */
export async function checkDiscountApproval(
  b: CreateBasis,
  deps: CreateOrderDeps,
): Promise<CreateApproval> {
  const bill = billDiscountForApproval(b.start.items, b.place.dto.discount);
  const none: CreateApproval = {
    bill,
    approval: null,
    offlineApprovedBy: null,
  };
  if (!bill) return none;
  if (b.req.lenient) {
    const offlineApprovedBy = await deps.applyOfflineDiscountPolicy(
      b.req.businessId,
      b.req.offline,
      bill.discount,
      bill.subtotal,
    );
    return { ...none, offlineApprovedBy };
  }
  return { ...none, approval: await checkOnlineApproval(b, bill, deps) };
}

/** The app delivers its own orders: no zone fee, no dispatch row. */
const takesZoneFee = (b: CreateBasis) =>
  b.place.dto.orderType === 'delivery' && !b.app;

/**
 * Delivery orders: the zone fee for the pin, server-side (BE-24). CH-6b:
 * the zone or band minimum is judged on the items as sold, after their
 * schemes and line discounts and before the bill's discount, coupon and
 * points (`netSubtotal`): the basis online checkout uses (Σ cart lines,
 * before the coupon; an online cart has no line discounts or schemes).
 * It was the gross Σ lines, so a line discount could slip a cart under
 * the minimum unnoticed. The quote prices it the same way.
 */
export async function deliveryChargeOf(
  b: CreateBasis,
  deps: CreateOrderDeps,
): Promise<OrderDeliveryCharge | null> {
  if (!takesZoneFee(b)) return null;
  return deps.deliveryChargeFor(
    b.req.businessId,
    b.place.dto,
    netSubtotal(b.start.items),
    b.ctx.outlet?.address,
    b.req.context?.actorRole,
  );
}
