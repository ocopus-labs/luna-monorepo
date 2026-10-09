import { redactCustomerCopies, ERASED_CUSTOMER_INFO } from './customer-copies';

/**
 * Erasure reaches the copies other tables made of a customer's contact
 * details (BE-CUS-15, -18): order `customer_info` / `delivery_address`,
 * payment `customer_info`, delivery contact fields and receipt recipients.
 * Totals and GST fields are never in the write, and every update is bounded
 * by `restaurantId` so one business's erase can't touch another's rows.
 */

const makeTx = (orders: Array<{ id: string; restaurantId: string }>) => ({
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
      data: { customerInfo: { name: 'Erased customer' } },
    });
    expect(argsOf(tx.delivery.updateMany)).toEqual({
      where: { orderId: { in: ['o-1', 'o-2'] }, ...scope },
      data: {
        customerName: 'Erased customer',
        customerPhone: 'REDACTED',
        customerAddress: 'REDACTED',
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

    expect(tx.order.findMany.mock.calls[0][0]).toMatchObject({
      where: {
        restaurantId: { in: ['r-1', 'r-2'] },
        customerId: { not: null },
      },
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

  it('endCustomer mode finds orders through the linked profiles', async () => {
    const tx = makeTx([{ id: 'o-9', restaurantId: 'r-5' }]);
    await redactCustomerCopies(tx as never, { endCustomerId: 'ec-1' });
    expect(tx.order.findMany.mock.calls[0][0]).toMatchObject({
      where: { customer: { endCustomerId: 'ec-1' } },
    });
    // Still bounded by the businesses the found orders belong to.
    expect(argsOf(tx.payment.updateMany).where.restaurantId).toEqual({
      in: ['r-5'],
    });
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
