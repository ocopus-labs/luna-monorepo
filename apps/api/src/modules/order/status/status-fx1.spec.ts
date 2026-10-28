// CH-FX1: the public-cancel self-report read (3) and the spam pause audit (4).
jest.mock('src/lib/qr-abuse', () => ({ recordQrSpamReject: jest.fn() }));
jest.mock('src/lib/crypto', () => ({ openContact: () => ({}) }));

import { recordQrSpamReject } from 'src/lib/qr-abuse';
import { assertPublicCancelAllowed } from './status-public-cancel';
import { recordSpamReject } from './status-spam';

type Row = Record<string, any>;

const waiting = (overrides: Row = {}) =>
  ({
    id: 'o-1',
    businessId: 'r-1',
    orderNumber: 'ORD-1',
    status: 'pending_approval',
    paymentStatus: 'pending',
    timestamps: {},
    updatedAt: new Date('2026-10-20T10:00:00.000Z'),
    ...overrides,
  }) as never;

const publicReq = (status: string) =>
  ({
    businessId: 'r-1',
    orderId: 'o-1',
    publicCancel: true,
    expireUnpaid: null,
    dto: { status },
  }) as never;

function txWith(report: unknown = null) {
  return {
    payment: { findFirst: jest.fn().mockResolvedValue(report) },
    pendingGatewayAttempt: { findFirst: jest.fn().mockResolvedValue(null) },
    auditLog: { create: jest.fn() },
  };
}

const codeOf = (err: any) => err?.getResponse?.()?.code;

describe('CH-FX1: the self-report is read only for a cancel the order allows', () => {
  it.each([
    ['a public change that is not a cancel', 'active', 'pending_approval'],
    ['a cancel of an accepted order', 'cancelled', 'active'],
  ])('%s: refused, no payment query', async (_case, target, current) => {
    const tx = txWith();
    const err = await assertPublicCancelAllowed(
      tx as never,
      publicReq(target),
      waiting({ status: current }),
    ).catch((e) => e);
    expect(codeOf(err)).toBe('ORDER_NOT_CANCELLABLE');
    expect(tx.payment.findFirst).not.toHaveBeenCalled();
  });

  it('a waiting unpaid cancel: one query, allowed with no open report', async () => {
    const tx = txWith();
    await assertPublicCancelAllowed(
      tx as never,
      publicReq('cancelled'),
      waiting(),
    );
    expect(tx.payment.findFirst).toHaveBeenCalledTimes(1);
  });

  it('an open "I paid" report still blocks the cancel', async () => {
    const tx = txWith({ id: 'p-1' });
    const err = await assertPublicCancelAllowed(
      tx as never,
      publicReq('cancelled'),
      waiting(),
    ).catch((e) => e);
    expect(codeOf(err)).toBe('ORDER_NOT_CANCELLABLE');
  });

  it('not a public cancel: nothing read', async () => {
    const tx = txWith();
    await assertPublicCancelAllowed(
      tx as never,
      { ...(publicReq('active') as Row), publicCancel: false } as never,
      waiting(),
    );
    expect(tx.payment.findFirst).not.toHaveBeenCalled();
  });
});

describe('CH-FX1: table.qr_paused is written only with a table', () => {
  const spamStep = (tableId: string | null) =>
    ({
      req: {
        businessId: 'r-1',
        orderId: 'o-1',
        spamReject: true,
        auditUserId: 'u-1',
      },
      existing: waiting({
        orderSource: 'customer_qr',
        tableId,
        qrDeviceHash: 'h',
        customerInfo: null,
      }),
    }) as never;

  beforeEach(() =>
    (recordQrSpamReject as jest.Mock).mockResolvedValue({ paused: true }),
  );

  it('paused on a table: the audit row names the table', async () => {
    const tx = txWith();
    expect(await recordSpamReject(tx as never, spamStep('t-1'))).toBe(true);
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'table.qr_paused',
        resource: 'table',
        resourceId: 't-1',
      }),
    });
  });

  it('no table: nothing paused, no table-scoped audit with a null id', async () => {
    const tx = txWith();
    expect(await recordSpamReject(tx as never, spamStep(null))).toBe(false);
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });
});
