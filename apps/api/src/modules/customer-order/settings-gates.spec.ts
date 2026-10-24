// Stub heavy barrels so the real services load in isolation (same set as
// online-order-quote.spec.ts, plus the payment-credentials service file that
// customer-order.service imports directly).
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

import {
  BadRequestException,
  ConflictException,
  ValidationPipe,
} from '@nestjs/common';
import { UpdateOrderingSettingsDto } from './dto/customer-order.dto';
import { assertOnlineOrderingConfig } from './online-order.service';
import { CustomerOrderService } from './customer-order.service';
import {
  DEFAULT_ONLINE_ORDERING_CONFIG,
  legacyOrderingKeysOf,
  withoutLegacyOrderingKeys,
  type OnlineOrderingConfig,
} from './interfaces';

/**
 * Settings gates on the two ordering surfaces (PRD 16 SET-FR-16/41,
 * BE-SET-04/06). A store must never open in a state where orders cannot be
 * paid for: no order type, no payment method, "Pay online" with a gateway
 * that never settles. (QR prepayment and its payment-path check were removed,
 * BE-QR-02.)
 */

const responseOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e as BadRequestException | ConflictException;
  }
  throw new Error('expected a refusal');
};

const config = (
  over: Partial<OnlineOrderingConfig> = {},
): OnlineOrderingConfig => ({
  ...DEFAULT_ONLINE_ORDERING_CONFIG,
  enabled: true,
  acceptsTakeaway: true,
  acceptedPaymentMethods: ['cash'],
  ...over,
});

describe('assertOnlineOrderingConfig', () => {
  it('refuses an enabled store with neither takeaway nor delivery (no_order_type)', () => {
    const err = responseOf(() =>
      assertOnlineOrderingConfig(
        config({ acceptsTakeaway: false, acceptsDelivery: false }),
        null,
      ),
    );
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({
      code: 'ONLINE_ORDERING_INVALID',
      details: { reason: 'no_order_type' },
    });
  });

  it('accepts delivery-only as an order type', () => {
    expect(() =>
      assertOnlineOrderingConfig(
        config({ acceptsTakeaway: false, acceptsDelivery: true }),
        null,
      ),
    ).not.toThrow();
  });

  it('refuses an enabled store with no payment method (no_payment_method)', () => {
    const err = responseOf(() =>
      assertOnlineOrderingConfig(config({ acceptedPaymentMethods: [] }), null),
    );
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({
      code: 'ONLINE_ORDERING_INVALID',
      details: { reason: 'no_payment_method' },
    });
  });

  it('refuses "online" when the gateway is not ready, with 409 PAYMENT_GATEWAY_NOT_READY and the status', () => {
    const err = responseOf(() =>
      assertOnlineOrderingConfig(
        config({ acceptedPaymentMethods: ['cash', 'online'] }),
        { ready: false, status: 'webhook_secret_missing' },
      ),
    );
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getStatus()).toBe(409);
    expect(err.getResponse()).toMatchObject({
      code: 'PAYMENT_GATEWAY_NOT_READY',
      details: { status: 'webhook_secret_missing' },
    });
  });

  it('allows "online" when the gateway is ready', () => {
    expect(() =>
      assertOnlineOrderingConfig(
        config({ acceptedPaymentMethods: ['online'] }),
        { ready: true, status: 'ready' },
      ),
    ).not.toThrow();
  });

  it('allows a non-online method set even when the gateway is not ready', () => {
    expect(() =>
      assertOnlineOrderingConfig(
        config({ acceptedPaymentMethods: ['cash', 'card'] }),
        { ready: false, status: 'not_configured' },
      ),
    ).not.toThrow();
  });

  it('never blocks on readiness when readiness was not evaluated (null)', () => {
    expect(() =>
      assertOnlineOrderingConfig(
        config({ acceptedPaymentMethods: ['online'] }),
        null,
      ),
    ).not.toThrow();
  });

  it('never blocks a disabled store', () => {
    expect(() =>
      assertOnlineOrderingConfig(
        config({
          enabled: false,
          acceptsTakeaway: false,
          acceptsDelivery: false,
          acceptedPaymentMethods: ['online'],
        }),
        { ready: false, status: 'not_configured' },
      ),
    ).not.toThrow();
    expect(() =>
      assertOnlineOrderingConfig(
        config({ enabled: false, acceptedPaymentMethods: [] }),
        null,
      ),
    ).not.toThrow();
  });
});

