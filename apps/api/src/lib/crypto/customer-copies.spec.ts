import { Prisma } from '@prisma/client';
import {
  redactCustomerCopies,
  redactGuestBookings,
  ERASED_CUSTOMER_INFO,
} from './customer-copies';
import { customerPhoneIndex } from './customer-pii';

/**
 * Erasure reaches the copies other tables made of a customer's contact
 * details (BE-CUS-15, -18): order `customer_info` / `delivery_address`,
 * payment `customer_info`, delivery contact fields and receipt recipients.
 * Totals and GST fields are never in the write, and every update is bounded
 * by `restaurantId` so one business's erase can't touch another's rows.
 */

const makeTx = (
  orders: Array<{ id: string; restaurantId: string }>,
  customers: Array<Record<string, unknown>> = [],
) => ({
  customer: { findMany: jest.fn().mockResolvedValue(customers) },
  order: {
    findMany: jest.fn().mockResolvedValue(orders),
    updateMany: jest.fn().mockResolvedValue({ count: orders.length }),
  },
  payment: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
  delivery: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
  receiptDelivery: { updateMany: jest.fn().mockResolvedValue({ count: 4 }) },
});

type UpdateArgs = {
  where: Record<string, unknown>;
  data: Record<string, unknown>;
};
const argsOf = (fn: jest.Mock): UpdateArgs => fn.mock.calls[0][0] as UpdateArgs;

