import { expect, test } from '@playwright/test';
import { owner, type Owner } from './catalog-fixtures';
import { addCustomer, mobile } from './customers-fixtures';
import { seedFinanceMenu } from './finance-fixtures';
import { adjustPoints, createCoupon, enableFeature, enableLoyalty, openOrder } from './loyalty-fixtures';
import { proPlan } from './team-fixtures';
import { orderTotal, refund } from './orders-fixtures';
import { grantFeatures } from './support';

/**
 * Customers phase B money path through the real API and database
 * (customers-brief §8, §9, §12.3 POS): points paid on a bill, earn after the
 * discount, pro-rata refund reversal and release, cancel giving everything
 * back, and a coupon refusing a manual discount. (The split fix is a unit
 * spec: order-split.spec.ts.)
 */

const key = () => `e2e-${crypto.randomUUID()}`;
const base = (host: Owner) => `/api/v1/business/${host.business.id}`;

interface Ledger {
  transactions: { type: string; points: number; orderId: string | null }[];
}
interface Summary {
  summary: { balance: number; lifetimePoints: number };
}
interface OrderRow {
  order: {
    id: string;
    status: string;
    pricing: {
      subtotal: number;
      discountAmount: number;
      pointsDiscount?: number;
      total: number;
      loyaltyRedemption?: { points: number; value: number };
      coupon?: { code: string };
    };
    payments?: { id: string }[];
  };
}

async function ledger(host: Owner, customerId: string) {
  const r = await host.call<Ledger>('GET', `${base(host)}/loyalty/customers/${customerId}/transactions?limit=50`);
  return r.transactions;
}
async function balance(host: Owner, customerId: string) {
  const r = await host.call<Summary>('GET', `${base(host)}/loyalty/customers/${customerId}`);
  return r.summary.balance;
}
async function order(host: Owner, id: string) {
  return (await host.call<OrderRow>('GET', `${base(host)}/orders/${id}`)).order;
}
async function payInCash(host: Owner, orderId: string) {
  const total = await orderTotal(host, orderId);
  const r = await host.call<{ payment: { id: string } }>('POST', `${base(host)}/payments`, {
    orderId,
    amount: total,
    method: 'cash',
    cashReceived: total,
    idempotencyKey: key(),
  });
  return { paymentId: r.payment.id, total };
}

let host: Owner;
let menu: Awaited<ReturnType<typeof seedFinanceMenu>>;

test.beforeAll(async () => {
  host = await owner(`loy-money-${Date.now()}`, 'QA Points Till');
  await grantFeatures(host.business.id, ['menu', 'pos', 'orders']);
  await proPlan(host);
  await enableFeature(host, 'coupons');
  await enableLoyalty(host);
  menu = await seedFinanceMenu(host);
});

test('redeem 500 pts on a bill, complete, refund half: redeem, earn, partial reverse and release (§8)', async () => {
  const c = await addCustomer(host, { name: 'Asha Rao', phone: mobile('3210') });
  await adjustPoints(host, c.id, 1250, 'Opening balance');
  expect(await balance(host, c.id)).toBe(1250);

  // Thali ₹280 × 4 = ₹1,120 subtotal: 500 pts at ₹0.10 = ₹50 off, within 50 %.
  const id = await openOrder(host, c.id, menu.thali, 280, 4, { loyaltyRedemption: { points: 500 } });
  let o = await order(host, id);
  expect(o.pricing.loyaltyRedemption?.points).toBe(500);
  expect(o.pricing.pointsDiscount).toBe(50);
  expect(await balance(host, c.id)).toBe(750);

  const { paymentId, total } = await payInCash(host, id);
  await host.call('PATCH', `${base(host)}/orders/${id}/status`, { status: 'completed' });
  // Earn base = 1,120 − 0 − 50 = 1,070 → 1,070 pts at 1/₹ (Silver ×1).
  let rows = (await ledger(host, c.id)).filter((r) => r.orderId === id);
  expect(rows.find((r) => r.type === 'redeem')?.points).toBe(-500);
  expect(rows.find((r) => r.type === 'earn')?.points).toBe(1070);
  expect(await balance(host, c.id)).toBe(750 + 1070);

  // Refund half the tax-inclusive total: −535 earned (rounded), +250 redeemed back.
  await refund(host, paymentId, Math.round((total / 2) * 100) / 100);
  rows = (await ledger(host, c.id)).filter((r) => r.orderId === id);
  const reversed = rows.filter((r) => r.type === 'reverse').reduce((s, r) => s + r.points, 0);
  const released = rows.filter((r) => r.type === 'redeem_release').reduce((s, r) => s + r.points, 0);
  expect(reversed).toBe(-535);
  expect(released).toBe(250);
  expect(await balance(host, c.id)).toBe(750 + 1070 - 535 + 250);
  o = await order(host, id);
  expect(o.status).toBe('completed');
});

