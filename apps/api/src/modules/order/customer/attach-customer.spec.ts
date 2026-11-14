import { ConflictException, NotFoundException } from '@nestjs/common';
import type { BusinessId, OrderId, UserId } from '@ocopus/domain';
import {
  attachOrderCustomer,
  type AttachCustomerDeps,
} from './attach-customer';

/**
 * CQ-26 (CE-1): a customer goes on an existing unpaid bill under the order's
 * lock, only a customer of the same business, audited with ids only, and a
 * repeat is a no-op. Points then follow at settlement (payment.service).
 */
const BIZ = 'biz-1' as BusinessId;
const ORDER = 'order-1' as OrderId;
const STAFF = 'staff-1' as UserId;
const CUSTOMER = '11111111-1111-4111-8111-111111111111';

function order(over: Record<string, unknown> = {}) {
  return {
    id: ORDER,
    businessId: BIZ,
    orderNumber: 'ORD-1',
    status: 'active',
    paymentStatus: 'pending',
    orderSource: 'online',
    customerId: null as string | null,
    auditTrail: [],
    ...over,
  };
}

function env(
  locked = order(),
  customer: { id: string } | null = { id: CUSTOMER },
) {
  const tx = {
    customer: { findFirst: jest.fn().mockResolvedValue(customer) },
    order: {
      update: jest.fn(({ data }) => Promise.resolve({ ...locked, ...data })),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const deps: AttachCustomerDeps = {
    withLockedOrder: jest.fn((businessId, orderId, fn) =>
      fn(tx as never, locked as never),
    ) as never,
    gateway: { emitOrderUpdated: jest.fn() },
  };
  const run = (customerId = CUSTOMER) =>
    attachOrderCustomer(
      { actor: { businessId: BIZ, userId: STAFF }, orderId: ORDER, customerId },
      deps,
    );
  return { tx, deps, run };
}

describe('attachOrderCustomer', () => {
  it('attaches a customer of this business under the order lock, audited with ids only', async () => {
    const { tx, deps, run } = env();
    const res = await run();
    expect(deps.withLockedOrder).toHaveBeenCalledWith(
      BIZ,
      ORDER,
      expect.any(Function),
    );
    expect(tx.customer.findFirst).toHaveBeenCalledWith({
      where: {
        id: CUSTOMER,
        businessId: BIZ,
        status: { notIn: ['erased', 'merged'] },
      },
      select: { id: true },
    });
    const write = tx.order.update.mock.calls[0][0];
    expect(write.where).toEqual({ id: ORDER });
    expect(write.data.customerId).toBe(CUSTOMER);
    expect(write.data.auditTrail.at(-1)).toMatchObject({
      action: 'order.customer_attached',
      performedBy: STAFF,
      details: { customerId: CUSTOMER },
    });
    const audit = tx.auditLog.create.mock.calls[0][0].data;
    expect(audit).toMatchObject({
      businessId: BIZ,
      userId: STAFF,
      action: 'order.customer_attach',
      resourceId: ORDER,
      details: { orderNumber: 'ORD-1', customerId: CUSTOMER },
    });
    expect(Object.keys(audit.details)).toEqual(['orderNumber', 'customerId']);
    expect(res.order.customerId).toBe(CUSTOMER);
    expect(deps.gateway.emitOrderUpdated).toHaveBeenCalledTimes(1);
  });

  it('is idempotent: the same customer again writes and emits nothing', async () => {
    const { tx, deps, run } = env(
      order({ customerId: CUSTOMER, paymentStatus: 'paid' }),
    );
    const res = await run();
    expect(res.order.customerId).toBe(CUSTOMER);
    expect(tx.order.update).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
    expect(deps.gateway.emitOrderUpdated).not.toHaveBeenCalled();
  });

  it('refuses a customer of another business (404, nothing written)', async () => {
    const { tx, run } = env(order(), null);
    await expect(run()).rejects.toBeInstanceOf(NotFoundException);
    await expect(run()).rejects.toMatchObject({
      response: { code: 'CUSTOMER_NOT_FOUND' },
    });
    expect(tx.order.update).not.toHaveBeenCalled();
  });

  it.each([
    ['paid', { paymentStatus: 'paid' }],
    ['part-paid', { paymentStatus: 'partial' }],
    ['cancelled', { status: 'cancelled' }],
    ['refunded', { status: 'refunded', paymentStatus: 'refunded' }],
  ])('refuses a %s order with ORDER_CUSTOMER_LOCKED', async (_label, over) => {
    const { tx, run } = env(order(over));
    await expect(run()).rejects.toMatchObject({
      response: { code: 'ORDER_CUSTOMER_LOCKED' },
    });
    expect(tx.customer.findFirst).not.toHaveBeenCalled();
    expect(tx.order.update).not.toHaveBeenCalled();
  });

  it('refuses a different customer on a bill that has one', async () => {
    const { tx, run } = env(order({ customerId: 'someone-else' }));
    await expect(run()).rejects.toBeInstanceOf(ConflictException);
    await expect(run()).rejects.toMatchObject({
      response: { code: 'ORDER_CUSTOMER_ALREADY_SET' },
    });
    expect(tx.order.update).not.toHaveBeenCalled();
  });

  it('refuses an app (aggregator) order', async () => {
    const { run } = env(order({ orderSource: 'aggregator' }));
    await expect(run()).rejects.toMatchObject({
      response: { code: 'AGGREGATOR_ORDER_LOCKED' },
    });
  });
});
