export { CouponModule } from './coupon.module';
export { CouponService, couponCustomerKey } from './coupon.service';
export {
  releaseCouponsForOrderTx,
  syncCouponRedemptionAmountTx,
} from './coupon-release';
export type { CouponContext, CouponResult } from './coupon.service';