describe('redactCustomerCopies', () => {
  it('QA-6: a business erasing its guest also unlinks the account from those orders', async () => {
    const tx = makeTx([{ id: 'o-1', restaurantId: 'r-1' }]);
    await redactCustomerCopies(tx as never, {
      restaurantId: 'r-1',
      customerIds: ['c-1'],
    });
    const unlink = (tx.order.updateMany.mock.calls as Array<[UpdateArgs]>).find(
      ([a]) => 'endCustomerId' in a.data,
    );
    expect(unlink?.[0]).toEqual({
      where: {
        id: { in: ['o-1'] },
        restaurantId: { in: ['r-1'] },
        endCustomerId: { not: null },
      },
      data: { endCustomerId: null },
    });
  });

  it('redacts orders, payments, deliveries and receipts of the given customers', async () => {
    const tx = makeTx([
      { id: 'o-1', restaurantId: 'r-1' },
      { id: 'o-2', restaurantId: 'r-1' },
    ]);

    const counts = await redactCustomerCopies(tx as never, {
      restaurantId: 'r-1',
      customerIds: ['c-1'],
    });

    expect(tx.order.findMany).toHaveBeenCalledWith({
      where: { restaurantId: 'r-1', customerId: { in: ['c-1'] } },
      select: { id: true, restaurantId: true },
    });

    const scope = { restaurantId: { in: ['r-1'] } };
    expect(argsOf(tx.order.updateMany)).toEqual({
      where: { id: { in: ['o-1', 'o-2'] }, ...scope },
      data: {
        customerInfo: { name: 'Erased customer' },
        deliveryAddress: null,
      },
    });
    expect(argsOf(tx.payment.updateMany)).toEqual({
      where: { orderId: { in: ['o-1', 'o-2'] }, ...scope },
      data: {
        customerInfo: { name: 'Erased customer' },
        billingAddress: Prisma.DbNull,
      },
    });
    expect(argsOf(tx.delivery.updateMany)).toEqual({
      where: { orderId: { in: ['o-1', 'o-2'] }, ...scope },
      data: {
        customerName: 'Erased customer',
        customerPhone: 'REDACTED',
        customerAddress: 'REDACTED',
        // CX5: the exact pin, notes and failed reason go with them.
        latitude: null,
        longitude: null,
        notes: null,
        failedReason: null,
      },
    });
    expect(argsOf(tx.receiptDelivery.updateMany)).toEqual({
      where: { orderId: { in: ['o-1', 'o-2'] }, ...scope },
      data: { recipient: 'REDACTED' },
    });
    expect(counts).toEqual({
      orders: 2,
      payments: 2,
      deliveries: 1,
      receipts: 4,
    });
  });

  it('keeps totals and GST fields: no write touches pricing or tax columns', async () => {
    const tx = makeTx([{ id: 'o-1', restaurantId: 'r-1' }]);
    await redactCustomerCopies(tx as never, {
      restaurantId: 'r-1',
      customerIds: ['c-1'],
    });
    for (const fn of [
      tx.order.updateMany,
      tx.payment.updateMany,
      tx.delivery.updateMany,
      tx.receiptDelivery.updateMany,
    ]) {
      const keys = Object.keys(argsOf(fn).data);
      expect(keys).not.toEqual(expect.arrayContaining(['pricing']));
      for (const k of keys)
        expect(k).not.toMatch(/total|amount|tax|gst|pricing|customerId/i);
    }
    expect(ERASED_CUSTOMER_INFO).toEqual({ name: 'Erased customer' });
  });

  it("every updateMany carries restaurantId (owner mode spans only the owner's businesses)", async () => {
    const tx = makeTx([
      { id: 'o-1', restaurantId: 'r-1' },
      { id: 'o-2', restaurantId: 'r-2' },
      { id: 'o-3', restaurantId: 'r-2' },
    ]);
    await redactCustomerCopies(tx as never, { restaurantIds: ['r-1', 'r-2'] });

    // Every guest copy of those deleted businesses, walk-ins included.
    expect(tx.order.findMany.mock.calls[0][0].where).toEqual({
      restaurantId: { in: ['r-1', 'r-2'] },
    });
    for (const fn of [
      tx.order.updateMany,
      tx.payment.updateMany,
      tx.delivery.updateMany,
      tx.receiptDelivery.updateMany,
    ]) {
      expect(argsOf(fn).where.restaurantId).toEqual({ in: ['r-1', 'r-2'] });
    }
  });

  it('endCustomer mode finds orders through the linked profiles and the ones the account placed (QA-6)', async () => {
    const tx = makeTx([{ id: 'o-9', restaurantId: 'r-5' }]);
    await redactCustomerCopies(tx as never, { endCustomerId: 'ec-1' });
    expect(tx.order.findMany.mock.calls[0][0]).toMatchObject({
      where: {
        OR: [
          { customer: { endCustomerId: 'ec-1' } },
          { endCustomerId: 'ec-1' },
        ],
      },
    });
    // The account keeps the link to its own (now redacted) orders.
    expect(
      tx.order.updateMany.mock.calls.some(
        ([a]: [{ data: Record<string, unknown> }]) => 'endCustomerId' in a.data,
      ),
    ).toBe(false);
    // Still bounded by the businesses the found orders belong to.
    expect(argsOf(tx.payment.updateMany).where.restaurantId).toEqual({
      in: ['r-5'],
    });
  });

  it('also finds walk-in orders by the phone index of the sealed copy, same business (PR-2)', async () => {
    const saved = process.env.BLIND_INDEX_KEY;
    process.env.BLIND_INDEX_KEY = 'test-blind-index-key-32-chars-min!!';
    try {
      const idx = customerPhoneIndex('+919876543210');
      const tx = makeTx(
        [{ id: 'o-1', restaurantId: 'r-1' }],
        [{ restaurantId: 'r-1', phone: '+919876543210', phoneIndex: idx }],
      );
      await redactCustomerCopies(tx as never, {
        restaurantId: 'r-1',
        customerIds: ['c-1'],
      });
      expect(tx.customer.findMany.mock.calls[0][0].where).toEqual({
        restaurantId: 'r-1',
        id: { in: ['c-1'] },
      });
      expect(tx.order.findMany.mock.calls[0][0].where).toEqual({
        OR: [
          { restaurantId: 'r-1', customerId: { in: ['c-1'] } },
          {
            restaurantId: 'r-1',
            OR: [{ customerInfo: { path: ['phoneIndex'], equals: idx } }],
          },
        ],
      });
    } finally {
      if (saved === undefined) delete process.env.BLIND_INDEX_KEY;
      else process.env.BLIND_INDEX_KEY = saved;
    }
  });

  it.each([
    ['no customer ids', { restaurantId: 'r-1', customerIds: [] as string[] }],
    ['no businesses', { restaurantIds: [] as string[] }],
  ])('%s → zero counts and no query', async (_label, scope) => {
    const tx = makeTx([]);
    const counts = await redactCustomerCopies(tx as never, scope);
    expect(counts).toEqual({
      orders: 0,
      payments: 0,
      deliveries: 0,
      receipts: 0,
    });
    expect(tx.order.findMany).not.toHaveBeenCalled();
    expect(tx.order.updateMany).not.toHaveBeenCalled();
  });

  it('no matching orders → zero counts and no update', async () => {
    const tx = makeTx([]);
    const counts = await redactCustomerCopies(tx as never, {
      endCustomerId: 'ec-1',
    });
    expect(counts).toEqual({
      orders: 0,
      payments: 0,
      deliveries: 0,
      receipts: 0,
    });
    expect(tx.payment.updateMany).not.toHaveBeenCalled();
  });
});

