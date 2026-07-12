// Importing PaymentService pulls in heavy module barrels (tax, cash-drawer,
// lib/common) that transitively load controllers and the ESM-only better-auth
// dep. Stub those barrels so the unit under test loads in isolation.
jest.mock('src/modules/tax', () => ({ TaxService: class TaxService {} }));
jest.mock('src/modules/cash-drawer', () => ({
  CashDrawerService: class CashDrawerService {},
}));
jest.mock('src/lib/common', () => ({
  generatePaymentNumber: () => 'PAY-TEST',
  generateReceiptNumber: () => 'RCPT-TEST',
}));

import { ConflictException } from '@nestjs/common';
import { PaymentService } from './payment.service';

/**
 * Money-path regression tests. Focus: the idempotency guarantees added in the
 * "close money-path correctness races" fix (Bug 2) — a duplicate payment must
 * never be created, whether the duplicate is caught by the pre-check (serial
 * retry) or by the DB unique constraint (concurrent race → Prisma P2002).
 */

const anOrder = (overrides: Record<string, unknown> = {}) => ({
  id: 'o-1',
  restaurantId: 'r-1',
  orderNumber: 'ORD-1',
  paymentStatus: 'pending',
  status: 'active',
  balanceDue: 100,
  pricing: { subtotal: 90, taxRate: 0.1, taxAmount: 10, total: 100 },
  auditTrail: [],
  ...overrides,
});

const makeMocks = () => {
  const tx = {
    payment: { create: jest.fn().mockResolvedValue({ id: 'p-1' }) },
    order: { update: jest.fn().mockResolvedValue({}) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    payment: { findFirst: jest.fn() },
    order: { findFirst: jest.fn() },
    // Default: run the interactive-transaction callback with the mock tx client.
    $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const taxService = { generateInvoiceNumber: jest.fn() };
  const cashDrawerService = { recordTransaction: jest.fn() };
  const service = new PaymentService(
    prisma as any,
    taxService as any,
    cashDrawerService as any,
  );
  return { service, prisma, tx, taxService, cashDrawerService };
};

const dto = {
  orderId: 'o-1',
  amount: 50, // < balanceDue so status becomes 'partial' (no invoice generation)
  method: 'card' as const,
  idempotencyKey: 'idem-1',
};

describe('PaymentService.createPayment — idempotency (Bug 2)', () => {
  it('rejects a duplicate via the pre-check without opening a transaction', async () => {
    const { service, prisma } = makeMocks();
    prisma.payment.findFirst.mockResolvedValue({ id: 'p-existing' });

    await expect(service.createPayment('r-1', 'staff-1', dto)).rejects.toThrow(
      ConflictException,
    );
    expect(prisma.payment.findFirst).toHaveBeenCalledWith({
      where: { restaurantId: 'r-1', idempotencyKey: 'idem-1' },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('maps a concurrent DB unique-constraint violation (P2002) to ConflictException', async () => {
    const { service, prisma } = makeMocks();
    prisma.payment.findFirst.mockResolvedValue(null); // pre-check passes
    prisma.order.findFirst.mockResolvedValue(anOrder());
    // Two requests race past the pre-check; the DB constraint rejects the loser.
    prisma.$transaction.mockRejectedValue({ code: 'P2002' });

    await expect(service.createPayment('r-1', 'staff-1', dto)).rejects.toThrow(
      ConflictException,
    );
  });

  it('persists the idempotency key on the created payment (happy path)', async () => {
    const { service, prisma, tx, cashDrawerService } = makeMocks();
    prisma.payment.findFirst.mockResolvedValue(null);
    prisma.order.findFirst.mockResolvedValue(anOrder());

    const result = await service.createPayment('r-1', 'staff-1', dto);

    expect(tx.payment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ idempotencyKey: 'idem-1' }),
      }),
    );
    expect(result).toEqual(
      expect.objectContaining({ orderPaymentStatus: 'partial' }),
    );
    // Non-cash payment must not touch the cash drawer.
    expect(cashDrawerService.recordTransaction).not.toHaveBeenCalled();
  });

  it('rethrows non-idempotency transaction errors unchanged', async () => {
    const { service, prisma } = makeMocks();
    prisma.payment.findFirst.mockResolvedValue(null);
    prisma.order.findFirst.mockResolvedValue(anOrder());
    prisma.$transaction.mockRejectedValue(new Error('db exploded'));

    await expect(service.createPayment('r-1', 'staff-1', dto)).rejects.toThrow(
      'db exploded',
    );
  });
});
