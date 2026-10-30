/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- hand-built prisma/tx mocks are untyped */
jest.mock('src/modules/prisma', () => ({ PrismaService: class {} }));
jest.mock('src/modules/cash-drawer', () => ({ CashDrawerService: class {} }));
jest.mock('src/modules/mail', () => ({ MailService: class {} }));

import { Prisma } from '@prisma/client';
import { USER_ROLES } from '@ocopus/domain';
import { loadReceiptTotals, loadReceivableInvoices } from 'src/lib/receivables';
import { receiptReleaseOf } from './receipt-void';
import { ReceivablesService } from './receivables.service';
import { receiptMethodMix } from './receipt-list-query';
import { customerReceiptPdfDoc } from './customer-receipt-pdf';

/**
 * RX-31b, on hand-built mocks (the money path's mandatory unit tests):
 *  - void: the lock order (customer → receipt → opening row → drawer), the
 *    opening balance's `paid` given back from the stored allocations only,
 *    drawer cash taken back out of the same open session, the row marked
 *    voided (who/when/why), outbox `customer_receipt` v2, an audit row with
 *    ids and amounts (never the reason);
 *  - refusals with nothing written: blank reason, the accountant or STAFF,
 *    already voided (409), a closed drawer session (409);
 *  - two voids at once: the receipt's row lock serialises them, one wins,
 *    the other is a 409 and nothing is released twice;
 *  - a voided receipt has no advance to apply; an advance (no allocation)
 *    applies later oldest due first;
 *  - backdating: a past date in an open period is kept, a future date and
 *    drawer cash on another day are refused;
 *  - reads skip a voided receipt (allocations, totals); the projection's
 *    own spec covers the books (`receipt-projection.spec.ts`).
 */

const B = 'b-1';
const C = 'c-1';
const R = '00000000-0000-4000-8000-000000000001';
const MGR = { userId: 'u-mgr', role: USER_ROLES.MANAGER };

const sqlOf = (q: any): string =>
  Array.isArray(q) ? q.join('?') : (q?.sql ?? q?.strings?.join('?') ?? '');

interface ReceiptState {
  number: number;
  customer_id: string;
  amount: Prisma.Decimal;
  allocated_amount: Prisma.Decimal;
  received_into: string | null;
  drawer_session_id: string | null;
  voided_at: Date | null;
  voidedBy?: string | null;
  voidReason?: string | null;
}

/** The customer's one open bill, as the receivables read returns it. */
const oldInvoice = () => ({
  customer_id: C,
  order_id: 'o-old',
  label: 'INV2627/000001',
  due_date: new Date('2026-10-01T00:00:00Z'),
  first_at: new Date('2026-09-20T06:00:00Z'),
  charged: new Prisma.Decimal(1000),
  refunded: new Prisma.Decimal(0),
  allocated: new Prisma.Decimal(0),
});

