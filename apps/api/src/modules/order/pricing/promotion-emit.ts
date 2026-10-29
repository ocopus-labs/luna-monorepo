// CH-9: after a coupon or points change commits, the socket (only for a
// real change), as setOrderCoupon and setLoyaltyRedemption always did.
import type { BusinessId } from '@ocopus/domain';
import type {
  OrderPricingDeps,
  PromotionChange,
} from '../interfaces/order-pricing.interface';

export function emitIfChanged(
  businessId: BusinessId,
  result: PromotionChange,
  deps: Pick<OrderPricingDeps, 'gateway'>,
): Pick<PromotionChange, 'order'> {
  if (result.changed && result.order) {
    deps.gateway.emitOrderUpdated(businessId, result.order);
  }
  return { order: result.order };
}
