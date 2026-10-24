// The real PaymentService refund flow with the REAL RazorpayService on top of
// a recording Razorpay SDK, so these tests prove how PaymentService classifies
// the errors the legacy platform-refund path produces (BE-RZP-20). Harness as
// in payment-gateway-refund.spec.ts.
const clients: FakeRazorpay[] = [];
interface FakeRazorpay {
  keyId: string;
  payments: { refund: jest.Mock; fetchMultipleRefund: jest.Mock };
}
jest.mock('razorpay', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation((opts: { key_id: string }) => {
    const client: FakeRazorpay = {
      keyId: opts.key_id,
      payments: {
        refund: jest.fn().mockResolvedValue({
          id: `rfnd_${opts.key_id}`,
          status: 'processed',
        }),
        fetchMultipleRefund: jest.fn().mockResolvedValue({ items: [] }),
      },
    };
    clients.push(client);
    return client;
  }),
}));
jest.mock('src/modules/payment-credentials', () => ({
  PaymentCredentialsService: class PaymentCredentialsService {},
}));
jest.mock('src/modules/inventory', () => ({
  RefundRestockService: class RefundRestockService {},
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
jest.mock('./gateways/stripe.gateway', () => ({
  StripeGateway: class StripeGateway {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  generatePaymentNumber: () => `PAY-${Math.random().toString(36).slice(2)}`,
  generateReceiptNumber: () => 'RCPT-TEST',
  AuditLogService: class AuditLogService {},
}));

import {
  Logger,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PaymentService } from './payment.service';
import { RazorpayService } from './razorpay/razorpay.service';
import { CashDrawerService } from 'src/modules/cash-drawer/cash-drawer.service';
import { assignInvoiceNumberInTx } from 'src/modules/tax/utils/invoice-number';
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';

const PLATFORM_ENV = {
  RAZORPAY_KEY_ID: 'rzp_test_platform',
  RAZORPAY_KEY_SECRET: 'platform_key_secret',
};
const LEGACY_ENV = {
  ...PLATFORM_ENV,
  RAZORPAY_LEGACY_PLATFORM_REFUNDS: 'true',
};
const BUSINESS_CRED = {
  provider: 'razorpay',
  enabled: true,
  mode: 'test',
  keyId: 'rzp_test_business',
  secretKey: 'business_key_secret',
  webhookSecret: 'business_webhook_secret',
  source: 'business',
};
const NOT_HERE = () => ({
  statusCode: 400,
  error: {
    code: 'BAD_REQUEST_ERROR',
    description: 'The id provided does not exist',
  },
});

let rkSeq = 0;
const rk = () => `legacy-refund-key-${++rkSeq}`;

const seedOrder = () => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  paymentStatus: 'paid',
  status: 'active',
  balanceDue: 0,
  invoiceNumber: null,
  pricing: { subtotal: 100, taxRate: 0, taxAmount: 0, total: 100 },
});
const rzpPayment = () => ({
  id: 'p-rzp',
  businessId: 'r-1',
  orderId: 'o-1',
  orderNumber: 'ORD-1',
  paymentNumber: 'PAY-RZP',
  amount: 100,
  status: 'completed',
  method: 'upi',
  gateway: 'razorpay',
  gatewayType: 'razorpay',
  gatewayPaymentId: 'pay_old',
});
const stalePending = () => ({
  id: 'ref-x',
  paymentId: 'p-rzp',
  businessId: 'r-1',
  amount: 40,
  reason: '',
  method: 'upi',
  refundedBy: 'mgr-0',
  status: 'pending',
  gateway: 'razorpay',
  idempotencyKey: 'refund:p-rzp:1',
  createdAt: new Date(Date.now() - 3600_000),
  resumeLeaseUntil: new Date(Date.now() - 1000),
});

function setup(opts: {
  env: Record<string, string>;
  credential: Record<string, unknown> | null;
  refunds?: unknown[];
}) {
  clients.length = 0;
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: [seedOrder()],
    restaurants: [{ id: 'r-1', settings: {} }],
    cashDrawerSessions: [],
    payments: [rzpPayment()],
    refunds: (opts.refunds ?? []) as never,
  });
  const razorpay = new RazorpayService(
    { get: (k: string) => opts.env[k] } as never,
    { getCredential: jest.fn().mockResolvedValue(opts.credential) } as never,
  );
  const service = new PaymentService(
    db.client,
    {
      generateInvoiceNumberInTx: (tx: never, id: string) =>
        assignInvoiceNumberInTx(tx, id),
    } as never,
    new CashDrawerService(db.client),
    razorpay as never,
    {} as never,
  );
  // The business client is built lazily on first use; force it so tests can
  // script it before the refund runs.
  const businessClient = async () => {
    if (opts.credential) {
      await (
        razorpay as unknown as {
          getClientForBusiness(id: string): Promise<unknown>;
        }
      ).getClientForBusiness('r-1');
    }
    return clients.find((c) => c.keyId === 'rzp_test_business');
  };
  const platform = () => clients.find((c) => c.keyId === 'rzp_test_platform');
  const refund = () =>
    service.processRefund('r-1', 'p-rzp', 'mgr-1', {
      amount: 40,
      idempotencyKey: rk(),
      refundMethod: 'upi',
    });
  return { db, service, businessClient, platform, refund };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});