function setup(
  opts: {
    receipt?: Partial<ReceiptState>;
    allocations?: Array<{
      target: string;
      orderId: string | null;
      amount: string;
    }>;
    openDrawer?: string | null;
    openingPaid?: number;
  } = {},
) {
  const log: string[] = [];
  const state: ReceiptState = {
    number: 3,
    customer_id: C,
    amount: new Prisma.Decimal(1500),
    allocated_amount: new Prisma.Decimal(1500),
    received_into: null,
    drawer_session_id: null,
    voided_at: null,
    ...opts.receipt,
  };
  const allocations = opts.allocations ?? [
    { target: 'opening', orderId: null, amount: '400.00' },
    { target: 'invoice', orderId: 'o-old', amount: '1000.00' },
    { target: 'invoice', orderId: 'o-new', amount: '100.00' },
  ];
  let openingPaid = opts.openingPaid ?? 400;
  const outbox: any[] = [];
  const audits: any[] = [];
  const marks: any[] = [];
  const releaseOpening = (values: any[]) => {
    log.push('opening:release');
    const x = Number(values[0]);
    if (openingPaid < x) return 0;
    openingPaid -= x;
    return 1;
  };
  /** Raw statements by a fragment of their SQL, first match wins. */
  const handlers: Array<
    [(sql: string) => boolean, (q: any, values: any[]) => unknown]
  > = [
    [
      (sql) => sql.includes('FROM customers') && sql.includes('FOR UPDATE'),
      () => {
        log.push('lock:customer');
        return [
          { id: C, status: 'active', credit_limit: null, credit_days: 0 },
        ];
      },
    ],
    [
      (sql) =>
        sql.includes('FROM "customer_receipts"') && sql.includes('FOR UPDATE'),
      () => {
        log.push('lock:receipt');
        return [{ ...state }];
      },
    ],
    [
      (sql) => sql.includes('cash_drawer_sessions'),
      () => {
        log.push('lock:drawer');
        return opts.openDrawer === null
          ? []
          : [{ id: opts.openDrawer ?? 'd-open' }];
      },
    ],
    [
      (sql) => sql.includes('UPDATE "customer_opening_balances"'),
      (_q, values) => releaseOpening(values),
    ],
    [
      (sql) => sql.includes('WITH ch AS'),
      () => {
        log.push('read:invoices');
        return [oldInvoice()];
      },
    ],
    [(sql) => sql.includes('FROM customer_opening_balances'), () => []],
    [
      (sql) => sql.includes('INSERT INTO accounting_outbox'),
      (q) => {
        const v = q.values as unknown[];
        outbox.push({ docType: v[1], docIds: v[2] });
        return 1;
      },
    ],
    [
      (sql) => sql.includes('UPDATE "customer_receipts"'),
      () => {
        log.push('receipt:allocated');
        return 1;
      },
    ],
  ];
  const raw = (q: any, ...values: any[]) => {
    const sql = sqlOf(q);
    const hit = handlers.find(([matches]) => matches(sql));
    return Promise.resolve(hit ? hit[1](q, values) : []);
  };
  const tx: any = {
    $queryRaw: jest.fn(raw),
    $executeRaw: jest.fn(raw),
    customerReceiptAllocation: {
      findMany: jest.fn(() => {
        log.push('read:allocations');
        return Promise.resolve(allocations);
      }),
      findFirst: jest.fn().mockResolvedValue(null),
      createMany: jest.fn(({ data }: any) => {
        log.push(`allocate:${data.length}`);
        return Promise.resolve({ count: data.length });
      }),
    },
    customerReceipt: {
      updateMany: jest.fn(({ where, data }: any) => {
        log.push('receipt:void');
        if (where.voidedAt === null && state.voided_at) {
          return Promise.resolve({ count: 0 });
        }
        marks.push(data);
        state.voided_at = data.voidedAt;
        state.voidedBy = data.voidedBy;
        state.voidReason = data.voidReason;
        return Promise.resolve({ count: 1 });
      }),
    },
    accountingOutbox: {
      createMany: jest.fn(({ data }: any) => {
        outbox.push(...data);
        return Promise.resolve({ count: 1 });
      }),
    },
    auditLog: {
      create: jest.fn(({ data }: any) => {
        audits.push(data);
        return Promise.resolve({});
      }),
    },
  };
  // The receipt's row lock: one transaction at a time.
  let chain: Promise<unknown> = Promise.resolve();
  const prisma: any = {
    business: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ timezone: 'Asia/Kolkata', currency: 'INR' }),
    },
    customer: { findFirst: jest.fn().mockResolvedValue({ id: C }) },
    user: {
      findMany: jest.fn().mockResolvedValue([{ id: 'u-mgr', name: 'Meera' }]),
    },
    customerReceipt: {
      findFirst: jest.fn(({ select }: any) =>
        Promise.resolve(
          select
            ? { id: R, customerId: C }
            : {
                id: R,
                number: state.number,
                customerId: C,
                customer: { id: C, name: 'Kavya Stores' },
                receivedOn: new Date('2026-10-10T00:00:00Z'),
                method: 'cash',
                receivedInto: state.received_into,
                reference: null,
                amount: state.amount,
                allocatedAmount: state.allocated_amount,
                currency: 'INR',
                note: null,
                allocations: allocations.map((a, i) => ({
                  id: `a-${i}`,
                  orderId: a.orderId,
                  amount: new Prisma.Decimal(a.amount),
                  createdAt: new Date('2026-10-10T06:00:00Z'),
                  order: a.orderId
                    ? { invoiceNumber: a.orderId, orderNumber: a.orderId }
                    : null,
                })),
                createdAt: new Date('2026-10-10T06:00:00Z'),
                voidedAt: state.voided_at,
                voidedBy: state.voidedBy ?? null,
                voidReason: state.voidReason ?? null,
              },
        ),
      ),
    },
    $transaction: jest.fn((cb: any) => {
      const run = chain.then(() => cb(tx));
      chain = run.catch(() => undefined);
      return run;
    }),
  };
  const drawers = { recordTransaction: jest.fn().mockResolvedValue(true) };
  const service = new ReceivablesService(
    prisma,
    drawers as never,
    {} as never,
    {} as never,
  );
  return {
    service,
    prisma,
    tx,
    log,
    outbox,
    audits,
    marks,
    drawers,
    state,
    openingPaid: () => openingPaid,
  };
}

