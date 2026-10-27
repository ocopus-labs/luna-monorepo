/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await -- hand-built prisma/tx mocks are untyped */
import { formatVoucherCode, normalizeVoucherCode } from '@ocopus/domain';
import {
  assertStoredValueTenderShape,
  assertVoucherCovers,
  creditReturnToWalletTx,
  hashVoucherCode,
  withoutVoucherCodes,
  moveWalletTx,
  newVoucherCode,
  redeemVoucherTx,
  restoreVoucherTx,
  restoreWalletTx,
  spendWalletTx,
  voucherHashOf,
  voucherSpendable,
  type VoucherRow,
  type WalletRow,
} from './stored-value-core';

/** A transaction mock: raw locks return the given rows; writes succeed. */
function txWith(opts: {
  wallet?: Partial<WalletRow> | null;
  voucher?: Partial<VoucherRow> | null;
  walletEntries?: unknown[];
  voucherEntries?: unknown[];
  updatedCount?: number;
  customers?: Record<string, { status: string; merged_into_id: string | null }>;
}) {
  const wallet =
    opts.wallet === null
      ? null
      : {
          id: 'w-1',
          customer_id: 'c-1',
          currency: 'INR',
          balance: '500.00',
          ...opts.wallet,
        };
  const voucher =
    opts.voucher === null
      ? null
      : {
          id: 'v-1',
          number: 3,
          currency: 'INR',
          face_value: '1000.00',
          balance: '700.00',
          status: 'active',
          expires_at: null,
          ...opts.voucher,
        };
  const raw: string[] = [];
  const tx = {
    raw,
    $executeRaw: jest.fn(async (q: { strings?: string[] }) => {
      raw.push((q.strings ?? []).join('?'));
      return 1;
    }),
    $queryRaw: jest.fn(
      async (q: { strings?: string[]; values?: unknown[] }) => {
        const sql = (q.strings ?? []).join('?');
        raw.push(sql);
        if (sql.includes('FROM customers')) {
          const row = opts.customers?.[String(q.values?.[1])];
          return row ? [row] : [];
        }
        if (sql.includes('customer_wallets')) return wallet ? [wallet] : [];
        if (sql.includes('gift_vouchers')) return voucher ? [voucher] : [];
        return [];
      },
    ),
    customerWallet: {
      updateMany: jest
        .fn()
        .mockResolvedValue({ count: opts.updatedCount ?? 1 }),
    },
    walletEntry: {
      create: jest.fn().mockResolvedValue({ id: 'we-1' }),
      findMany: jest.fn().mockResolvedValue(opts.walletEntries ?? []),
    },
    giftVoucher: {
      updateMany: jest
        .fn()
        .mockResolvedValue({ count: opts.updatedCount ?? 1 }),
    },
    giftVoucherEntry: {
      create: jest.fn().mockResolvedValue({ id: 've-1' }),
      findMany: jest.fn().mockResolvedValue(opts.voucherEntries ?? []),
    },
  };
  return tx;
}

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return (e as { response?: { code?: string } }).response?.code;
  }
};

describe('RX-48 voucher codes and hashes', () => {
  it('a new code is canonical and its hash is per business, never the code', () => {
    const code = newVoucherCode();
    expect(normalizeVoucherCode(code)).toBe(code);
    const a = hashVoucherCode('biz-a', code);
    const b = hashVoucherCode('biz-b', code);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain(code.toLowerCase());
    // What was typed (dashes, lower case) hashes the same.
    expect(voucherHashOf('biz-a', formatVoucherCode(code).toLowerCase())).toBe(
      a,
    );
  });

  it('a typo is 400 VOUCHER_CODE_INVALID before any lookup', () => {
    expect(() => voucherHashOf('biz-a', 'not a code')).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'VOUCHER_CODE_INVALID' }),
      }),
    );
  });

  it('codes are random (no two alike in a run)', () => {
    const seen = new Set(Array.from({ length: 200 }, () => newVoucherCode()));
    expect(seen.size).toBe(200);
  });
});