describe('PaymentService refunds with the legacy platform path (BE-RZP-20)', () => {
  it('flag off, no keys: the refund fails clearly and the platform account is never touched', async () => {
    const { db, refund } = setup({ env: PLATFORM_ENV, credential: null });
    await expect(refund()).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(db.refunds[0]).toMatchObject({ status: 'failed' });
    expect(clients).toHaveLength(0);
  });

  it('flag on, business has keys, the payment is on the platform: refunded there and completed', async () => {
    const ctx = setup({ env: LEGACY_ENV, credential: BUSINESS_CRED });
    const business = await ctx.businessClient();
    business.payments.fetchMultipleRefund.mockRejectedValue(NOT_HERE());
    business.payments.refund.mockRejectedValue(NOT_HERE());

    const result = await ctx.refund();

    expect(result).toMatchObject({ gatewayRefundId: 'rfnd_rzp_test_platform' });
    expect(ctx.db.refunds[0]).toMatchObject({
      status: 'completed',
      gatewayRefundId: 'rfnd_rzp_test_platform',
    });
    expect(ctx.platform().payments.refund).toHaveBeenCalledTimes(1);
  });

  it('flag on, resume: the platform lookup finds the earlier refund by key, so nothing is created twice', async () => {
    const ctx = setup({
      env: LEGACY_ENV,
      credential: null,
      refunds: [stalePending()],
    });
    ctx.platform().payments.fetchMultipleRefund.mockResolvedValue({
      items: [
        {
          id: 'rfnd_earlier',
          status: 'processed',
          notes: { refund_key: 'refund:p-rzp:1' },
        },
      ],
    });

    await ctx.refund().catch(() => undefined);

    expect(ctx.platform().payments.refund).not.toHaveBeenCalled();
    expect(ctx.db.refunds[0]).toMatchObject({
      status: 'completed',
      gatewayRefundId: 'rfnd_earlier',
    });
  });

  it('a lost platform response (502) after the business account said "not here" keeps the row pending', async () => {
    const ctx = setup({ env: LEGACY_ENV, credential: BUSINESS_CRED });
    const business = await ctx.businessClient();
    business.payments.fetchMultipleRefund.mockRejectedValue(NOT_HERE());
    business.payments.refund.mockRejectedValue(NOT_HERE());
    ctx.platform().payments.refund.mockRejectedValue({ statusCode: 502 });

    const err = await ctx.refund().catch((e) => e);

    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(err.getResponse()).toMatchObject({ code: 'GATEWAY_REFUND_PENDING' });
    expect(ctx.db.refunds[0]).toMatchObject({ status: 'pending' });
  });

  it('flag on, keys removed during a resume, platform does not know the payment: stays pending with the credentials alert', async () => {
    const ctx = setup({
      env: LEGACY_ENV,
      credential: null,
      refunds: [stalePending()],
    });
    ctx.platform().payments.fetchMultipleRefund.mockRejectedValue(NOT_HERE());

    const err = await ctx.refund().catch((e) => e);

    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(ctx.db.refunds[0]).toMatchObject({ status: 'pending' });
    expect(ctx.platform().payments.refund).not.toHaveBeenCalled();
    expect(ctx.db.auditLogs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'payment.refund_unverifiable',
          details: expect.objectContaining({ reason: 'credentials_missing' }),
        }),
      ]),
    );
  });

  it("a real refusal on the business's own account fails with that refusal; the platform is not asked", async () => {
    const ctx = setup({ env: LEGACY_ENV, credential: BUSINESS_CRED });
    const business = await ctx.businessClient();
    business.payments.refund.mockRejectedValue({
      statusCode: 400,
      error: { description: 'The refund amount exceeds the payment' },
    });

    await expect(ctx.refund()).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    expect(ctx.db.refunds[0]).toMatchObject({ status: 'failed' });
    expect(ctx.db.refunds[0].failureReason).toContain('exceeds');
    expect(ctx.platform().payments.refund).not.toHaveBeenCalled();
  });
});
