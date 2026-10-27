/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- thrown Nest exceptions are read loosely */
import { Prisma } from '@prisma/client';
import { USER_ROLES } from '@ocopus/domain';
import { chargeOnAccountTx } from './on-account';

/**
 * RX-31: the on-account check runs on the payment's transaction: the
 * customer's row is locked FOR UPDATE before anything about their account is
 * read, so two tills can't spend the same room under the limit; the limit
 * holds to the paisa; STAFF never learn the room left.
 */

type Row = Record<string, unknown>;

function txWith(opts: {
  customer: Row | null;
  invoices?: Row[];
  receipts?: Row[];
}) {
  const log: string[] = [];
  const tx = {
    $queryRaw: jest.fn((q: Prisma.Sql) => {
      const sql = q.sql;
      if (sql.includes('FROM customers') && sql.includes('FOR UPDATE')) {
        log.push('lock:customer');
        return Promise.resolve(opts.customer ? [opts.customer] : []);
      }
      if (sql.includes('WITH ch AS')) {
        log.push('read:invoices');
        return Promise.resolve(opts.invoices ?? []);
      }
      if (sql.includes('FROM customer_receipts')) {
        log.push('read:receipts');
        return Promise.resolve(opts.receipts ?? []);
      }
      // RX-45: no opening balances here.
      if (sql.includes('FROM customer_opening_balances')) {
        return Promise.resolve([]);
      }
      throw new Error(`unexpected SQL: ${sql.slice(0, 60)}`);
    }),
  };
  return {
    tx: tx as unknown as Prisma.TransactionClient,
    log,
    raw: tx.$queryRaw,
  };
}

const customer = (over: Row = {}): Row => ({
  id: 'c-1',
  status: 'active',
  credit_limit: new Prisma.Decimal(5000),
  credit_days: 15,
  ...over,
});

const charge = (amount: number, role: string | null = USER_ROLES.STAFF) => ({
  businessId: 'b-1',
  orderId: 'o-9',
  customerId: 'c-1',
  amount,
  existingDueDate: null,
  timeZone: 'Asia/Kolkata',
  currency: 'INR',
  role,
});

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'ok';
  } catch (e: any) {
    return { code: e?.response?.code, details: e?.response?.details };
  }
};

const owing = (amount: number) => [
  {
    customer_id: 'c-1',
    order_id: 'o-1',
    label: 'INV2627/000001',
    due_date: new Date('2026-10-01T00:00:00Z'),
    first_at: new Date('2026-09-20T06:00:00Z'),
    charged: new Prisma.Decimal(amount),
    refunded: new Prisma.Decimal(0),
    allocated: new Prisma.Decimal(0),
  },
];

describe('RX-31 chargeOnAccountTx', () => {
  it('locks the customer row before reading the account, then fits the limit to the paisa', async () => {
    const { tx, log, raw } = txWith({
      customer: customer(),
      invoices: owing(3000),
      receipts: [
        {
          customer_id: 'c-1',
          received: new Prisma.Decimal(500),
          advances: new Prisma.Decimal(0),
        },
      ],
    });
    // Balance 3000 − 500 = 2500; room 2500 exactly.
    const out = await chargeOnAccountTx(tx, charge(2500));
    expect(log[0]).toBe('lock:customer');
    expect(log.slice(1).sort()).toEqual(['read:invoices', 'read:receipts']);
    expect(out.balanceAfter.toFixed(2)).toBe('5000.00');
    expect(out.dueDate).toBeInstanceOf(Date);
    // Every read is scoped by the business.
    for (const [q] of raw.mock.calls) {
      expect(q.values).toContain('b-1');
    }
    // The account is read in the business currency only.
    const reads = raw.mock.calls
      .map(([q]) => q)
      .filter((q) => !q.sql.includes('FOR UPDATE'));
    for (const q of reads) expect(q.values).toContain('INR');
  });

  it('one paisa over the limit is refused; STAFF get no room figure, a manager does', async () => {
    const run = (role: string) => {
      const { tx } = txWith({ customer: customer(), invoices: owing(3000) });
      return codeOf(chargeOnAccountTx(tx, charge(2000.01, role)));
    };
    expect(await run(USER_ROLES.STAFF)).toEqual({
      code: 'ON_ACCOUNT_LIMIT_EXCEEDED',
      details: {},
    });
    expect(await run(USER_ROLES.MANAGER)).toEqual({
      code: 'ON_ACCOUNT_LIMIT_EXCEEDED',
      details: { available: '2000.00' },
    });
  });

  it('needs a customer, a credit limit and an active customer', async () => {
    const noCustomer = txWith({ customer: customer() });
    expect(
      await codeOf(
        chargeOnAccountTx(noCustomer.tx, { ...charge(10), customerId: null }),
      ),
    ).toMatchObject({ code: 'ON_ACCOUNT_CUSTOMER_REQUIRED' });
    expect(noCustomer.log).toEqual([]);
    for (const c of [
      customer({ credit_limit: null }),
      customer({ credit_limit: new Prisma.Decimal(0) }),
      customer({ status: 'merged' }),
    ]) {
      const { tx } = txWith({ customer: c });
      expect(await codeOf(chargeOnAccountTx(tx, charge(10)))).toMatchObject({
        code: 'ON_ACCOUNT_NOT_ENABLED',
      });
    }
    const gone = txWith({ customer: null });
    expect(await codeOf(chargeOnAccountTx(gone.tx, charge(10)))).toMatchObject({
      code: 'ON_ACCOUNT_CUSTOMER_REQUIRED',
    });
  });

  it('due date = today + credit days, only on the first on-account tender', async () => {
    const first = txWith({ customer: customer({ credit_days: 0 }) });
    const out = await chargeOnAccountTx(first.tx, charge(100));
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
    }).format(new Date());
    expect(out.dueDate?.toISOString().slice(0, 10)).toBe(today);
    const second = txWith({ customer: customer() });
    const again = await chargeOnAccountTx(second.tx, {
      ...charge(100),
      existingDueDate: new Date('2026-11-01T00:00:00Z'),
    });
    expect(again.dueDate).toBeNull();
  });
});
