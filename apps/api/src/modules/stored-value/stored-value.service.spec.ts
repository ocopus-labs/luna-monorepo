/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await -- hand-built prisma/tx mocks are untyped */
import { normalizeVoucherCode } from '@ocopus/domain';
import { hashVoucherCode } from 'src/lib/stored-value';
import { StoredValueService } from './stored-value.service';

const BIZ = 'biz-1';
const STAFF = { userId: 'u-staff', role: 'staff' };
const MANAGER = { userId: 'u-mgr', role: 'manager' };

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return (e as { response?: { code?: string } }).response?.code ?? String(e);
  }
};

/**
 * A Prisma mock: `$transaction(cb)` runs cb with the same object; raw locks
 * answer from `world`; writes are recorded.
 */
function makeService(world: {
  voucher?: Record<string, unknown> | null;
  drawerOpen?: boolean;
  issuedBy?: string;
  issuedAt?: Date;
  tz?: string;
  customerStatus?: string;
}) {
  const voucherRow =
    world.voucher === null
      ? null
      : {
          id: 'v-1',
          number: 4,
          currency: 'INR',
          face_value: '500.00',
          balance: '500.00',
          status: 'active',
          expires_at: null,
          ...world.voucher,
        };
  const created: Array<Record<string, unknown>> = [];
  const prisma: Record<string, unknown> = {
    business: {
      findUnique: jest.fn().mockResolvedValue({
        currency: 'INR',
        timezone: world.tz ?? 'Asia/Kolkata',
      }),
    },
    customer: {
      findFirst: jest.fn().mockResolvedValue({ id: 'c-1', status: 'active' }),
    },
    customerWallet: {
      findFirst: jest.fn().mockResolvedValue({ currency: 'INR', balance: '0' }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    walletEntry: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'we-1' }),
    },
    giftVoucher: {
      findFirst: jest.fn(async (args: { where: Record<string, unknown> }) => {
        if (args.where.idempotencyKey) return null;
        if ('issuedBy' in ((args as { select?: object }).select ?? {}))
          return {
            issuedBy: world.issuedBy ?? 'u-staff',
            issuedAt: world.issuedAt ?? new Date(),
          };
        return {
          id: 'v-new',
          number: 5,
          currency: 'INR',
          faceValue: '500.00',
          balance: '500.00',
          status: 'active',
          expiresAt: null,
          method: 'cash',
          issuedAt: new Date(),
          issuedBy: 'u-staff',
          replacedFromId: null,
          closedAt: null,
          closedAmount: null,
          voidSettlement: null,
        };
      }),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(async (args: { data: Record<string, unknown> }) => {
        created.push(args.data);
        return { id: args.data.id };
      }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    giftVoucherEntry: { create: jest.fn().mockResolvedValue({ id: 've-1' }) },
    accountingOutbox: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn(async (q: { strings?: string[] }) => {
      const sql = (Array.isArray(q) ? (q as string[]) : (q.strings ?? [])).join(
        '?',
      );
      if (sql.includes('cash_drawer_sessions'))
        return world.drawerOpen ? [{ id: 'd-1' }] : [];
      if (sql.includes('max("number")')) return [{ next: 5 }];
      if (sql.includes('"customers"'))
        return [{ status: world.customerStatus ?? 'active' }];
      if (sql.includes('customer_wallets'))
        return [
          { id: 'w-1', customer_id: 'c-1', currency: 'INR', balance: '0' },
        ];
      if (sql.includes('gift_vouchers')) return voucherRow ? [voucherRow] : [];
      return [];
    }),
  };
  prisma.$transaction = jest.fn((cb: (tx: unknown) => unknown) => cb(prisma));
  const drawers = {
    recordTransaction: jest.fn().mockResolvedValue(world.drawerOpen ?? false),
  };
  return {
    service: new StoredValueService(prisma as never, drawers as never),
    prisma: prisma as Record<string, any>,
    drawers,
    created,
  };
}

describe('StoredValueService (RX-48)', () => {
  it('a cash top-up needs an open drawer; nothing is written without one', async () => {
    const { service, prisma } = makeService({ drawerOpen: false });
    expect(
      await codeOf(
        service.topUp(
          BIZ,
          'c-1',
          { amount: 100, method: 'cash', idempotencyKey: 'k-12345678' },
          STAFF,
        ),
      ),
    ).toBe('WALLET_DRAWER_CLOSED');
    expect(prisma.accountingOutbox.createMany).not.toHaveBeenCalled();
  });

  it('a top-up writes the entry, the drawer receipt, the outbox row and an id-only audit row', async () => {
    const { service, prisma, drawers } = makeService({ drawerOpen: true });
    prisma.walletEntry.findFirst.mockResolvedValueOnce(null).mockResolvedValue({
      id: 'we-1',
      kind: 'top_up',
      amount: '100.00',
      balanceAfter: '100.00',
      method: 'cash',
      orderId: null,
      returnId: null,
      createdAt: new Date(),
      customerId: 'c-1',
    });
    await service.topUp(
      BIZ,
      'c-1',
      { amount: 100, method: 'cash', idempotencyKey: 'k-12345678' },
      STAFF,
    );
    expect(drawers.recordTransaction).toHaveBeenCalledWith(
      BIZ,
      expect.objectContaining({ type: 'receipt', amount: 100 }),
      prisma,
    );
    expect(prisma.accountingOutbox.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ businessId: BIZ, docType: 'wallet_entry' }),
      ],
      skipDuplicates: true,
    });
    const audit = prisma.auditLog.create.mock.calls[0][0].data;
    expect(audit).toMatchObject({ action: 'wallet.top_up', businessId: BIZ });
    expect(Object.keys(audit.details)).toEqual(
      expect.arrayContaining(['customerId', 'amount', 'method']),
    );
  });

  it('issuing returns the code once and stores only its salted hash', async () => {
    const { service, created, prisma } = makeService({ drawerOpen: true });
    const out = await service.issueVoucher(
      BIZ,
      { amount: 500, method: 'upi', idempotencyKey: 'k-voucher-1' },
      STAFF,
    );
    const code = normalizeVoucherCode(out.code);
    expect(code).toHaveLength(15);
    expect(created[0].codeHash).toBe(hashVoucherCode(BIZ, code));
    expect(JSON.stringify(created[0])).not.toContain(code);
    // The audit row never carries the code.
    expect(JSON.stringify(prisma.auditLog.create.mock.calls)).not.toContain(
      code,
    );
    // A per-business number under an advisory lock.
    expect(prisma.$executeRaw).toHaveBeenCalled();
  });

  it('an expiry date is the end of that day in the business time zone', async () => {
    const { service, created } = makeService({ tz: 'Asia/Kolkata' });
    const day = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
    }).format(new Date(Date.now() + 10 * 86_400_000));
    await service.issueVoucher(
      BIZ,
      {
        amount: 500,
        method: 'upi',
        expiresOn: day,
        idempotencyKey: 'k-voucher-2',
      },
      STAFF,
    );
    const next = new Date(`${day}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    // Midnight IST of the next day = 18:30 UTC of the day.
    expect((created[0].expiresAt as Date).toISOString()).toBe(
      `${day}T18:30:00.000Z`,
    );
    expect(
      await codeOf(
        service.issueVoucher(
          BIZ,
          {
            amount: 500,
            method: 'upi',
            expiresOn: '2099-01-01',
            idempotencyKey: 'k-voucher-3',
          },
          STAFF,
        ),
      ),
    ).toBe('VOUCHER_ISSUE_INVALID');
    expect(
      await codeOf(
        service.issueVoucher(
          BIZ,
          {
            amount: 500,
            method: 'upi',
            expiresOn: '2026-02-30',
            idempotencyKey: 'k-voucher-4',
          },
          STAFF,
        ),
      ),
    ).toBe('VOUCHER_ISSUE_INVALID');
  });

  it('only a manager voids; a void needs a reason', async () => {
    const { service } = makeService({});
    expect(
      await codeOf(
        service.voidVoucher(
          BIZ,
          'v-1',
          { settlement: 'forfeit', reason: 'Stolen card' },
          STAFF,
        ),
      ),
    ).toBe('ROLE_REQUIRED');
    expect(
      await codeOf(
        service.voidVoucher(
          BIZ,
          'v-1',
          { settlement: 'forfeit', reason: '  ' },
          MANAGER,
        ),
      ),
    ).toBe('VOUCHER_VOID_INVALID');
  });

  it('a void of a closed voucher is VOUCHER_NOT_ACTIVE; a cash void with no drawer is refused', async () => {
    const closed = makeService({
      voucher: { status: 'expired', balance: '0.00' },
    });
    expect(
      await codeOf(
        closed.service.voidVoucher(
          BIZ,
          'v-1',
          { settlement: 'forfeit', reason: 'Clean up' },
          MANAGER,
        ),
      ),
    ).toBe('VOUCHER_NOT_ACTIVE');
    const noDrawer = makeService({ drawerOpen: false });
    expect(
      await codeOf(
        noDrawer.service.voidVoucher(
          BIZ,
          'v-1',
          { settlement: 'cash', reason: 'Changed mind' },
          MANAGER,
        ),
      ),
    ).toBe('VOUCHER_VOID_INVALID');
  });

  it('replace is MANAGER+ only (a cashier could kill a code they just handed over)', async () => {
    const fresh = makeService({ issuedBy: 'u-staff', issuedAt: new Date() });
    expect(
      await codeOf(
        fresh.service.replaceVoucher(
          BIZ,
          'v-1',
          { reason: 'Print failed' },
          STAFF,
        ),
      ),
    ).toBe('ROLE_REQUIRED');
    const spent = makeService({ voucher: { balance: '200.00' } });
    expect(
      await codeOf(
        spent.service.replaceVoucher(
          BIZ,
          'v-1',
          { reason: 'Lost it' },
          MANAGER,
        ),
      ),
    ).toBe('ok');
  });

  it('a top-up of a customer merged meanwhile is refused inside the transaction', async () => {
    const { service, prisma } = makeService({
      drawerOpen: true,
      customerStatus: 'merged',
    });
    expect(
      await codeOf(
        service.topUp(
          BIZ,
          'c-1',
          { amount: 100, method: 'upi', idempotencyKey: 'k-merged-1' },
          STAFF,
        ),
      ),
    ).toBe('WALLET_TOP_UP_INVALID');
    expect(prisma.walletEntry.create).not.toHaveBeenCalled();
  });

  it('the expiry sweep keeps going past a voucher that fails', async () => {
    const { service, prisma } = makeService({});
    prisma.giftVoucher.findMany.mockResolvedValue([
      { id: 'v-bad', businessId: BIZ },
      { id: 'v-ok', businessId: BIZ },
    ]);
    const calls: string[] = [];
    jest
      .spyOn(service, 'expireOne')
      .mockImplementation(async (_b: string, id: string) => {
        calls.push(id);
        if (id === 'v-bad') throw new Error('CHECK violation');
        return true;
      });
    expect(await service.expireDue(new Date())).toBe(1);
    expect(calls).toEqual(['v-bad', 'v-ok']);
  });

  it('the expiry sweep closes a due voucher once', async () => {
    const past = new Date(Date.now() - 60_000);
    const { service, prisma } = makeService({ voucher: { expires_at: past } });
    expect(await service.expireOne(BIZ, 'v-1')).toBe(true);
    expect(prisma.giftVoucher.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'expired',
          closedAmount: '500.00',
          closedAt: past,
        }),
      }),
    );
    const future = makeService({
      voucher: { expires_at: new Date(Date.now() + 60_000) },
    });
    expect(await future.service.expireOne(BIZ, 'v-1')).toBe(false);
  });
});