describe('RX-31b void a customer receipt', () => {
  it('locks customer → receipt → (opening) → drawer; gives back exactly what its allocations put there; marks it; outbox re-armed; audit ids only', async () => {
    const env = setup({
      receipt: { received_into: 'cash_drawer', drawer_session_id: 'd-open' },
    });
    const { receipt } = await env.service.voidReceipt(
      B,
      R,
      '  Entered against the wrong customer  ',
      MGR,
    );
    expect(env.log).toEqual([
      'lock:customer',
      'lock:receipt',
      'read:allocations',
      'opening:release',
      'lock:drawer',
      'receipt:void',
    ]);
    // The opening balance's paid share went back (400 of 400).
    expect(env.openingPaid()).toBe(0);
    // Drawer cash leaves the same open session as a payout.
    expect(env.drawers.recordTransaction).toHaveBeenCalledWith(
      B,
      expect.objectContaining({
        type: 'payout',
        amount: 1500,
        customerReceiptId: R,
        performedBy: 'u-mgr',
      }),
      env.tx,
    );
    expect(env.marks[0]).toMatchObject({
      voidedBy: 'u-mgr',
      voidReason: 'Entered against the wrong customer',
    });
    expect(env.marks[0].voidedAt).toBeInstanceOf(Date);
    // Lane E: the receipt's outbox row is re-armed (one statement).
    expect(env.outbox).toEqual([{ docType: 'customer_receipt', docIds: [R] }]);
    expect(env.audits).toHaveLength(1);
    expect(env.audits[0]).toMatchObject({
      businessId: B,
      action: 'customer_receipt.void',
      resourceId: R,
      details: {
        receiptNumber: 'CR-0003',
        customerId: C,
        amount: '1500.00',
        released: '1500.00',
        invoices: 2,
        opening: '400.00',
        drawerSessionId: 'd-open',
      },
    });
    expect(JSON.stringify(env.audits)).not.toContain('wrong customer');
    // The view: voided, no advance, who/when/why; allocations as history.
    expect(receipt).toMatchObject({
      status: 'voided',
      unallocatedAmount: '0.00',
      voidedByName: 'Meera',
      voidReason: 'Entered against the wrong customer',
    });
    expect(receipt.allocations).toHaveLength(3);
  });

  it('a receipt into cash in hand or by UPI moves no drawer; no opening share = no opening write', async () => {
    const env = setup({
      allocations: [{ target: 'invoice', orderId: 'o-old', amount: '1500.00' }],
    });
    await env.service.voidReceipt(B, R, 'Duplicate entry', MGR);
    expect(env.log).not.toContain('lock:drawer');
    expect(env.log).not.toContain('opening:release');
    expect(env.drawers.recordTransaction).not.toHaveBeenCalled();
    expect(env.audits[0].details).not.toHaveProperty('drawerSessionId');
  });

  it('scrubs contact details out of the reason before it is stored', async () => {
    const env = setup();
    await env.service.voidReceipt(
      B,
      R,
      'Customer called from 9876543210, wrong amount',
      MGR,
    );
    expect(env.marks[0].voidReason).not.toContain('9876543210');
  });

  it('a blank reason, the accountant and STAFF are refused before anything is locked', async () => {
    const env = setup();
    await expect(
      env.service.voidReceipt(B, R, '   ', MGR),
    ).rejects.toMatchObject({
      response: { code: 'CUSTOMER_RECEIPT_VOID_REASON_REQUIRED' },
    });
    for (const role of [USER_ROLES.ACCOUNTANT, USER_ROLES.STAFF]) {
      await expect(
        env.service.voidReceipt(B, R, 'mistake', { userId: 'u-2', role }),
      ).rejects.toMatchObject({ response: { code: 'ROLE_REQUIRED' } });
    }
    expect(env.log).toEqual([]);
    expect(env.outbox).toEqual([]);
  });

  it('an unknown receipt is a 404', async () => {
    const env = setup();
    env.prisma.customerReceipt.findFirst.mockResolvedValueOnce(null);
    await expect(
      env.service.voidReceipt(B, R, 'mistake', MGR),
    ).rejects.toMatchObject({
      response: { code: 'CUSTOMER_RECEIPT_NOT_FOUND' },
    });
  });

  it('voiding twice is a 409 and writes nothing the second time', async () => {
    const env = setup({
      receipt: { voided_at: new Date('2026-10-11T05:00:00Z') },
    });
    await expect(
      env.service.voidReceipt(B, R, 'again', MGR),
    ).rejects.toMatchObject({
      response: {
        code: 'CUSTOMER_RECEIPT_ALREADY_VOIDED',
        details: { voidedAt: '2026-10-11T05:00:00.000Z' },
      },
    });
    expect(env.log).toEqual(['lock:customer', 'lock:receipt']);
    expect(env.outbox).toEqual([]);
    expect(env.audits).toEqual([]);
  });

  it('drawer cash whose session has closed (another is open, or none) is refused: 409, nothing released', async () => {
    for (const openDrawer of ['d-later', null]) {
      const env = setup({
        receipt: { received_into: 'cash_drawer', drawer_session_id: 'd-open' },
        openDrawer,
      });
      await expect(
        env.service.voidReceipt(B, R, 'mistake', MGR),
      ).rejects.toMatchObject({
        response: { code: 'CUSTOMER_RECEIPT_VOID_DRAWER_CLOSED' },
      });
      // (the opening release ran inside the transaction that rolls back)
      expect(env.marks).toEqual([]);
      expect(env.drawers.recordTransaction).not.toHaveBeenCalled();
      expect(env.outbox).toEqual([]);
    }
  });

  it('the drawer refusing the payout (closed meanwhile) rolls the void back', async () => {
    const env = setup({
      receipt: { received_into: 'cash_drawer', drawer_session_id: 'd-open' },
    });
    env.drawers.recordTransaction.mockResolvedValueOnce(false);
    await expect(
      env.service.voidReceipt(B, R, 'mistake', MGR),
    ).rejects.toMatchObject({
      response: { code: 'CUSTOMER_RECEIPT_VOID_DRAWER_CLOSED' },
    });
    expect(env.marks).toEqual([]);
  });

  it('an opening counter that can’t give back its share is an invariant break, never clamped', async () => {
    const env = setup({ openingPaid: 100 });
    await expect(env.service.voidReceipt(B, R, 'mistake', MGR)).rejects.toThrow(
      /CUSTOMER_RECEIPT_VOID_INVARIANT/,
    );
    expect(env.marks).toEqual([]);
  });

  it('two voids at once: the row lock serialises them; one voids, the other is a 409; released once', async () => {
    const env = setup({
      receipt: { received_into: 'cash_drawer', drawer_session_id: 'd-open' },
    });
    const results = await Promise.allSettled([
      env.service.voidReceipt(B, R, 'first', MGR),
      env.service.voidReceipt(B, R, 'second', MGR),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    const lost = results.find(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(lost?.reason).toMatchObject({
      response: { code: 'CUSTOMER_RECEIPT_ALREADY_VOIDED' },
    });
    expect(env.log.filter((l) => l === 'opening:release')).toHaveLength(1);
    expect(env.drawers.recordTransaction).toHaveBeenCalledTimes(1);
    expect(env.outbox).toHaveLength(1);
    expect(env.openingPaid()).toBe(0);
  });

  it('a receipt moved by a merge meanwhile: the survivor is locked too and its opening share released', async () => {
    const env = setup({ receipt: { customer_id: 'c-survivor' } });
    await env.service.voidReceipt(B, R, 'mistake', MGR);
    expect(env.log.slice(0, 3)).toEqual([
      'lock:customer',
      'lock:receipt',
      'lock:customer',
    ]);
    const upd = env.tx.$executeRaw.mock.calls.find((c: any) =>
      sqlOf(c[0]).includes('UPDATE "customer_opening_balances"'),
    );
    expect(upd.slice(1)).toEqual(expect.arrayContaining([B, 'c-survivor']));
    expect(env.audits[0].details.customerId).toBe('c-survivor');
  });

  it('a voided receipt has no advance to apply (409)', async () => {
    const env = setup({
      receipt: {
        allocated_amount: new Prisma.Decimal(0),
        voided_at: new Date('2026-10-11T05:00:00Z'),
      },
      allocations: [],
    });
    await expect(
      env.service.applyReceipt(B, R, { idempotencyKey: 'apply-0001' }, MGR),
    ).rejects.toMatchObject({
      response: { code: 'CUSTOMER_RECEIPT_ALREADY_VOIDED' },
    });
    expect(env.log).not.toContain('allocate:1');
  });

  it('an advance (recorded unallocated) applies later oldest due first, under the customer then receipt lock', async () => {
    const env = setup({
      receipt: { allocated_amount: new Prisma.Decimal(0) },
      allocations: [],
    });
    await env.service.applyReceipt(B, R, { idempotencyKey: 'apply-0002' }, MGR);
    expect(env.log).toEqual([
      'lock:customer',
      'lock:receipt',
      'read:invoices',
      'allocate:1',
      'receipt:allocated',
    ]);
    const created =
      env.tx.customerReceiptAllocation.createMany.mock.calls[0][0].data;
    expect(created).toEqual([
      expect.objectContaining({ orderId: 'o-old', amount: '1000.00' }),
    ]);
  });
});

describe('RX-31b receiptReleaseOf', () => {
  it('sums what the stored allocations put on invoices and on the opening balance', () => {
    const r = receiptReleaseOf([
      { target: 'invoice', orderId: 'o-1', amount: '100.10' },
      { target: 'invoice', orderId: 'o-1', amount: '0.20' },
      { target: 'invoice', orderId: 'o-2', amount: new Prisma.Decimal(50) },
      { target: 'opening', orderId: null, amount: 25 },
    ]);
    expect(r.invoices).toBe(2);
    expect(r.opening.toFixed(2)).toBe('25.00');
    expect(r.total.toFixed(2)).toBe('175.30');
    expect(receiptReleaseOf([]).total.toFixed(2)).toBe('0.00');
  });
});

describe('RX-31b backdated receipts (open period only, never the future)', () => {
  function receiptEnv(locked?: string) {
    const created: any[] = [];
    const tx: any = {
      $queryRaw: jest.fn((q: any) => {
        const sql = sqlOf(q);
        if (sql.includes('FROM customers') && sql.includes('FOR UPDATE'))
          return Promise.resolve([
            { id: C, status: 'active', credit_limit: null, credit_days: 0 },
          ]);
        if (sql.includes('max("number")'))
          return Promise.resolve([{ next: 1 }]);
        return Promise.resolve([]);
      }),
      $executeRaw: jest.fn().mockResolvedValue(1),
      ledgerPeriodLock: {
        findUnique: jest
          .fn()
          .mockResolvedValue(
            locked ? { lockedThrough: new Date(`${locked}T00:00:00Z`) } : null,
          ),
      },
      customerReceipt: {
        create: jest.fn(({ data }: any) => {
          created.push(data);
          return Promise.resolve({ id: data.id });
        }),
      },
      customerReceiptAllocation: { createMany: jest.fn() },
      accountingOutbox: { createMany: jest.fn() },
      auditLog: { create: jest.fn() },
    };
    const prisma: any = {
      business: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ timezone: 'Asia/Kolkata', currency: 'INR' }),
      },
      customer: { findFirst: jest.fn().mockResolvedValue({ id: C }) },
      customerReceipt: {
        findFirst: jest.fn(({ select }: any) =>
          Promise.resolve(
            select
              ? null
              : {
                  ...created[0],
                  customer: { id: C, name: 'Kavya Stores' },
                  amount: new Prisma.Decimal(created[0].amount),
                  allocatedAmount: new Prisma.Decimal(0),
                  allocations: [],
                  createdAt: new Date(),
                  voidedAt: null,
                  voidedBy: null,
                  voidReason: null,
                },
          ),
        ),
      },
      $transaction: jest.fn((cb: any) => cb(tx)),
    };
    const service = new ReceivablesService(
      prisma,
      { recordTransaction: jest.fn() } as never,
      {} as never,
      {} as never,
    );
    return { service, created };
  }
  const shift = (days: number) => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };

  it('a past date in an open period is kept as the receipt date; with no allocations it is an advance', async () => {
    const env = receiptEnv('2026-01-31');
    const day = shift(-3);
    const { receipt } = await env.service.createReceipt(
      B,
      {
        customerId: C,
        amount: 300,
        method: 'bank_transfer',
        receivedOn: day,
        allocations: [],
        idempotencyKey: 'back-0001',
      },
      MGR,
    );
    expect(env.created[0].receivedOn.toISOString().slice(0, 10)).toBe(day);
    expect(env.created[0].allocatedAmount).toBe('0.00');
    expect(receipt.unallocatedAmount).toBe('300.00');
  });

  it('a date in a closed period is PERIOD_CLOSED; a future date and drawer cash on another day are refused', async () => {
    const closed = receiptEnv(shift(-10));
    await expect(
      closed.service.createReceipt(
        B,
        {
          customerId: C,
          amount: 300,
          method: 'upi',
          receivedOn: shift(-20),
          idempotencyKey: 'back-0002',
        },
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'PERIOD_CLOSED' } });
    const env = receiptEnv();
    await expect(
      env.service.createReceipt(
        B,
        {
          customerId: C,
          amount: 300,
          method: 'upi',
          receivedOn: shift(2),
          idempotencyKey: 'back-0003',
        },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'CUSTOMER_RECEIPT_INVALID',
        details: { field: 'receivedOn' },
      },
    });
    await expect(
      env.service.createReceipt(
        B,
        {
          customerId: C,
          amount: 300,
          method: 'cash',
          receivedInto: 'cash_drawer',
          receivedOn: shift(-2),
          idempotencyKey: 'back-0004',
        },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'CUSTOMER_RECEIPT_INVALID',
        details: { field: 'receivedOn' },
      },
    });
    expect(env.created).toEqual([]);
  });
});

