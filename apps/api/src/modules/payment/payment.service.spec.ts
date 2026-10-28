// Importing PaymentService pulls in heavy module barrels (tax, cash-drawer,
// lib/common) that transitively load controllers and the ESM-only better-auth
// dep. Stub those barrels so the unit under test loads in isolation.
// payment.service imports RefundRestockService from the inventory barrel,
// which loads controllers/guards the stubbed src/lib/common lacks.
jest.mock('src/modules/inventory', () => ({
  RefundRestockService: class RefundRestockService {},
}));
jest.mock('./razorpay/razorpay.service', () => ({
  RazorpayService: class RazorpayService {},
}));
jest.mock('./gateways/stripe.gateway', () => ({
  StripeGateway: class StripeGateway {},
}));
jest.mock('src/modules/tax', () => ({
  TaxService: class TaxService {},
  // ORD-4: the payment service takes the credit-note allocator from the barrel.
  assignCreditNoteNumberInTx: jest.requireActual(
    'src/modules/tax/utils/credit-note-number',
  ).assignCreditNoteNumberInTx,
}));
jest.mock('src/modules/cash-drawer', () => ({
  CashDrawerService: class CashDrawerService {},
}));
jest.mock('src/lib/common', () => ({
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  generatePaymentNumber: () => 'PAY-TEST',
  generateReceiptNumber: () => 'RCPT-TEST',
}));

