// Stub heavy barrels so the real OnlineOrderService loads in isolation (same
// set as online-order-quote.spec.ts / settings-gates.spec.ts).
// BND-3b: the services import these barrels; keep them to the names used.
jest.mock('src/modules/order', () =>
  require('../../../test/helpers/customer-order-barrels').orderBarrel(),
);
jest.mock('src/modules/tax', () =>
  require('../../../test/helpers/customer-order-barrels').taxBarrel(),
);
jest.mock('src/modules/subscription', () =>
  require('../../../test/helpers/customer-order-barrels').subscriptionBarrel(),
);
jest.mock('src/modules/inventory', () =>
  require('../../../test/helpers/customer-order-barrels').inventoryBarrel(),
);
jest.mock('src/lib/common/utils/daily-number.util', () => ({
  assignDailyNumber: jest.fn(),
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/order/order.gateway', () => ({
  OrderGateway: class OrderGateway {},
}));
jest.mock('src/modules/order/order.service', () => ({
  OrderService: class OrderService {},
}));
jest.mock('src/modules/subscription/usage-tracking.service', () => ({
  UsageTrackingService: class UsageTrackingService {},
}));
jest.mock('src/modules/subscription/dodo/dodo.service', () => ({
  DodoService: class DodoService {},
}));
jest.mock('src/modules/tax/tax.service', () => ({
  TaxService: class TaxService {},
}));
jest.mock('src/modules/tax/utils/tax-calculator', () => ({
  calculateTaxForOrder: jest.fn(),
}));
jest.mock('src/modules/payment-credentials', () => ({
  PaymentCredentialsService: class PaymentCredentialsService {},
}));
jest.mock(
  'src/modules/payment-credentials/payment-credentials.service',
  () => ({ PaymentCredentialsService: class PaymentCredentialsService {} }),
);
jest.mock('src/modules/payment/gateways/stripe.gateway', () => ({
  StripeGateway: class StripeGateway {},
}));
jest.mock('src/modules/payment', () => ({
  ...require('../../../test/helpers/customer-order-barrels').paymentBarrel(),
  RazorpayService: class RazorpayService {},
  RazorpaySettlementService: class RazorpaySettlementService {},
}));
jest.mock('src/modules/customer-auth', () => ({
  CustomerLinkerService: class CustomerLinkerService {},
}));
jest.mock('src/modules/coupon', () => ({
  CouponService: class CouponService {},
}));
jest.mock('src/lib/common', () => ({
  // The real exports first (decorators the barrels' controllers use), then the stubs.
  ...jest.requireActual('src/lib/common'),
  assertBusinessPubliclyUsable: jest.fn(),
  assertSameRequest: jest.fn(),
  generateOrderNumber: () => 'ORD-TEST',
  generatePaymentNumber: () => 'PAY-TEST',
  idempotencyKeyReused: jest.fn(),
  isUniqueViolation: () => false,
  normalizePhone: (p: string) => p,
  phoneKey: (p: string) => p,
  requestFingerprint: () => 'fp',
}));

import { BadRequestException, ConflictException } from '@nestjs/common';
import { OnlineOrderService } from './online-order.service';

/**
 * `PUT …/online-ordering/settings` at service level (PRD 16 SET-FR-41,
 * BE-SET-02/04/06). A storefront must never open offering "Pay online"
 * through a gateway that cannot settle; phone verification can't be turned on
 * (no SMS at launch); and two editors of this section can't silently
 * overwrite each other.
 */

const NOT_READY = { ready: false, status: 'webhook_secret_missing' };
const READY = { ready: true, status: 'ready' };