describe('CustomerOrderService.updateOrderingSettings', () => {
  const makeMocks = (
    settings: Record<string, unknown> = {},
    qrCheckout = false,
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
      $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
    };
    const dodo = {
      isOrderPaymentConfigured: jest.fn().mockReturnValue(qrCheckout),
    };
    const none = {} as any;
    const service = new CustomerOrderService(
      prisma as any,
      none,
      none,
      none,
      dodo as any,
      none,
    );
    return { service, prisma, tx, dodo };
  };

  const UPI_READY = { upi: { enabled: true, vpa: 'shop@okhdfc' } };

  const writtenSettings = (tx: { business: { update: jest.Mock } }) => {
    expect(tx.business.update).toHaveBeenCalledTimes(1);
    return tx.business.update.mock.calls[0][0].data.settings;
  };

  it.each([
    ['requirePrepayment: true', { requirePrepayment: true }],
    ['qrPrepayAbove: 0', { qrPrepayAbove: 0 }],
    ['qrPrepayAbove: 1500', { qrPrepayAbove: 1500 }],
  ])(
    'BE-QR-02: a stale client sending %s with no payment path saves, the key ignored (no PAYMENT_PATH_REQUIRED)',
    async (_label, legacy) => {
      const { service, tx, dodo } = makeMocks({});
      const result = await service.updateOrderingSettings(
        'r-1',
        { selfOrderEnabled: true, ...legacy } as any,
        'u-1',
      );
      const settings = writtenSettings(tx);
      expect(settings.ordering).toEqual({ selfOrderEnabled: true });
      expect(result).not.toHaveProperty('qrPrepayAbove');
      expect(result).not.toHaveProperty('requirePrepayment');
      expect(tx.auditLog.create.mock.calls[0][0].data.details.changes).toEqual({
        selfOrderEnabled: true,
      });
      expect(dodo.isOrderPaymentConfigured).not.toHaveBeenCalled();
    },
  );

  it('BE-QR-02: the global whitelist pipe strips the removed keys instead of a 400', async () => {
    const pipe = new ValidationPipe({ whitelist: true, transform: true });
    const out = await pipe.transform(
      {
        qrTablePin: true,
        qrPrepayAbove: 'not even a number',
        requirePrepayment: 'yes',
      },
      { type: 'body', metatype: UpdateOrderingSettingsDto },
    );
    expect(out).toBeInstanceOf(UpdateOrderingSettingsDto);
    expect({ ...out }).toEqual({ qrTablePin: true });
  });

  it('BE-QR-02: a save drops a stored legacy prepay key, and reads never echo one', async () => {
    const { service, tx, prisma } = makeMocks({
      ordering: {
        selfOrderEnabled: true,
        qrPrepayAbove: 200,
        requirePrepayment: true,
      },
    });
    await service.updateOrderingSettings('r-1', { qrTablePin: true }, 'u-1');
    expect(writtenSettings(tx).ordering).toEqual({
      selfOrderEnabled: true,
      qrTablePin: true,
    });
    prisma.business.findUnique.mockResolvedValueOnce({
      settings: { ordering: { qrPrepayAbove: 200, requirePrepayment: true } },
    });
    const read = await service.getOrderingSettings('r-1');
    expect(read).not.toHaveProperty('qrPrepayAbove');
    expect(read).not.toHaveProperty('requirePrepayment');
    expect(read).toMatchObject({ selfOrderEnabled: false, qrTablePin: false });
  });

  it('writes under the row lock and bumps versions.qrOrdering', async () => {
    const { service, tx } = makeMocks({
      currency: 'INR',
      versions: { qrOrdering: 2, tax: 4 },
      ordering: { qrTablePin: true },
    });
    const result = await service.updateOrderingSettings(
      'r-1',
      { selfOrderEnabled: true },
      'u-1',
    );

    expect(tx.$queryRawUnsafe).toHaveBeenCalledWith(
      'SELECT id FROM "businesses" WHERE id = $1 FOR UPDATE',
      'r-1',
    );
    const settings = writtenSettings(tx);
    expect(settings.versions).toEqual({ qrOrdering: 3, tax: 4 });
    expect(settings.currency).toBe('INR');
    expect(settings.ordering).toEqual({
      qrTablePin: true,
      selfOrderEnabled: true,
    });
    expect(tx.business.update.mock.calls[0][0].where).toEqual({ id: 'r-1' });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessId: 'r-1',
        action: 'ordering.settings_updated',
      }),
    });
    expect(result.version).toBe(3);
    expect(result.selfOrderEnabled).toBe(true);
  });

  it('refuses a stale expectedVersion with SETTINGS_CONFLICT and writes nothing', async () => {
    const { service, tx } = makeMocks({ versions: { qrOrdering: 5 } });
    const err = await service
      .updateOrderingSettings(
        'r-1',
        { selfOrderEnabled: true, expectedVersion: 4 },
        'u-1',
      )
      .catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({
      code: 'SETTINGS_CONFLICT',
      details: { section: 'qrOrdering', currentVersion: 5 },
    });
    expect(tx.business.update).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('writes only what is stored plus what was sent, never the defaults (BE-OO-25)', async () => {
    const { service, tx } = makeMocks({ ordering: { selfOrderEnabled: true } });
    const result = await service.updateOrderingSettings(
      'r-1',
      { qrTablePin: true },
      'u-1',
    );
    const settings = writtenSettings(tx);
    expect(settings.ordering).toEqual({
      selfOrderEnabled: true,
      qrTablePin: true,
    });
    // The response still carries every key, defaults filled in.
    expect(result.qrRequireSeated).toBe(false);
    expect(result.onlineOrdering).toEqual(DEFAULT_ONLINE_ORDERING_CONFIG);
  });

  it('an owner-saved qrRequireSeated: true is kept and read back', async () => {
    const { service, tx, prisma } = makeMocks({
      ordering: { qrRequireSeated: true },
    });
    await service.updateOrderingSettings('r-1', { qrTablePin: true }, 'u-1');
    expect(writtenSettings(tx).ordering.qrRequireSeated).toBe(true);
    prisma.business.findUnique.mockResolvedValueOnce({
      settings: { ordering: { qrRequireSeated: true } },
    });
    expect((await service.getOrderingSettings('r-1')).qrRequireSeated).toBe(
      true,
    );
  });

  it('never persists expectedVersion into the stored ordering or the audit log', async () => {
    const { service, tx } = makeMocks({ versions: { qrOrdering: 5 } });
    const result = await service.updateOrderingSettings(
      'r-1',
      { qrTablePin: true, expectedVersion: 5 },
      'u-1',
    );
    const settings = writtenSettings(tx);
    expect(settings.ordering).not.toHaveProperty('expectedVersion');
    expect(settings.ordering.qrTablePin).toBe(true);
    expect(settings.versions.qrOrdering).toBe(6);
    expect(
      tx.auditLog.create.mock.calls[0][0].data.details.changes,
    ).not.toHaveProperty('expectedVersion');
    expect(result).not.toHaveProperty('expectedVersion');
    expect(result.version).toBe(6);
  });
});

describe('BE-QR-06: the legacy prepay key helpers (strip-qr-prepay script)', () => {
  it('lists exactly the legacy keys present, whatever their value', () => {
    expect(
      legacyOrderingKeysOf({
        selfOrderEnabled: true,
        qrPrepayAbove: 200,
        requirePrepayment: false,
      }),
    ).toEqual({ qrPrepayAbove: 200, requirePrepayment: false });
    expect(legacyOrderingKeysOf({ qrPrepayAbove: null })).toEqual({
      qrPrepayAbove: null,
    });
    expect(legacyOrderingKeysOf({ qrTablePin: true })).toEqual({});
    expect(legacyOrderingKeysOf(null)).toEqual({});
  });

  it('strips them and keeps everything else, without touching the input', () => {
    const stored = {
      selfOrderEnabled: true,
      qrTablePin: true,
      qrPrepayAbove: 0,
      requirePrepayment: true,
      onlineOrdering: { enabled: true },
    };
    expect(withoutLegacyOrderingKeys(stored)).toEqual({
      selfOrderEnabled: true,
      qrTablePin: true,
      onlineOrdering: { enabled: true },
    });
    expect(stored.qrPrepayAbove).toBe(0);
  });
});