describe('RX-48 idempotency fingerprints never hold a plain voucher code', () => {
  it('swaps codes for their salted hash in a payment and an order body', () => {
    const code = newVoucherCode();
    const pay = withoutVoucherCodes('b-1', { amount: 5, voucherCode: code });
    expect(pay.voucherCode).toBe(`h:${hashVoucherCode('b-1', code)}`);
    const order = withoutVoucherCodes('b-1', {
      settle: {
        payments: [
          { method: 'cash', amount: 1 },
          {
            method: 'gift_voucher',
            amount: 2,
            voucherCode: formatVoucherCode(code),
          },
        ],
      },
    });
    expect(JSON.stringify(order)).not.toContain(code.slice(0, 5));
    expect(order.settle.payments[0]).toEqual({ method: 'cash', amount: 1 });
    expect(
      withoutVoucherCodes('b-1', { voucherCode: 'typo' }).voucherCode,
    ).toBe('h:invalid');
    const plain = { amount: 1 };
    expect(withoutVoucherCodes('b-1', plain)).toBe(plain);
  });
});

describe('RX-48 tender shape', () => {
  it('stored value is online only', () => {
    expect(() =>
      assertStoredValueTenderShape({ method: 'store_credit', amount: 10 }, {}),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          code: 'WALLET_OFFLINE_NOT_ALLOWED',
        }),
      }),
    );
    expect(() =>
      assertStoredValueTenderShape(
        { method: 'gift_voucher', amount: 10, voucherCode: 'X' },
        {},
      ),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          code: 'VOUCHER_OFFLINE_NOT_ALLOWED',
        }),
      }),
    );
  });

  it('a voucher names its code; nothing else may; whole paise; no tip, cash or split', () => {
    const shape = (t: Record<string, unknown>) => {
      try {
        assertStoredValueTenderShape(t as never);
        return 'ok';
      } catch (e) {
        return (e as { response: { code: string } }).response.code;
      }
    };
    expect(shape({ method: 'gift_voucher', amount: 10 })).toBe(
      'VOUCHER_TENDER_INVALID',
    );
    expect(shape({ method: 'cash', amount: 10, voucherCode: 'ABC' })).toBe(
      'VOUCHER_TENDER_INVALID',
    );
    expect(shape({ method: 'store_credit', amount: 10.005 })).toBe(
      'WALLET_TENDER_INVALID',
    );
    expect(shape({ method: 'store_credit', amount: 10, tipAmount: 5 })).toBe(
      'WALLET_TENDER_INVALID',
    );
    expect(shape({ method: 'store_credit', amount: 10, split: {} })).toBe(
      'WALLET_TENDER_INVALID',
    );
    expect(
      shape({
        method: 'gift_voucher',
        amount: 10,
        voucherCode: 'X',
        cashReceived: 20,
      }),
    ).toBe('VOUCHER_TENDER_INVALID');
    expect(shape({ method: 'store_credit', amount: 10 })).toBe('ok');
    expect(shape({ method: 'cash', amount: 10, tipAmount: 5 })).toBe('ok');
  });
});