const makeMocks = (
  settings: Record<string, unknown> = {},
  readiness: Record<string, unknown> = NOT_READY,
) => {
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    business: {
      findUnique: jest.fn().mockResolvedValue({ settings }),
      update: jest.fn().mockResolvedValue({}),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    business: { findUnique: jest.fn(), update: jest.fn() },
    auditLog: { create: jest.fn() },
    $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const paymentCredentials = {
    getReadiness: jest.fn().mockResolvedValue(readiness),
  };
  const none = {} as never;
  const service = new OnlineOrderService(
    prisma as any,
    none,
    none,
    none,
    none,
    none,
    paymentCredentials as any,
    none,
    none,
    none,
    none,
    none,
  );
  return { service, prisma, tx, paymentCredentials };
};

type Mocks = ReturnType<typeof makeMocks>;

const expectNothingWritten = (m: Mocks) => {
  expect(m.tx.business.update).not.toHaveBeenCalled();
  expect(m.tx.auditLog.create).not.toHaveBeenCalled();
  expect(m.prisma.business.update).not.toHaveBeenCalled();
  expect(m.prisma.auditLog.create).not.toHaveBeenCalled();
};

const writtenSettings = (m: Mocks) => {
  expect(m.tx.business.update).toHaveBeenCalledTimes(1);
  const call = m.tx.business.update.mock.calls[0][0];
  expect(call.where).toEqual({ id: 'r-1' });
  return call.data.settings;
};

describe('OnlineOrderService.updateOnlineOrderingSettings', () => {
  it('refuses requirePhoneVerification:true with 400 ONLINE_ORDERING_INVALID before any transaction', async () => {
    const m = makeMocks({}, READY);
    const err = await m.service
      .updateOnlineOrderingSettings(
        'r-1',
        { requirePhoneVerification: true },
        'u-1',
      )
      .catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({
      code: 'ONLINE_ORDERING_INVALID',
      details: { reason: 'phone_verification_unavailable' },
    });
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
    expect(m.paymentCredentials.getReadiness).not.toHaveBeenCalled();
    expectNothingWritten(m);
  });

  it('never consults readiness for an unrelated save, even with "online" stored and the gateway broken', async () => {
    const m = makeMocks(
      {
        ordering: {
          onlineOrdering: {
            enabled: true,
            acceptsTakeaway: true,
            acceptedPaymentMethods: ['cash', 'online'],
          },
        },
      },
      NOT_READY,
    );
    const res = await m.service.updateOnlineOrderingSettings(
      'r-1',
      { minOrderAmount: 100 },
      'u-1',
    );
    expect(m.paymentCredentials.getReadiness).not.toHaveBeenCalled();
    expect(writtenSettings(m).ordering.onlineOrdering.minOrderAmount).toBe(100);
    expect(res.minOrderAmount).toBe(100);
  });

  it('consults readiness when acceptedPaymentMethods is sent', async () => {
    const m = makeMocks({}, READY);
    await m.service.updateOnlineOrderingSettings(
      'r-1',
      { acceptedPaymentMethods: ['cash'] },
      'u-1',
    );
    expect(m.paymentCredentials.getReadiness).toHaveBeenCalledWith('r-1');
  });

  it('CQ-15: {enabled:true} alone with no gateway saves with cash only (the default never trips the gateway check)', async () => {
    const m = makeMocks({}, NOT_READY);
    const res = await m.service.updateOnlineOrderingSettings(
      'r-1',
      { enabled: true },
      'u-1',
    );
    expect(m.paymentCredentials.getReadiness).toHaveBeenCalledWith('r-1');
    const online = writtenSettings(m).ordering.onlineOrdering;
    expect(online.enabled).toBe(true);
    expect(online.acceptedPaymentMethods).toEqual(['cash']);
    expect(res.acceptedPaymentMethods).toEqual(['cash']);
  });

  it('CQ-15: choosing "online" with no gateway is still a clear 409 PAYMENT_GATEWAY_NOT_READY, nothing written', async () => {
    const m = makeMocks({}, NOT_READY);
    const err = await m.service
      .updateOnlineOrderingSettings(
        'r-1',
        { enabled: true, acceptedPaymentMethods: ['cash', 'online'] },
        'u-1',
      )
      .catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({
      code: 'PAYMENT_GATEWAY_NOT_READY',
      message: expect.stringContaining('webhook secret'),
      details: { status: 'webhook_secret_missing' },
    });
    expectNothingWritten(m);
  });

  it('CQ-15: a saved ["cash","online"] is kept, not dropped: opening the store without a gateway still says why', async () => {
    const m = makeMocks(
      {
        ordering: {
          onlineOrdering: { acceptedPaymentMethods: ['cash', 'online'] },
        },
      },
      NOT_READY,
    );
    const err = await m.service
      .updateOnlineOrderingSettings('r-1', { enabled: true }, 'u-1')
      .catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({
      code: 'PAYMENT_GATEWAY_NOT_READY',
    });
    expectNothingWritten(m);
  });

  it('CQ-15: UPI on pickup saves without a gateway', async () => {
    const m = makeMocks({}, NOT_READY);
    await m.service.updateOnlineOrderingSettings(
      'r-1',
      { enabled: true, acceptedPaymentMethods: ['cash', 'upi'] },
      'u-1',
    );
    expect(
      writtenSettings(m).ordering.onlineOrdering.acceptedPaymentMethods,
    ).toEqual(['cash', 'upi']);
  });

  it('with a ready gateway: writes under the row lock, bumps versions.onlineOrdering, returns version', async () => {
    const m = makeMocks(
      {
        currency: 'INR',
        versions: { onlineOrdering: 2, qrOrdering: 7 },
        ordering: { selfOrderEnabled: true, qrTablePin: true },
      },
      READY,
    );
    const res = await m.service.updateOnlineOrderingSettings(
      'r-1',
      { enabled: true },
      'u-1',
    );

    expect(m.tx.$queryRawUnsafe).toHaveBeenCalledWith(
      'SELECT id FROM "businesses" WHERE id = $1 FOR UPDATE',
      'r-1',
    );
    const s = writtenSettings(m);
    expect(s.versions).toEqual({ onlineOrdering: 3, qrOrdering: 7 });
    expect(s.currency).toBe('INR');
    // The QR keys sharing `ordering` survive.
    expect(s.ordering).toMatchObject({
      selfOrderEnabled: true,
      qrTablePin: true,
      onlineOrdering: {
        enabled: true,
        acceptedPaymentMethods: ['cash', 'online'],
      },
    });
    expect(m.tx.auditLog.create).toHaveBeenCalledTimes(1);
    expect(m.tx.auditLog.create.mock.calls[0][0].data.businessId).toBe('r-1');
    expect(res.version).toBe(3);
    expect(res.enabled).toBe(true);
  });

  it('refuses a stale expectedVersion with 409 SETTINGS_CONFLICT, nothing written', async () => {
    const m = makeMocks({ versions: { onlineOrdering: 4 } }, READY);
    const err = await m.service
      .updateOnlineOrderingSettings(
        'r-1',
        { minOrderAmount: 50, expectedVersion: 3 },
        'u-1',
      )
      .catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({
      code: 'SETTINGS_CONFLICT',
      details: { section: 'onlineOrdering', currentVersion: 4 },
    });
    expectNothingWritten(m);
  });

  it('never stores or audits expectedVersion', async () => {
    const m = makeMocks({ versions: { onlineOrdering: 4 } }, READY);
    const res = await m.service.updateOnlineOrderingSettings(
      'r-1',
      { minOrderAmount: 50, expectedVersion: 4 },
      'u-1',
    );
    const s = writtenSettings(m);
    expect(s.ordering.onlineOrdering).not.toHaveProperty('expectedVersion');
    expect(s.ordering.onlineOrdering).not.toHaveProperty('version');
    expect(s.versions.onlineOrdering).toBe(5);
    expect(
      m.tx.auditLog.create.mock.calls[0][0].data.details.changes,
    ).not.toHaveProperty('expectedVersion');
    expect(res).not.toHaveProperty('expectedVersion');
    expect(res.version).toBe(5);
  });
});

describe('OnlineOrderService.updateOnlineOrderingSettings keeps the QR keys as stored', () => {
  it('does not write the QR defaults (qrRequireSeated) into settings.ordering', async () => {
    const m = makeMocks({ ordering: { selfOrderEnabled: true } }, READY);
    await m.service.updateOnlineOrderingSettings(
      'r-1',
      { estimatedPrepTime: 25 },
      'u-1',
    );
    const ordering = writtenSettings(m).ordering;
    expect(ordering).not.toHaveProperty('qrRequireSeated');
    expect(ordering).not.toHaveProperty('qrTablePin');
    expect(ordering.selfOrderEnabled).toBe(true);
    expect(ordering.onlineOrdering.estimatedPrepTime).toBe(25);
  });
});

describe('OnlineOrderService.getOnlineOrderingSettings resolves unsaved payment methods (CQ-15)', () => {
  const read = (settings: Record<string, unknown>, readiness = NOT_READY) => {
    const m = makeMocks(settings, readiness);
    m.prisma.business.findUnique.mockResolvedValue({ settings });
    return m;
  };

  it('never saved, no gateway: cash only', async () => {
    const m = read({});
    const res = await m.service.getOnlineOrderingSettings('r-1');
    expect(res.acceptedPaymentMethods).toEqual(['cash']);
    expect(m.paymentCredentials.getReadiness).toHaveBeenCalledWith('r-1');
  });

  it('never saved, payments ready: cash and Pay online', async () => {
    const m = read({}, READY);
    const res = await m.service.getOnlineOrderingSettings('r-1');
    expect(res.acceptedPaymentMethods).toEqual(['cash', 'online']);
  });

  it("saved methods come back as saved, without a readiness read, even when the gateway broke", async () => {
    const m = read({
      ordering: {
        onlineOrdering: { acceptedPaymentMethods: ['cash', 'online'] },
      },
    });
    const res = await m.service.getOnlineOrderingSettings('r-1');
    expect(res.acceptedPaymentMethods).toEqual(['cash', 'online']);
    expect(m.paymentCredentials.getReadiness).not.toHaveBeenCalled();
  });
});