describe('RX-31b reads and books skip a voided receipt', () => {
  it('invoice allocations and receipt totals are read only from receipts not voided', async () => {
    const db = { $queryRaw: jest.fn().mockResolvedValue([]) };
    await loadReceivableInvoices(db, B, [C], 'Asia/Kolkata', 'INR');
    const invoiceSql = sqlOf(db.$queryRaw.mock.calls[0][0]);
    expect(invoiceSql).toMatch(
      /customer_receipt_allocations a\s+JOIN customer_receipts cr[\s\S]*cr\.voided_at IS NULL/,
    );
    db.$queryRaw.mockClear();
    await loadReceiptTotals(db, B, [C], 'INR');
    expect(sqlOf(db.$queryRaw.mock.calls[0][0])).toContain(
      'r.voided_at IS NULL',
    );
  });

  it('the receipts list filters by date, method and status (an advance is never voided)', async () => {
    const env = setup();
    env.prisma.customerReceipt.findMany = jest.fn().mockResolvedValue([]);
    env.prisma.customerReceipt.count = jest.fn().mockResolvedValue(0);
    env.prisma.customerReceipt.groupBy = jest.fn().mockResolvedValue([]);
    env.prisma.customerReceipt.fields = { amount: 'amount-ref' };
    env.prisma.$transaction = jest.fn((ops: any[]) => Promise.all(ops));
    await env.service.listReceipts(B, {
      from: '2026-10-01',
      to: '2026-10-31',
      method: 'cash',
      status: 'voided',
      limit: 25,
      offset: 0,
    });
    expect(env.prisma.customerReceipt.findMany.mock.calls[0][0].where).toEqual({
      businessId: B,
      method: 'cash',
      receivedOn: {
        gte: new Date('2026-10-01T00:00:00.000Z'),
        lte: new Date('2026-10-31T00:00:00.000Z'),
      },
      voidedAt: { not: null },
    });
    await env.service.listReceipts(B, {
      status: 'voided',
      advance: true,
      limit: 25,
      offset: 0,
    });
    expect(env.prisma.customerReceipt.findMany.mock.calls[1][0].where).toEqual({
      businessId: B,
      voidedAt: null,
      allocatedAmount: { lt: 'amount-ref' },
    });
    await expect(
      env.service.listReceipts(B, {
        from: '2026-10-31',
        to: '2026-10-01',
        limit: 25,
        offset: 0,
      }),
    ).rejects.toMatchObject({ response: { code: 'RECEIVABLE_RANGE_INVALID' } });
  });
});

