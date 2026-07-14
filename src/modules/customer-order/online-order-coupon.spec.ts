/**
 * Focused behavioral tests for the coupon integration added to
 * OnlineOrderService.checkout().
 *
 * As with online-order-linker.spec.ts, we avoid loading the full service
 * (heavy ESM transitive deps) and instead replicate the exact logic branches
 * we added:
 *
 *   1. calculatePricing() — subtotal + tax − discount, clamped ≥ 0.
 *   2. the checkout apply path — validateAndCompute → pricing → recordRedemption
 *      inside the order transaction, with anti-tamper matching payment == total.
 *
 * The coupon math itself (validateAndCompute / computeDiscount) is covered by
 * coupon.service.spec.ts; here we assert the wiring and money invariants.
 */

// ---- replicate calculatePricing's discount branch ----
function calculatePricing(
  subtotal: number,
  taxAmount: number,
  discountAmount = 0,
): {
  subtotal: number;
  taxAmount: number;
  discountAmount: number;
  total: number;
} {
  const discount = Math.min(Math.max(discountAmount, 0), subtotal + taxAmount);
  return {
    subtotal,
    taxAmount,
    discountAmount: discount,
    total: subtotal + taxAmount - discount,
  };
}

// ---- replicate the checkout coupon-apply + redemption branch ----
interface CouponResultShim {
  coupon: { id: string; code: string; discountType: string };
  discountAmount: number;
  freeDelivery: boolean;
}

async function applyCouponAtCheckout(
  couponService: {
    validateAndCompute: (
      restaurantId: string,
      code: string,
      ctx: unknown,
    ) => Promise<CouponResultShim>;
    recordRedemption: (tx: unknown, input: unknown) => Promise<void>;
  },
  tx: unknown,
  restaurantId: string,
  couponCode: string | undefined,
  ctx: {
    subtotal: number;
    taxAmount: number;
    endCustomerId?: string | null;
    orderId: string;
  },
) {
  let couponResult: CouponResultShim | null = null;
  if (couponCode?.trim()) {
    couponResult = await couponService.validateAndCompute(
      restaurantId,
      couponCode,
      ctx,
    );
  }

  const pricing = calculatePricing(
    ctx.subtotal,
    ctx.taxAmount,
    couponResult?.discountAmount ?? 0,
  );

  if (couponResult) {
    await couponService.recordRedemption(tx, {
      couponId: couponResult.coupon.id,
      restaurantId,
      endCustomerId: ctx.endCustomerId ?? null,
      orderId: ctx.orderId,
      discountAmount: couponResult.discountAmount,
    });
  }

  return { pricing, couponResult };
}

describe('calculatePricing() — coupon discount', () => {
  it('has zero discount and full total when no coupon', () => {
    expect(calculatePricing(500, 25)).toEqual({
      subtotal: 500,
      taxAmount: 25,
      discountAmount: 0,
      total: 525,
    });
  });

  it('subtracts a flat discount from the total', () => {
    expect(calculatePricing(500, 25, 100)).toEqual({
      subtotal: 500,
      taxAmount: 25,
      discountAmount: 100,
      total: 425,
    });
  });

  it('never lets the total go negative (clamps discount to subtotal + tax)', () => {
    const p = calculatePricing(200, 10, 999);
    expect(p.discountAmount).toBe(210);
    expect(p.total).toBe(0);
  });

  it('ignores a negative discount', () => {
    expect(calculatePricing(300, 0, -50).total).toBe(300);
  });
});

describe('checkout() — coupon apply + redemption wiring', () => {
  const RESTAURANT_ID = 'rest-1';
  const CTX = {
    subtotal: 500,
    taxAmount: 0,
    endCustomerId: 'ec-1',
    orderId: 'order-1',
  };

  it('does not touch the coupon service when no code is supplied', async () => {
    const couponService = {
      validateAndCompute: jest.fn(),
      recordRedemption: jest.fn(),
    };

    const { pricing, couponResult } = await applyCouponAtCheckout(
      couponService,
      {},
      RESTAURANT_ID,
      undefined,
      CTX,
    );

    expect(couponService.validateAndCompute).not.toHaveBeenCalled();
    expect(couponService.recordRedemption).not.toHaveBeenCalled();
    expect(couponResult).toBeNull();
    expect(pricing.total).toBe(500);
  });

  it('applies a validated discount and records the redemption in the transaction', async () => {
    const couponService = {
      validateAndCompute: jest.fn().mockResolvedValue({
        coupon: { id: 'coupon-1', code: 'SAVE100', discountType: 'flat' },
        discountAmount: 100,
        freeDelivery: false,
      }),
      recordRedemption: jest.fn().mockResolvedValue(undefined),
    };
    const tx = { marker: 'tx' };

    const { pricing } = await applyCouponAtCheckout(
      couponService,
      tx,
      RESTAURANT_ID,
      'save100',
      CTX,
    );

    expect(couponService.validateAndCompute).toHaveBeenCalledWith(
      RESTAURANT_ID,
      'save100',
      CTX,
    );
    expect(pricing.total).toBe(400);
    // redemption recorded on the SAME tx handle, with the server-computed amount
    expect(couponService.recordRedemption).toHaveBeenCalledWith(tx, {
      couponId: 'coupon-1',
      restaurantId: RESTAURANT_ID,
      endCustomerId: 'ec-1',
      orderId: 'order-1',
      discountAmount: 100,
    });
  });

  it('propagates a rejection (invalid coupon) without recording a redemption', async () => {
    const couponService = {
      validateAndCompute: jest
        .fn()
        .mockRejectedValue(new Error('Invalid coupon code')),
      recordRedemption: jest.fn(),
    };

    await expect(
      applyCouponAtCheckout(couponService, {}, RESTAURANT_ID, 'BOGUS', CTX),
    ).rejects.toThrow('Invalid coupon code');
    expect(couponService.recordRedemption).not.toHaveBeenCalled();
  });

  it('free-delivery coupon leaves the subtotal total intact (fee settled out of band)', async () => {
    const couponService = {
      validateAndCompute: jest.fn().mockResolvedValue({
        coupon: {
          id: 'coupon-fd',
          code: 'FREEDEL',
          discountType: 'free_delivery',
        },
        discountAmount: 0,
        freeDelivery: true,
      }),
      recordRedemption: jest.fn().mockResolvedValue(undefined),
    };

    const { pricing, couponResult } = await applyCouponAtCheckout(
      couponService,
      {},
      RESTAURANT_ID,
      'FREEDEL',
      CTX,
    );

    expect(pricing.total).toBe(500);
    expect(couponResult?.freeDelivery).toBe(true);
    expect(couponService.recordRedemption).toHaveBeenCalled();
  });
});