import {
  ConflictException,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { PaymentService } from './payment.service';
import { requestFingerprint } from 'src/lib/common/utils/idempotency.util';
import { randomBytes } from 'crypto';
import { isCiphertextEnvelope } from 'src/lib/crypto/field-encryption';
import { openContact, openJson } from 'src/lib/crypto/contact-seal';

/**
 * Money-path regression tests. Focus: the idempotency guarantees added in the
 * "close money-path correctness races" fix (Bug 2) — a duplicate payment must
 * never be created, whether the duplicate is caught by the pre-check (serial
 * retry) or by the DB unique constraint (concurrent race → Prisma P2002).
 */

const anOrder = (overrides: Record<string, unknown> = {}) => ({
  id: 'o-1',
  businessId: 'r-1',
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
    // Order row lock + fresh re-read inside the transaction.
    $queryRawUnsafe: jest.fn().mockResolvedValue([{ id: 'o-1' }]),
    payment: {
      // QA-5: the key re-checked under the order lock (none committed).
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'p-1' }),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    order: {
      findFirst: jest.fn().mockResolvedValue(anOrder()),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    pendingGatewayAttempt: {
      findFirst: jest.fn().mockResolvedValue(null),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  };
  const prisma = {
    payment: { findFirst: jest.fn() },
    order: { findFirst: jest.fn() },
    // Default: run the interactive-transaction callback with the mock tx client.
    $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const taxService = { generateInvoiceNumber: jest.fn() };
  const cashDrawerService = {
    recordTransaction: jest.fn(),
    hasOpenSession: jest.fn().mockResolvedValue(false),
    usesDrawers: jest.fn().mockResolvedValue(false),
  };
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
  it('replays a retried payment from the pre-check without opening a transaction (F2)', async () => {
    const { service, prisma } = makeMocks();
    prisma.payment.findFirst.mockResolvedValue({
      id: 'p-existing',
      orderId: 'o-1',
      idempotencyHash: requestFingerprint(dto),
      receipt: { change: 0 },
    });
    prisma.order.findFirst.mockResolvedValue({
      paymentStatus: 'partial',
      balanceDue: 60,
    });

    const result = await service.createPayment('r-1', 'staff-1', dto);

    expect(result).toEqual(
      expect.objectContaining({
        idempotentReplay: true,
        payment: expect.objectContaining({ id: 'p-existing' }),
        orderPaymentStatus: 'partial',
        remainingBalance: 60,
      }),
    );
    expect(prisma.payment.findFirst).toHaveBeenCalledWith({
      where: { businessId: 'r-1', idempotencyKey: 'idem-1' },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses a reused key with a different body: 409 IDEMPOTENCY_KEY_REUSED (F2)', async () => {
    const { service, prisma } = makeMocks();
    prisma.payment.findFirst.mockResolvedValue({
      id: 'p-existing',
      orderId: 'o-1',
      idempotencyHash: requestFingerprint({ ...dto, amount: 999 }),
    });

    await expect(
      service.createPayment('r-1', 'staff-1', dto),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'IDEMPOTENCY_KEY_REUSED' }),
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('a key used by a payment from before fingerprints (or a deleted one) is still a plain 409, never read back', async () => {
    const { service, prisma } = makeMocks();
    for (const row of [
      { id: 'p-old', orderId: 'o-1', idempotencyHash: null },
      {
        id: 'p-del',
        orderId: 'o-1',
        idempotencyHash: requestFingerprint(dto),
        deletedAt: new Date(),
      },
    ]) {
      prisma.payment.findFirst.mockResolvedValueOnce(row);
      await expect(
        service.createPayment('r-1', 'staff-1', dto),
      ).rejects.toBeInstanceOf(ConflictException);
    }
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  // CH-FX1: a P2002 counts as the key race only on the key's constraint (as
  // adapter-pg names it); a bare P2002 is no longer read as one.
  const KEY_CLASH = {
    code: 'P2002',
    meta: {
      driverAdapterError: {
        cause: {
          constraint: { index: 'payments_business_id_idempotency_key_key' },
        },
      },
    },
  };

  it('a lost race on the key replays the winner (P2002 then re-read)', async () => {
    const { service, prisma } = makeMocks();
    prisma.payment.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: 'p-winner',
      orderId: 'o-1',
      idempotencyHash: requestFingerprint(dto),
    });
    prisma.order.findFirst.mockResolvedValue(anOrder());
    prisma.$transaction.mockRejectedValue(KEY_CLASH);

    await expect(
      service.createPayment('r-1', 'staff-1', dto),
    ).resolves.toMatchObject({
      idempotentReplay: true,
      payment: { id: 'p-winner' },
    });
  });

  it('maps a concurrent DB unique-constraint violation (P2002) to ConflictException', async () => {
    const { service, prisma } = makeMocks();
    prisma.payment.findFirst.mockResolvedValue(null); // pre-check passes
    prisma.order.findFirst.mockResolvedValue(anOrder());
    // Two requests race past the pre-check; the DB constraint rejects the loser.
    prisma.$transaction.mockRejectedValue(KEY_CLASH);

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

  it('stores the guest contact and billing address sealed; amount and tax unchanged (compliance PR-2)', async () => {
    const saved = {
      FIELD_ENCRYPTION_KEY: process.env.FIELD_ENCRYPTION_KEY,
      BLIND_INDEX_KEY: process.env.BLIND_INDEX_KEY,
    };
    process.env.FIELD_ENCRYPTION_KEY = randomBytes(32).toString('hex');
    process.env.BLIND_INDEX_KEY = randomBytes(24).toString('hex');
    try {
      const plain = makeMocks();
      plain.prisma.payment.findFirst.mockResolvedValue(null);
      plain.prisma.order.findFirst.mockResolvedValue(anOrder());
      await plain.service.createPayment('r-1', 'staff-1', dto);
      const base = plain.tx.payment.create.mock.calls[0][0].data;

      const { service, prisma, tx } = makeMocks();
      prisma.payment.findFirst.mockResolvedValue(null);
      prisma.order.findFirst.mockResolvedValue(anOrder());
      const withContact = {
        ...dto,
        customerInfo: { name: 'Asha', phone: '+919876543210', email: 'a@b.co' },
        billingAddress: { line1: '12 MG Road', city: 'Pune' },
      };
      await service.createPayment('r-1', 'staff-1', withContact as any);
      const data = tx.payment.create.mock.calls[0][0].data;

      expect(isCiphertextEnvelope(data.customerInfo.phone)).toBe(true);
      expect(isCiphertextEnvelope(data.customerInfo.email)).toBe(true);
      expect(data.customerInfo.name).toBe('Asha');
      expect(isCiphertextEnvelope(data.billingAddress)).toBe(true);
      expect(openJson(data.billingAddress)).toEqual(withContact.billingAddress);
      expect(openContact(data.customerInfo).phone).toBe('+919876543210');
      // The money fields are exactly those of the same payment without contact.
      expect(data.amount).toBe(base.amount);
      expect(data.taxDetails).toEqual(base.taxDetails);
      expect(data.method).toBe(base.method);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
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

const aPayment = (overrides: Record<string, unknown> = {}) => ({
  id: 'p-1',
  businessId: 'r-1',
  deletedAt: null,
  status: 'completed',
  amount: 100,
  refunds: [] as Array<{ amount: number }>,
  orderId: 'o-1',
  orderNumber: 'ORD-1',
  method: 'card',
  paymentNumber: 'PAY-1',
  order: { pricing: { total: 100 } },
  ...overrides,
});

const makeRefundMocks = (
  payment: ReturnType<typeof aPayment> | null,
  lockedRows: unknown[] = [{ id: 'p-1' }],
) => {
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue(lockedRows),
    payment: {
      findFirst: jest.fn().mockResolvedValue(payment),
      update: jest.fn().mockResolvedValue({ ...payment }),
      findMany: jest.fn().mockResolvedValue(payment ? [payment] : []),
    },
    refund: {
      create: jest.fn().mockResolvedValue({ id: 'ref-1' }),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    order: {
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    // orderId lookup that precedes the order lock
    payment: { findFirst: jest.fn().mockResolvedValue(payment) },
    // client idempotency-key lookup: no earlier request with this key
    refund: { findUnique: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const cashDrawerService = {
    recordTransaction: jest.fn(),
    hasOpenSession: jest.fn().mockResolvedValue(false),
    usesDrawers: jest.fn().mockResolvedValue(false),
  };
  const service = new PaymentService(
    prisma as any,
    { generateInvoiceNumber: jest.fn() } as any,
    cashDrawerService as any,
  );
  return { service, tx, cashDrawerService };
};

const refundDto = {
  amount: 40,
  reason: 'customer request',
  refundMethod: 'card' as const,
  idempotencyKey: 'refund-key-1',
};

describe('PaymentService.processRefund — refund race / over-refund (Bug 3)', () => {
  it('locks the payment row FOR UPDATE before reading the refundable amount', async () => {
    const { service, tx } = makeRefundMocks(aPayment());

    await service.processRefund('r-1', 'p-1', 'staff-1', refundDto);

    expect(tx.$queryRawUnsafe).toHaveBeenCalledWith(
      expect.stringContaining('FOR UPDATE'),
      'p-1',
      'r-1',
    );
    // The refundable amount is computed and the row updated inside the same
    // locked transaction — never a read-then-write across connections.
    expect(tx.payment.update).toHaveBeenCalled();
    expect(tx.refund.create).toHaveBeenCalled();
  });

  it('rejects a refund that exceeds the remaining refundable amount', async () => {
    // 100 paid, 80 already refunded → only 20 refundable; asking for 50 must fail.
    const { service, tx } = makeRefundMocks(
      aPayment({ refunds: [{ amount: 80 }] }),
    );

    await expect(
      service.processRefund('r-1', 'p-1', 'staff-1', {
        ...refundDto,
        amount: 50,
      }),
    ).rejects.toThrow(BadRequestException);
    expect(tx.payment.update).not.toHaveBeenCalled();
    expect(tx.refund.create).not.toHaveBeenCalled();
  });

  it('rejects refunding an already fully-refunded payment', async () => {
    const { service } = makeRefundMocks(aPayment({ status: 'refunded' }));

    await expect(
      service.processRefund('r-1', 'p-1', 'staff-1', refundDto),
    ).rejects.toThrow(BadRequestException);
  });

  it('throws NotFound when the locked row does not exist', async () => {
    const { service, tx } = makeRefundMocks(null, []); // FOR UPDATE returns no rows

    await expect(
      service.processRefund('r-1', 'p-1', 'staff-1', refundDto),
    ).rejects.toThrow(NotFoundException);
    expect(tx.payment.findFirst).not.toHaveBeenCalled();
  });

  it('records a refund handed back in cash against the drawer (keyed on refundMethod, inside the tx)', async () => {
    // A cash payment refunded to card: no money leaves the drawer.
    const cardRun = makeRefundMocks(aPayment({ method: 'cash' }));
    await cardRun.service.processRefund('r-1', 'p-1', 'staff-1', refundDto);
    expect(cardRun.cashDrawerService.recordTransaction).not.toHaveBeenCalled();

    // A card payment refunded in cash: the drawer pays it out (ORD-21).
    const cashRun = makeRefundMocks(aPayment({ method: 'card' }));
    await cashRun.service.processRefund('r-1', 'p-1', 'staff-1', {
      ...refundDto,
      refundMethod: 'cash',
    });
    expect(cashRun.cashDrawerService.recordTransaction).toHaveBeenCalledWith(
      'r-1',
      expect.objectContaining({ type: 'refund', amount: 40 }),
      cashRun.tx,
    );
  });
});