describe('RX-31b receipt PDF', () => {
  const receipt: any = {
    id: R,
    receiptNumber: 'CR-0003',
    customerId: C,
    customerName: 'Kavya Stores',
    receivedOn: '2026-10-10',
    method: 'upi',
    receivedInto: null,
    reference: '123456789012',
    amount: '1500.00',
    allocatedAmount: '1000.00',
    unallocatedAmount: '500.00',
    currency: 'INR',
    note: null,
    allocations: [
      {
        id: 'a',
        orderId: 'o-1',
        label: 'INV2627/000001',
        amount: '1000.00',
        createdAt: '',
      },
    ],
    createdAt: '2026-10-10T06:00:00.000Z',
    status: 'active',
    voidedAt: null,
    voidedByName: null,
    voidReason: null,
  };
  const business = {
    name: 'Kavya Textiles',
    addressLines: ['MG Road, Pune'],
    gstin: null,
    stateCode: null,
  };

  it('names the customer and GSTIN only; lists what it paid and the advance kept', () => {
    const doc = customerReceiptPdfDoc({
      receipt,
      customerGstin: '27ABCDE1234F1Z5',
      methodLabel: 'UPI',
      business,
      renderedAt: new Date('2026-10-10T06:00:00Z'),
    });
    const text = JSON.stringify(doc);
    expect(text).toContain('CR-0003');
    expect(text).toContain('Kavya Stores');
    expect(text).toContain('GSTIN 27ABCDE1234F1Z5');
    expect(text).toContain('INV2627/000001');
    expect(text).toContain('Kept as an advance');
    expect(text).not.toContain('VOID');
    expect(text).toMatchSnapshot();
  });

  it('a voided receipt prints marked VOID, never its (internal) reason', () => {
    const doc = customerReceiptPdfDoc({
      receipt: { ...receipt, status: 'voided', voidReason: 'Duplicate entry' },
      customerGstin: null,
      methodLabel: 'UPI',
      business,
      renderedAt: new Date('2026-10-10T06:00:00Z'),
    });
    const text = JSON.stringify(doc);
    expect(text).toContain('"VOID"');
    expect(text).not.toContain('Duplicate entry');
    expect(text).toMatchSnapshot();
  });

  it('CS-1 characterization: no reference, nothing applied, no advance', () => {
    const doc = customerReceiptPdfDoc({
      receipt: {
        ...receipt,
        reference: null,
        allocations: [],
        unallocatedAmount: '0.00',
      },
      customerGstin: null,
      methodLabel: 'Cash',
      business: { ...business, gstin: '27AAAAA0000A1Z5', stateCode: '27' },
      renderedAt: new Date('2026-10-10T06:00:00Z'),
    });
    expect(JSON.stringify(doc)).toMatchSnapshot();
  });
});