describe('RX-48 wallet money core', () => {
  it('a spend takes the balance down under the lock and records one entry', async () => {
    const tx = txWith({ wallet: { balance: '500.00' } });
    const out = await spendWalletTx(tx as never, {
      businessId: 'b-1',
      customerId: 'c-1',
      paymentId: 'p-1',
      orderId: 'o-1',
      amount: 300,
      currency: 'INR',
      staffId: 'u-1',
    });
    expect(out.balanceAfter).toBe(200);
    expect(tx.raw.some((s) => /FOR UPDATE/.test(s))).toBe(true);
    // The lock is scoped by business.
    expect(tx.$queryRaw.mock.calls[0][0].values).toEqual(['b-1', 'c-1']);
    expect(tx.customerWallet.updateMany).toHaveBeenCalledWith({
      where: { id: 'w-1', businessId: 'b-1', balance: { gte: 300 } },
      data: { balance: '200.00' },
    });
    expect(tx.walletEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          businessId: 'b-1',
          kind: 'spend',
          amount: '-300.00',
          balanceAfter: '200.00',
          paymentId: 'p-1',
          orderId: 'o-1',
          customerId: 'c-1',
        }),
      }),
    );
  });

  it('never below zero: more than the balance, no wallet, or a lost race is WALLET_INSUFFICIENT', async () => {
    const spend = (tx: ReturnType<typeof txWith>, amount: number) =>
      spendWalletTx(tx as never, {
        businessId: 'b-1',
        customerId: 'c-1',
        paymentId: 'p-1',
        orderId: 'o-1',
        amount,
        currency: 'INR',
      });
    const over = txWith({ wallet: { balance: '100.00' } });
    expect(await codeOf(spend(over, 100.01))).toBe('WALLET_INSUFFICIENT');
    expect(over.walletEntry.create).not.toHaveBeenCalled();
    expect(await codeOf(spend(txWith({ wallet: null }), 1))).toBe(
      'WALLET_INSUFFICIENT',
    );
    // The conditional update found the balance already spent.
    const raced = txWith({ wallet: { balance: '100.00' }, updatedCount: 0 });
    expect(await codeOf(spend(raced, 50))).toBe('WALLET_INSUFFICIENT');
    expect(raced.walletEntry.create).not.toHaveBeenCalled();
    // Exactly the balance is fine.
    expect(
      await codeOf(spend(txWith({ wallet: { balance: '100.00' } }), 100)),
    ).toBe('ok');
  });

  it('needs a customer on the bill and the wallet currency', async () => {
    const base = {
      businessId: 'b-1',
      paymentId: 'p-1',
      orderId: 'o-1',
      amount: 10,
      currency: 'INR',
    };
    expect(
      await codeOf(
        spendWalletTx(txWith({}) as never, { ...base, customerId: null }),
      ),
    ).toBe('WALLET_CUSTOMER_REQUIRED');
    expect(
      await codeOf(
        spendWalletTx(txWith({ wallet: { currency: 'USD' } }) as never, {
          ...base,
          customerId: 'c-1',
        }),
      ),
    ).toBe('WALLET_CURRENCY_MISMATCH');
  });

  it('a refund back never gives more than the payment spent less earlier refunds', async () => {
    const entries = [
      { kind: 'spend', amount: '-300.00', customerId: 'c-1' },
      { kind: 'refund', amount: '200.00', customerId: 'c-1' },
    ];
    const tx = txWith({
      wallet: { balance: '200.00' },
      walletEntries: entries,
    });
    expect(
      await codeOf(
        restoreWalletTx(tx as never, {
          businessId: 'b-1',
          paymentId: 'p-1',
          refundId: 'r-2',
          orderId: 'o-1',
          amount: 100.01,
        }),
      ),
    ).toBe('WALLET_INSUFFICIENT');
    const ok = await restoreWalletTx(tx as never, {
      businessId: 'b-1',
      paymentId: 'p-1',
      refundId: 'r-2',
      orderId: 'o-1',
      amount: 100,
    });
    expect(ok.balanceAfter).toBe(300);
    expect(tx.walletEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: 'refund',
          amount: '100.00',
          refundId: 'r-2',
        }),
      }),
    );
    // A payment that spent no store credit has nothing to give back.
    expect(
      await codeOf(
        restoreWalletTx(txWith({ walletEntries: [] }) as never, {
          businessId: 'b-1',
          paymentId: 'p-9',
          refundId: 'r-9',
          orderId: 'o-1',
          amount: 1,
        }),
      ),
    ).toBe('WALLET_NOT_FOUND');
  });

  it('a refund of a merged-away customer’s spend lands on the customer they were merged into', async () => {
    const tx = txWith({
      wallet: { balance: '0.00', customer_id: 'c-s' },
      walletEntries: [
        {
          kind: 'spend',
          amount: '-300.00',
          customerId: 'c-d',
          currency: 'INR',
        },
      ],
      customers: {
        'c-d': { status: 'merged', merged_into_id: 'c-s' },
        'c-s': { status: 'active', merged_into_id: null },
      },
    });
    await restoreWalletTx(tx as never, {
      businessId: 'b-1',
      paymentId: 'p-1',
      refundId: 'r-1',
      orderId: 'o-1',
      amount: 300,
    });
    const lock = tx.$queryRaw.mock.calls.find((c) =>
      (c[0].strings ?? []).join('?').includes('customer_wallets'),
    )![0];
    expect(lock.values).toEqual(['b-1', 'c-s']);
  });

  it('a return to the wallet opens it (insert on conflict) and credits it', async () => {
    const tx = txWith({ wallet: { balance: '0.00' } });
    const out = await creditReturnToWalletTx(tx as never, {
      businessId: 'b-1',
      customerId: 'c-1',
      returnId: 'ret-1',
      orderId: 'o-1',
      amount: 1050,
      currency: 'INR',
    });
    expect(out.balanceAfter).toBe(1050);
    expect(tx.raw.some((s) => /ON CONFLICT/.test(s))).toBe(true);
    expect(tx.walletEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: 'return_credit',
          returnId: 'ret-1',
        }),
      }),
    );
  });

  it('moveWalletTx keeps the in-memory row current for a second move', async () => {
    const tx = txWith({ wallet: { balance: '100.00' } });
    const wallet = {
      id: 'w-1',
      customer_id: 'c-1',
      currency: 'INR',
      balance: '100.00',
    };
    await moveWalletTx(tx as never, {
      businessId: 'b-1',
      wallet,
      amount: -60,
      kind: 'merge_out',
    });
    expect(wallet.balance).toBe(40);
    expect(
      await codeOf(
        moveWalletTx(tx as never, {
          businessId: 'b-1',
          wallet,
          amount: -41,
          kind: 'merge_out',
        }),
      ),
    ).toBe('WALLET_INSUFFICIENT');
  });
});

