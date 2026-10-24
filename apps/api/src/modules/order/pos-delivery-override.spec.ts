// The plan's order quota (counted in the order transaction) has its own
// spec, src/lib/billing/order-quota.spec.ts; here it always has room.
jest.mock('src/lib/billing/order-quota', () => ({
  ...jest.requireActual('src/lib/billing/order-quota'),
  consumeOrderQuota: jest.fn().mockResolvedValue({ used: 1, limit: -1 }),
}));
// BE-DLV-07 (money path): a manager may override a till delivery order's fee.
// Real OrderService.quoteOrder / createOrder on the in-memory order store:
//   - STAFF sending an override get 403 DELIVERY_FEE_OVERRIDE_FORBIDDEN and
//     nothing is written;
//   - a MANAGER's amount replaces the matched fee (and is taxed like it),
//     lets an out-of-zone or unpinned delivery through, and the create writes
//     a `delivery.fee_override` audit row in the order transaction with the
//     matched fee it replaced and a reason with phone numbers scrubbed;
//   - without an override the POS fee is taxed (CX5, plan §4.13).
jest.mock('src/lib/common/utils/daily-number.util', () => ({
  assignDailyNumber: jest
    .fn()
    .mockResolvedValue({ dailyNumber: 1, businessDay: '2026-10-07' }),
}));
jest.mock('./order.gateway', () => ({ OrderGateway: class OrderGateway {} }));
jest.mock('src/modules/subscription/usage-tracking.service', () => ({
  UsageTrackingService: class UsageTrackingService {},
}));
jest.mock('src/modules/table/table.service', () => ({
  TableService: class TableService {},
}));
jest.mock('src/modules/loyalty/loyalty.service', () => ({
  LoyaltyService: class LoyaltyService {},
}));
jest.mock('src/modules/tax/tax.service', () => ({
  TaxService: class TaxService {},
}));
jest.mock('src/modules/tax', () => ({
  TaxService: class TaxService {},
  // The pure helpers the order service reads through the barrel.
  resolvePlaceOfSupply: jest.requireActual(
    'src/modules/tax/utils/place-of-supply',
  ).resolvePlaceOfSupply,
  resolveTaxSettings: jest.requireActual('src/modules/tax/utils/tax-settings')
    .resolveTaxSettings,
  // ORD-4: the payment service takes the credit-note allocator from the barrel.
  assignCreditNoteNumberInTx: jest.requireActual(
    'src/modules/tax/utils/credit-note-number',
  ).assignCreditNoteNumberInTx,
}));
jest.mock('src/modules/inventory/inventory.service', () => ({
  InventoryService: class InventoryService {},
}));
jest.mock('src/modules/menu/menu.service', () => ({
  MenuService: class MenuService {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  // The real exports first (decorators the barrels' controllers use), then the stubs.
  ...jest.requireActual('src/lib/common'),
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  generateOrderNumber: () => `ORD-${Math.random().toString(36).slice(2, 7)}`,
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));

import { ForbiddenException } from '@nestjs/common';
import { OrderService } from './order.service';
import { createFakeOrderStore } from '../../../test/helpers/fake-order-store';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

const MENU = {
  items: [
    {
      id: 'm-1',
      name: 'Burger',
      price: 100,
      isAvailable: true,
      categoryId: 'c-1',
    },
  ],
  categories: [{ id: 'c-1', requiresKitchen: true }],
  modifierGroups: [],
};

const ZONE = {
  id: 'z-1',
  name: 'Kothrud',
  polygon: [
    [18.0, 73.8],
    [19.0, 73.8],
    [19.0, 73.9],
    [18.0, 73.9],
  ],
  deliveryFee: '40.00',
  minOrderAmount: '0',
  estimatedMinutes: 35,
};
const IN_ZONE = { lat: 18.5, lng: 73.85 };
const OUT_OF_ZONE = { lat: 18.5, lng: 80 };

function setup() {
  const { store } = createFakeOrderStore({
    business: {
      findUnique: jest.fn().mockResolvedValue({
        currency: 'INR',
        settings: { taxRate: '5' },
      }),
    },
    businessUser: { findMany: jest.fn().mockResolvedValue([]) },
    table: { findFirst: jest.fn() },
    customer: { findFirst: jest.fn() },
  });
  store.client.deliveryZone.findMany.mockResolvedValue([ZONE]);
  const service = orderServiceWithPacks(
    store.client,
    {} as never,
    {
      checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
    } as never,
    {} as never,
    {} as never,
    { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as never,
    {
      reconcile: jest
        .fn()
        .mockResolvedValue({ snapshotted: 0, posted: 0, stockStates: [] }),
      checkLines: jest.fn().mockResolvedValue({ overridden: [] }),
    } as never, // orderConsumption
    {
      getPricingMenu(
        this: { getMenu: (b: string) => unknown },
        b: string,
      ): unknown {
        return this.getMenu(b);
      },
      getMenu: jest.fn().mockResolvedValue(MENU),
    } as never,
    { emit: jest.fn() } as never,
    {} as never,
  );
  return { service, store };
}

const REASON = 'Regular +91 98000 00001 lives just past the zone';
const deliveryDto = (
  pin?: { lat: number; lng: number },
  override?: { amount: number; reason: string },
) =>
  ({
    orderType: 'delivery',
    customerInfo: { name: 'Asha', phone: '+919800000001' },
    items: [{ menuItemId: 'm-1', name: 'Burger', quantity: 1, basePrice: 100 }],
    ...(pin && { deliveryLocation: pin }),
    ...(override && { deliveryFeeOverride: override }),
  }) as never;

const createAs = (service: OrderService, role: string, dto: never) =>
  service.createOrder('r-1', `u-${role}`, role, dto, { actorRole: role });
const quoteAs = (service: OrderService, role: string, dto: never) =>
  service.quoteOrder('r-1', dto, { role, userId: `u-${role}` } as never);

const overrideAudits = (store: ReturnType<typeof setup>['store']) =>
  store.sideEffects.filter(
    (e) => e.table === 'auditLog' && e.data.action === 'delivery.fee_override',
  );

describe('BE-DLV-07: STAFF may not override the delivery fee', () => {
  it.each(['staff', 'accountant'])(
    '%s: quote and create are 403 DELIVERY_FEE_OVERRIDE_FORBIDDEN, nothing written',
    async (role) => {
      const { service, store } = setup();
      const dto = deliveryDto(IN_ZONE, { amount: 25, reason: 'Nearby' });

      const quoteErr = await quoteAs(service, role, dto).catch((e) => e);
      expect(quoteErr).toBeInstanceOf(ForbiddenException);
      expect(quoteErr.getResponse()).toMatchObject({
        code: 'DELIVERY_FEE_OVERRIDE_FORBIDDEN',
      });

      const createErr = await createAs(service, role, dto).catch((e) => e);
      expect(createErr).toBeInstanceOf(ForbiddenException);
      expect(createErr.getResponse()).toMatchObject({
        code: 'DELIVERY_FEE_OVERRIDE_FORBIDDEN',
      });
      expect(store.orders).toHaveLength(0);
      expect(store.sideEffects).toHaveLength(0);
      expect(store.client.$transaction).not.toHaveBeenCalled();
    },
  );

  it('a quote with no actor at all is refused too', async () => {
    const { service } = setup();
    await expect(
      service.quoteOrder(
        'r-1',
        deliveryDto(IN_ZONE, { amount: 25, reason: 'x' }),
      ),
    ).rejects.toMatchObject({
      response: { code: 'DELIVERY_FEE_OVERRIDE_FORBIDDEN' },
    });
  });
});

describe('BE-DLV-07: a MANAGER override replaces the zone fee', () => {
  it('in zone: the quote charges 25 (+5% GST) instead of 40 and reports the matched fee', async () => {
    const { service } = setup();
    const quote = await quoteAs(
      service,
      'manager',
      deliveryDto(IN_ZONE, { amount: 25, reason: REASON }),
    );
    // 100 + 5% 5 + 25 + 5% 1.25 = 131.25
    expect(quote.pricing).toMatchObject({
      subtotal: 100,
      deliveryFee: 25,
      deliveryFeeTaxed: true,
      deliveryFeeTax: 1.25,
      deliveryFeeTaxRate: 5,
      taxAmount: 6.25,
      total: 131.25,
    });
    expect(quote.deliveryFeeOverride).toEqual({ amount: 25, matchedFee: 40 });
    expect(quote.deliveryZone).toMatchObject({ zoneId: 'z-1' });
  });

  it('create: the order, the delivery row and an in-transaction audit row with the scrubbed reason', async () => {
    const { service, store } = setup();
    const { order } = await createAs(
      service,
      'manager',
      deliveryDto(IN_ZONE, { amount: 25, reason: REASON }),
    );
    expect(order.pricing).toMatchObject({
      deliveryFee: 25,
      deliveryFeeTax: 1.25,
      total: 131.25,
    });
    expect(Number(order.balanceDue)).toBe(131.25);
    const row = store.sideEffects.find((e) => e.table === 'delivery')!.data;
    expect(row).toMatchObject({ deliveryFee: 25, feeTax: 1.25, zoneId: 'z-1' });

    const audits = overrideAudits(store);
    expect(audits).toHaveLength(1);
    expect(audits[0].data).toMatchObject({
      businessId: 'r-1',
      userId: 'u-manager',
      action: 'delivery.fee_override',
      resource: 'order',
      resourceId: order.id,
    });
    const details = audits[0].data.details;
    expect(details).toMatchObject({ amount: 25, matchedFee: 40 });
    expect(details.reason).toBe('Regular [number] lives just past the zone');
    expect(JSON.stringify(audits[0].data)).not.toMatch(/98000|00001/);
  });

  it('out of zone: allowed, matchedFee null, charged the override', async () => {
    const { service, store } = setup();
    const dto = deliveryDto(OUT_OF_ZONE, { amount: 60, reason: 'Far but ok' });
    const quote = await quoteAs(service, 'manager', dto);
    expect(quote.deliveryFeeOverride).toEqual({ amount: 60, matchedFee: null });
    // 100 + 5 + 60 + 3 = 168
    expect(quote.pricing).toMatchObject({ deliveryFee: 60, total: 168 });

    const { order } = await createAs(service, 'manager', dto);
    expect(order.pricing).toEqual(quote.pricing);
    expect(overrideAudits(store)[0].data.details).toMatchObject({
      amount: 60,
      matchedFee: null,
    });
    expect(
      store.sideEffects.find((e) => e.table === 'delivery')!.data,
    ).toMatchObject({ deliveryFee: 60, feeTax: 3, zoneId: null });
  });

  it('no pin: allowed, matchedFee null', async () => {
    const { service, store } = setup();
    const dto = deliveryDto(undefined, { amount: 25, reason: 'Phoned in' });
    const { order } = await createAs(service, 'manager', dto);
    expect(order.pricing).toMatchObject({ deliveryFee: 25, total: 131.25 });
    expect(overrideAudits(store)[0].data.details).toMatchObject({
      amount: 25,
      matchedFee: null,
    });
  });

  it('owners may override too; an override of 0 means no fee and no fee GST', async () => {
    const { service, store } = setup();
    const { order } = await createAs(
      service,
      'restaurant_owner',
      deliveryDto(IN_ZONE, { amount: 0, reason: 'On the house' }),
    );
    // 100 + 5 = 105
    expect((order.pricing as any).total).toBe(105);
    expect((order.pricing as any).deliveryFee ?? 0).toBe(0);
    expect((order.pricing as any).deliveryFeeTax ?? 0).toBe(0);
    expect(overrideAudits(store)[0].data.details).toMatchObject({
      amount: 0,
      matchedFee: 40,
    });
  });
});

describe('POS delivery without an override (CX5 fee GST)', () => {
  it('the zone fee is taxed, and no override audit row is written', async () => {
    const { service, store } = setup();
    const quote = await quoteAs(service, 'staff', deliveryDto(IN_ZONE));
    expect(quote.pricing).toMatchObject({
      deliveryFee: 40,
      deliveryFeeTaxed: true,
      deliveryFeeTax: 2,
      total: 147,
    });
    expect(quote).not.toHaveProperty('deliveryFeeOverride');

    const { order } = await createAs(service, 'staff', deliveryDto(IN_ZONE));
    expect(order.pricing).toEqual(quote.pricing);
    expect(overrideAudits(store)).toHaveLength(0);
  });

  it('out of zone without an override is still refused for a manager', async () => {
    const { service, store } = setup();
    await expect(
      createAs(service, 'manager', deliveryDto(OUT_OF_ZONE)),
    ).rejects.toMatchObject({ response: { code: 'DELIVERY_OUT_OF_ZONE' } });
    expect(store.orders).toHaveLength(0);
  });
});