describe('redactGuestBookings (compliance PR-2)', () => {
  const makeTx = (
    customers: { restaurantId: string; phoneIndex: string | null }[],
  ) => ({
    customer: { findMany: jest.fn().mockResolvedValue(customers) },
    reservation: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
    waitlistEntry: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
  });
  const RES_DATA = {
    customerName: 'Erased customer',
    customerPhone: null,
    customerEmail: null,
    phoneIndex: null,
    // CX11: an online booking's note, tracker token, device hash and its
    // link to the guest's account go too.
    specialRequests: null,
    trackingToken: null,
    deviceHash: null,
    endCustomerId: null,
  };

  it('per business: by the customers’ phone indexes, inside that business', async () => {
    const tx = makeTx([
      { restaurantId: 'r-1', phoneIndex: 'idx-1' },
      { restaurantId: 'r-1', phoneIndex: null },
    ]);
    const out = await redactGuestBookings(tx as never, {
      restaurantId: 'r-1',
      customerIds: ['c-1', 'c-2'],
    });
    expect(tx.customer.findMany.mock.calls[0][0].where).toEqual({
      restaurantId: 'r-1',
      id: { in: ['c-1', 'c-2'] },
    });
    expect(tx.reservation.updateMany).toHaveBeenCalledWith({
      where: { restaurantId: 'r-1', phoneIndex: { in: ['idx-1'] } },
      data: RES_DATA,
    });
    expect(out).toEqual({ reservations: 2, waitlist: 1 });
  });

  it('end customer: grouped per business, never across businesses', async () => {
    const tx = makeTx([
      { restaurantId: 'r-1', phoneIndex: 'idx-a' },
      { restaurantId: 'r-2', phoneIndex: 'idx-b' },
    ]);
    await redactGuestBookings(tx as never, { endCustomerId: 'ec-1' });
    const wheres = tx.waitlistEntry.updateMany.mock.calls.map(
      (c) => c[0].where,
    );
    expect(wheres).toEqual([
      { restaurantId: 'r-1', phoneIndex: { in: ['idx-a'] } },
      { restaurantId: 'r-2', phoneIndex: { in: ['idx-b'] } },
    ]);
  });

  it('owner erasure of deleted businesses: every booking of those businesses', async () => {
    const tx = makeTx([]);
    await redactGuestBookings(tx as never, { restaurantIds: ['r-1', 'r-2'] });
    expect(tx.customer.findMany).not.toHaveBeenCalled();
    expect(tx.reservation.updateMany).toHaveBeenCalledWith({
      where: { restaurantId: { in: ['r-1', 'r-2'] } },
      data: RES_DATA,
    });
  });

  it('no index, no customers or no businesses: no write', async () => {
    const tx = makeTx([{ restaurantId: 'r-1', phoneIndex: null }]);
    await redactGuestBookings(tx as never, {
      restaurantId: 'r-1',
      customerIds: ['c-1'],
    });
    await redactGuestBookings(tx as never, {
      restaurantId: 'r-1',
      customerIds: [],
    });
    await redactGuestBookings(tx as never, { restaurantIds: [] });
    expect(tx.reservation.updateMany).not.toHaveBeenCalled();
    expect(tx.waitlistEntry.updateMany).not.toHaveBeenCalled();
  });
});