describe('RX-48 voucher money core', () => {
  const now = new Date('2026-10-27T10:00:00Z');
  const v = (o: Partial<VoucherRow> = {}): VoucherRow => ({
    id: 'v-1',
    number: 3,
    currency: 'INR',
    face_value: '1000.00',
    balance: '700.00',
    status: 'active',
    expires_at: null,
    ...o,
  });

  it('assertVoucherCovers: expired, closed, currency, balance', () => {
    const covers = (row: VoucherRow, amount = 100, currency = 'INR') => {
      try {
        assertVoucherCovers(row, { amount, currency, now });
        return 'ok';
      } catch (e) {
        return (e as { response: { code: string } }).response.code;
      }
    };
    expect(covers(v())).toBe('ok');
    expect(covers(v(), 700)).toBe('ok');
    expect(covers(v(), 700.01)).toBe('VOUCHER_INSUFFICIENT');
    expect(covers(v({ expires_at: new Date('2026-10-27T09:59:59Z') }))).toBe(
      'VOUCHER_EXPIRED',
    );
    expect(covers(v({ expires_at: now }))).toBe('VOUCHER_EXPIRED');
    expect(covers(v({ expires_at: new Date('2026-10-28T00:00:00Z') }))).toBe(
      'ok',
    );
    expect(covers(v({ status: 'expired', balance: '0.00' }))).toBe(
      'VOUCHER_EXPIRED',
    );
    expect(covers(v({ status: 'voided', balance: '0.00' }))).toBe(
      'VOUCHER_NOT_ACTIVE',
    );
    expect(covers(v({ status: 'replaced', balance: '0.00' }))).toBe(
      'VOUCHER_NOT_ACTIVE',
    );
    expect(covers(v(), 10, 'USD')).toBe('VOUCHER_CURRENCY_MISMATCH');
  });

  it('voucherSpendable', () => {
    expect(voucherSpendable(v(), now)).toBe(true);
    expect(voucherSpendable(v({ balance: '0.00' }), now)).toBe(false);
    expect(
      voucherSpendable(
        v({ expires_at: new Date('2026-10-01T00:00:00Z') }),
        now,
      ),
    ).toBe(false);
  });

  it('a partial redemption locks by the code hash in this business and records one entry', async () => {
    const code = newVoucherCode();
    const tx = txWith({ voucher: { balance: '700.00' } });
    const out = await redeemVoucherTx(tx as never, {
      businessId: 'b-1',
      voucherCode: formatVoucherCode(code),
      paymentId: 'p-1',
      orderId: 'o-1',
      amount: 250,
      currency: 'INR',
      now,
    });
    expect(out).toEqual({ voucherId: 'v-1', number: 3, balanceAfter: 450 });
    const lock = tx.$queryRaw.mock.calls[0][0];
    expect(lock.values).toEqual(['b-1', hashVoucherCode('b-1', code)]);
    expect(tx.giftVoucher.updateMany).toHaveBeenCalledWith({
      where: { id: 'v-1', businessId: 'b-1', balance: { gte: 250 } },
      data: { balance: '450.00' },
    });
    expect(tx.giftVoucherEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: 'redeem',
          amount: '-250.00',
          balanceAfter: '450.00',
          paymentId: 'p-1',
        }),
      }),
    );
  });

  it('an unknown code is VOUCHER_NOT_FOUND; a lost race is VOUCHER_INSUFFICIENT', async () => {
    const code = newVoucherCode();
    const args = {
      businessId: 'b-1',
      voucherCode: code,
      paymentId: 'p-1',
      orderId: 'o-1',
      amount: 100,
      currency: 'INR',
      now,
    };
    expect(
      await codeOf(redeemVoucherTx(txWith({ voucher: null }) as never, args)),
    ).toBe('VOUCHER_NOT_FOUND');
    const raced = txWith({ updatedCount: 0 });
    expect(await codeOf(redeemVoucherTx(raced as never, args))).toBe(
      'VOUCHER_INSUFFICIENT',
    );
    expect(raced.giftVoucherEntry.create).not.toHaveBeenCalled();
  });

  it('a refund goes back onto an open voucher only, capped at what the payment took', async () => {
    const entries = [{ kind: 'redeem', amount: '-300.00', voucherId: 'v-1' }];
    const args = {
      businessId: 'b-1',
      paymentId: 'p-1',
      refundId: 'r-1',
      orderId: 'o-1',
    };
    expect(
      await codeOf(
        restoreVoucherTx(
          txWith({
            voucherEntries: entries,
            voucher: { balance: '400.00' },
          }) as never,
          { ...args, amount: 300.01 },
        ),
      ),
    ).toBe('VOUCHER_INSUFFICIENT');
    expect(
      await codeOf(
        restoreVoucherTx(
          txWith({
            voucherEntries: entries,
            voucher: { status: 'expired', balance: '0.00' },
          }) as never,
          { ...args, amount: 100 },
        ),
      ),
    ).toBe('VOUCHER_NOT_ACTIVE');
    // Past its expiry, not swept yet: refused too (the sweep would forfeit it).
    expect(
      await codeOf(
        restoreVoucherTx(
          txWith({
            voucherEntries: entries,
            voucher: {
              balance: '400.00',
              expires_at: new Date('2026-10-27T09:00:00Z'),
            },
          }) as never,
          { ...args, amount: 100, now },
        ),
      ),
    ).toBe('VOUCHER_NOT_ACTIVE');
    const tx = txWith({
      voucherEntries: entries,
      voucher: { balance: '400.00' },
    });
    const out = await restoreVoucherTx(tx as never, { ...args, amount: 300 });
    expect(out.balanceAfter).toBe(700);
    // Never above the face value (the CHECK's twin in code).
    expect(
      await codeOf(
        restoreVoucherTx(
          txWith({
            voucherEntries: entries,
            voucher: { balance: '900.00' },
          }) as never,
          { ...args, amount: 200 },
        ),
      ),
    ).toBe('VOUCHER_INSUFFICIENT');
  });
});