describe('UI-4c receipts method mix', () => {
  const B2 = 'biz-1';
  function env(groups: unknown[]) {
    const e = setup();
    e.prisma.customerReceipt.findMany = jest.fn().mockResolvedValue([]);
    e.prisma.customerReceipt.count = jest.fn().mockResolvedValue(4);
    e.prisma.customerReceipt.groupBy = jest.fn().mockResolvedValue(groups);
    e.prisma.customerReceipt.fields = { amount: 'amount-ref' };
    e.prisma.$transaction = jest.fn((ops: any[]) => Promise.all(ops));
    return e;
  }

  it('groups the matching receipts that stand by method and currency, scoped to the business', async () => {
    const e = env([
      {
        method: 'cash',
        currency: 'INR',
        _sum: { amount: new Prisma.Decimal('1500.00') },
        _count: { _all: 1 },
      },
      {
        method: 'bank_transfer',
        currency: 'INR',
        _sum: { amount: new Prisma.Decimal('12000.50') },
        _count: { _all: 2 },
      },
    ]);
    const res = await e.service.listReceipts(B2, {
      from: '2026-10-01',
      to: '2026-10-31',
      customerId: 'c-1',
      limit: 25,
      offset: 0,
    });
    const args = e.prisma.customerReceipt.groupBy.mock.calls[0][0];
    expect(args.by).toEqual(['method', 'currency']);
    expect(args.where).toEqual({
      businessId: B2,
      customerId: 'c-1',
      receivedOn: {
        gte: new Date('2026-10-01T00:00:00.000Z'),
        lte: new Date('2026-10-31T00:00:00.000Z'),
      },
      voidedAt: null,
    });
    expect(res.byMethod).toEqual([
      {
        method: 'bank_transfer',
        currency: 'INR',
        count: 2,
        amount: '12000.50',
      },
      { method: 'cash', currency: 'INR', count: 1, amount: '1500.00' },
    ]);
  });

  it('a voided-only filter has no mix (a voided receipt took no money)', async () => {
    const e = env([]);
    await e.service.listReceipts(B2, {
      status: 'voided',
      limit: 25,
      offset: 0,
    });
    const where = e.prisma.customerReceipt.groupBy.mock.calls[0][0].where;
    expect(where.businessId).toBe(B2);
    expect(where.id).toEqual({ in: [] });
  });

  it('never sums across currencies and drops empty groups', () => {
    expect(
      receiptMethodMix([
        {
          method: 'upi',
          currency: 'AED',
          _sum: { amount: new Prisma.Decimal('10') },
          _count: { _all: 1 },
        },
        {
          method: 'upi',
          currency: 'INR',
          _sum: { amount: new Prisma.Decimal('900') },
          _count: { _all: 3 },
        },
        {
          method: 'cheque',
          currency: 'INR',
          _sum: { amount: null },
          _count: { _all: 0 },
        },
      ]),
    ).toEqual([
      // Grouped by currency (never ranked across them), biggest first within each.
      { method: 'upi', currency: 'AED', count: 1, amount: '10.00' },
      { method: 'upi', currency: 'INR', count: 3, amount: '900.00' },
    ]);
  });
});
