export { CouponModule } from './coupon.module';
export {
  CouponService,
  releaseCouponsForOrderTx,
  syncCouponRedemptionAmountTx,
  couponCustomerKey,
} from './coupon.service';
export type { CouponContext, CouponResult } from './coupon.service';
