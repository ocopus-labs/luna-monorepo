// CH-6: the checks before pricing (instant sale, app order shape, offline
// ids) and the outlet row, read once for the whole create (perf PR 2).
import { BadRequestException } from '@nestjs/common';
import { counterSaleRule, tillTrackingToken } from '@ocopus/domain';
import { inventoryFlagsOf } from 'src/modules/inventory';
import { validateAggregatorRequest } from '../order-aggregator';
import { ORDER_OUTLET_SELECT } from '../config/order.config';
import type {
  CreateContext,
  CreateOrderDeps,
  CreateOutlet,
  CreateRequest,
} from '../interfaces/order-create.interface';

/**
 * OFF-03a: a client-minted order id (UUIDv7) is used as the primary key on
 * the sync path only. Taken already, here or by another business: one
 * generic answer, no hint whose (offline-write-brief §3.4).
 */
async function assertOfflineIdFree(
  req: CreateRequest,
  deps: CreateOrderDeps,
): Promise<void> {
  const id = req.offline?.fields.orderId;
  if (!id) return;
  const taken = await deps.prisma.order.findUnique({
    where: { id },
    select: { id: true },
  });
  if (taken) throw deps.offlineIdConflict();
}

/**
 * OFF-05a: the guest tracking token printed on the provisional bill, bound
 * to this business (`tillTrackingToken`): another business's device copying
 * a printed token derives a different value, so it can neither take nor
 * block this one. Taken already = a replay or a real collision.
 */
async function claimTrackingToken(
  req: CreateRequest,
  deps: CreateOrderDeps,
): Promise<string | undefined> {
  const printed = req.offline?.fields.trackingToken;
  const trackingToken = printed
    ? await tillTrackingToken(req.businessId, printed)
    : undefined;
  if (!trackingToken) return trackingToken;
  const taken = await deps.prisma.order.findUnique({
    where: { trackingToken },
    select: { id: true },
  });
  if (taken) throw deps.offlineIdConflict();
  return trackingToken;
}

/**
 * ORD-3 gating: in a food business a counter sale skips the kitchen, so it
 * is only ever an instant sale (paid as it is rung up), never an open order
 * that could sit outside the KOT and its void approvals.
 */
const counterSaleNeedsPayment = (
  req: CreateRequest,
  outlet: CreateOutlet,
): boolean =>
  req.dto.orderType === 'counter' &&
  !req.settle &&
  counterSaleRule(outlet?.type) === 'instant';

export async function resolveCreateContext(
  req: CreateRequest,
  deps: CreateOrderDeps,
): Promise<CreateContext> {
  // ORD-3: an instant sale is a `direct`-flow till order only.
  if (req.settle) deps.assertInstantSaleAllowed(req.dto, req.options);
  // AG-02: an app order's own rules first (no table, customer, coupon or
  // points; a channel and app id), before any id in the body is read.
  validateAggregatorRequest(req.dto);
  await assertOfflineIdFree(req, deps);
  const trackingToken = await claimTrackingToken(req, deps);
  // The outlet: its currency, stamped onto the order, and its pricing
  // settings (tax rate and service charge come from the business, never
  // from the request body, ORD-07), the inventory switches, the tax
  // registration and type, and the timezone for the call number and the
  // plan month.
  const outlet = await deps.prisma.business.findUnique({
    where: { id: req.businessId },
    select: ORDER_OUTLET_SELECT,
  });
  const inventory = inventoryFlagsOf(outlet);
  if (counterSaleNeedsPayment(req, outlet)) {
    throw new BadRequestException({
      code: 'COUNTER_SALE_NEEDS_PAYMENT',
      message:
        'Counter sales are paid as they are rung up here. Add the payment, or choose takeaway.',
    });
  }
  return { trackingToken, outlet, inventory };
}
