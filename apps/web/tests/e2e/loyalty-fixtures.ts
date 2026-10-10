import { member, owner, setFeature, type Owner } from './catalog-fixtures';
import { addCustomer, mobile, paidOrder, type Guest } from './customers-fixtures';
import { seedFinanceMenu, type FinanceMenu } from './finance-fixtures';
import { grantFeatures } from './support';
import { proPlan } from './team-fixtures';

/**
 * Customers phase B setup through the real API (customers-brief §12.3): a
 * cafe with loyalty and coupons switched on, members who earned points on
 * completed orders, a manual goodwill adjustment, a running ×2 promotion and
 * a few coupons (live, scheduled, archived). Setup only.
 */

const key = () => `seed-${crypto.randomUUID()}`;
const base = (host: Owner) => `/api/v1/business/${host.business.id}`;

export interface LoyaltyFixture {
  host: Owner;
  menu: FinanceMenu;
  asha: Guest;
  ravi: Guest;
  meera: Guest;
  coupons: { welcome: string; flat: string; scheduled: string; archived: string };
  manager: { email: string; name: string };
  staff: { email: string; name: string };
  accountant: { email: string; name: string };
}

/** Business-timezone date `days` from today, as YYYY-MM-DD. */
export function isoDay(days: number): string {
  const d = new Date(Date.now() + days * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
}

/**
 * Switch a feature on through the API (so the API's membership cache sees
 * it); fall back to a direct grant when the plan has no free slot.
 */
export async function enableFeature(host: Owner, slug: string): Promise<void> {
  try {
    await setFeature(host, slug, true);
  } catch {
    await grantFeatures(host.business.id, [slug]);
  }
}

export async function enableLoyalty(
  host: Owner,
  patch: Record<string, unknown> = {},
): Promise<void> {
  await enableFeature(host, 'loyalty');
  await host.call('PUT', `${base(host)}/loyalty/settings`, {
    enabled: true,
    pointsPerUnit: 1,
    redemptionRate: 0.1,
    minimumRedemption: 100,
    pointsExpiryDays: 90,
    redemption: { enabled: true, maxPctOfBill: 50, oncePerDay: false },
    ...patch,
  });
}

export async function adjustPoints(host: Owner, customerId: string, points: number, reason: string) {
  await host.call('POST', `${base(host)}/loyalty/customers/${customerId}/adjust`, {
    points,
    reason,
    idempotencyKey: key(),
  });
}

export async function createCoupon(host: Owner, body: Record<string, unknown>): Promise<string> {
  const r = await host.call<{ id: string }>('POST', `${base(host)}/coupons`, body);
  return r.id;
}

export async function loyaltyFixture(tag: string, name = 'QA Points Cafe'): Promise<LoyaltyFixture> {
  const host = await owner(tag, name);
  await grantFeatures(host.business.id, ['menu', 'pos', 'orders', 'team']);
  // Pro first: enough feature slots to switch loyalty and coupons on via the API.
  await proPlan(host);
  await setFeature(host, 'team', true).catch(() => undefined);
  await enableFeature(host, 'coupons');
  await enableLoyalty(host);
  const menu = await seedFinanceMenu(host);

  const asha = await addCustomer(host, { name: 'Asha Rao', phone: mobile('3210'), tags: ['Regular'] });
  const ravi = await addCustomer(host, { name: 'Ravi Kumar', phone: mobile('4417') });
  const meera = await addCustomer(host, { name: 'Meera Iyer', phone: mobile('9082') });
  for (const [n, last] of [
    ['Kabir Shah', '1200'],
    ['Nisha Menon', '5521'],
  ] as const) {
    await addCustomer(host, { name: n, phone: mobile(last) });
  }

  // A ×2 promotion this week, so earns show the bonus rows.
  await host.call('POST', `${base(host)}/loyalty/promotions`, {
    name: 'Double points week',
    type: 'multiplier',
    multiplier: 2,
    startDate: isoDay(-2),
    endDate: isoDay(5),
    conditions: { minOrderAmount: 300 },
  });
  await host.call('POST', `${base(host)}/loyalty/promotions`, {
    name: 'Diwali bonus',
    type: 'bonus_points',
    bonusPoints: 150,
    startDate: isoDay(20),
    endDate: isoDay(27),
  });

  // Completed, paid orders earn (in the completing transaction).
  await paidOrder(host, asha.id, menu.thali, 280, 2);
  await paidOrder(host, asha.id, menu.paneer, 260);
  await paidOrder(host, ravi.id, menu.thali, 280);
  await paidOrder(host, ravi.id, menu.lassi, 90, 2);
  await paidOrder(host, meera.id, menu.chai, 40, 3);
  await adjustPoints(host, asha.id, 500, 'Goodwill: long wait on Friday');

  const welcome = await createCoupon(host, {
    code: 'WELCOME10',
    description: 'Welcome offer',
    discountType: 'percent',
    discountValue: 10,
    maxDiscount: 100,
    minOrderValue: 0,
    totalRedemptionLimit: 100,
  });
  const flat = await createCoupon(host, {
    code: 'FLAT50',
    discountType: 'flat',
    discountValue: 50,
    minOrderValue: 300,
    perCustomerLimit: 1,
    channels: ['pos'],
  });
  const scheduled = await createCoupon(host, {
    code: 'DIWALI20',
    discountType: 'percent',
    discountValue: 20,
    maxDiscount: 200,
    validFrom: isoDay(20),
    validUntil: isoDay(27),
  });
  const archived = await createCoupon(host, {
    code: 'MONSOON15',
    discountType: 'percent',
    discountValue: 15,
  });
  await host.call('POST', `${base(host)}/coupons/${archived}/archive`, { archived: true });

  const manager = await member(host, `${tag}-mgr`, 'manager');
  const staff = await member(host, `${tag}-staff`, 'staff');
  const accountant = await member(host, `${tag}-acct`, 'accountant');
  return {
    host,
    menu,
    asha,
    ravi,
    meera,
    coupons: { welcome, flat, scheduled, archived },
    manager,
    staff,
    accountant,
  };
}

/** A POS-style open order with a customer, through the real API. */
export async function openOrder(
  host: Owner,
  customerId: string,
  menuItemId: string,
  price: number,
  qty = 1,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const r = await host.call<{ order: { id: string } }>('POST', `${base(host)}/orders`, {
    orderType: 'takeaway',
    customerId,
    items: [{ menuItemId, name: 'Item', quantity: qty, basePrice: price }],
    idempotencyKey: key(),
    ...extra,
  });
  return r.order.id;
}