test('the redemption cap: 50 % of the bill after discount (₹120 bill → at most 600 pts)', async () => {
  const c = await addCustomer(host, { name: 'Ravi Kumar', phone: mobile('4417') });
  await adjustPoints(host, c.id, 2000, 'Opening balance');
  const quote = await host.call<{ loyalty?: { maxPoints: number; maxValue: number } }>(
    'POST',
    `${base(host)}/orders/quote`,
    { orderType: 'takeaway', customerId: c.id, items: [{ menuItemId: menu.chai, name: 'Chai', quantity: 3, basePrice: 40 }] },
  );
  // ₹120 bill → 50 % = ₹60 → 600 pts.
  expect(quote.loyalty?.maxPoints).toBe(600);
  expect(quote.loyalty?.maxValue).toBe(60);
  const err = await host
    .call('POST', `${base(host)}/orders/quote`, {
      orderType: 'takeaway',
      customerId: c.id,
      items: [{ menuItemId: menu.chai, name: 'Chai', quantity: 3, basePrice: 40 }],
      loyaltyRedemption: { points: 700 },
    })
    .catch((e: unknown) => String(e));
  expect(String(err)).toContain('LOYALTY_REDEMPTION_CAP');
});

test('cancel gives the points and the coupon use back in the same transaction (§8, §9)', async () => {
  const c = await addCustomer(host, { name: 'Meera Iyer', phone: mobile('9082') });
  await adjustPoints(host, c.id, 800, 'Opening balance');
  await createCoupon(host, { code: `CXL${Date.now() % 100000}`, discountType: 'flat', discountValue: 50 });
  const coupons = await host.call<{ coupons: { code: string; redemptionCount: number }[] }>('GET', `${base(host)}/coupons`);
  const code = coupons.coupons.find((x) => x.code.startsWith('CXL'))!.code;
  const id = await openOrder(host, c.id, menu.thali, 280, 2, {
    couponCode: code,
    loyaltyRedemption: { points: 200 },
  });
  let o = await order(host, id);
  expect(o.pricing.coupon?.code).toBe(code);
  expect(o.pricing.discountAmount).toBe(50);
  expect(o.pricing.pointsDiscount).toBe(20);
  expect(await balance(host, c.id)).toBe(600);

  // A manual discount on top of the coupon is refused.
  const locked = await host
    .call('POST', `${base(host)}/orders/${id}/discount`, { type: 'fixed', value: 10 })
    .catch((e: unknown) => String(e));
  expect(String(locked)).toContain('COUPON_DISCOUNT_LOCKED');

  await host.call('PATCH', `${base(host)}/orders/${id}/status`, { status: 'cancelled', reason: 'Customer left' });
  o = await order(host, id);
  expect(o.status).toBe('cancelled');
  expect(await balance(host, c.id)).toBe(800);
  const after = await host.call<{ coupons: { code: string; redemptionCount: number }[] }>('GET', `${base(host)}/coupons`);
  expect(after.coupons.find((x) => x.code === code)!.redemptionCount).toBe(0);
});

test('changing the points on an open order releases the old and spends the new (BE-CUS-02)', async () => {
  const c = await addCustomer(host, { name: 'Kabir Shah', phone: mobile('1200') });
  await adjustPoints(host, c.id, 1000, 'Opening balance');
  const id = await openOrder(host, c.id, menu.thali, 280, 3);
  await host.call('PATCH', `${base(host)}/orders/${id}/loyalty-redemption`, { points: 300 });
  await host.call('PATCH', `${base(host)}/orders/${id}/loyalty-redemption`, { points: 300 });
  await host.call('PATCH', `${base(host)}/orders/${id}/loyalty-redemption`, { points: 400 });
  const rows = (await ledger(host, c.id)).filter((r) => r.orderId === id);
  expect(rows.filter((r) => r.type === 'redeem').map((r) => r.points).sort((a, b) => a - b)).toEqual([-400, -300]);
  expect(rows.filter((r) => r.type === 'redeem_release').map((r) => r.points)).toEqual([300]);
  expect(await balance(host, c.id)).toBe(600);
  await host.call('PATCH', `${base(host)}/orders/${id}/loyalty-redemption`, { points: 0 });
  expect(await balance(host, c.id)).toBe(1000);
});
