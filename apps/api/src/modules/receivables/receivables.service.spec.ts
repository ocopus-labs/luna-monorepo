/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- hand-built prisma/tx mocks are untyped */
import { randomBytes } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY = randomBytes(32).toString('hex');

jest.mock('src/modules/prisma', () => ({ PrismaService: class {} }));
jest.mock('src/modules/cash-drawer', () => ({ CashDrawerService: class {} }));
jest.mock('src/modules/mail', () => ({ MailService: class {} }));

import { Prisma } from '@prisma/client';
import { USER_ROLES } from '@ocopus/domain';
import { encryptField } from 'src/lib/crypto/field-encryption';
import { ReceivablesService } from './receivables.service';

/**
 * RX-31 receivables service on hand-built mocks:
 *  - a receipt locks the customer, allocates oldest due first under that
 *    lock, writes the outbox row and (drawer cash) the drawer `receipt` in
 *    its transaction; the audit row carries ids and amounts only;
 *  - a retry with the same key replays; a STAFF caller is refused;
 *  - the free-text note is scrubbed of contact details before it is stored;
 *  - the statement reads the customer's name and decrypts their GSTIN only
 *    for the response (never phone, email or address).
 */

const B = 'b-1';
const C = 'c-1';
const MGR = { userId: 'u-1', role: USER_ROLES.MANAGER };

const invoiceRows = [
  {
    customer_id: C,
    order_id: 'o-old',
    label: 'INV2627/000001',
    due_date: new Date('2026-10-01T00:00:00Z'),
    first_at: new Date('2026-09-20T06:00:00Z'),
    charged: new Prisma.Decimal(1000),
    refunded: new Prisma.Decimal(0),
    allocated: new Prisma.Decimal(0),
  },
  {
    customer_id: C,
    order_id: 'o-new',
    label: 'INV2627/000002',
    due_date: new Date('2026-10-20T00:00:00Z'),
    first_at: new Date('2026-10-05T06:00:00Z'),
    charged: new Prisma.Decimal(800),
    refunded: new Prisma.Decimal(0),
    allocated: new Prisma.Decimal(0),
  },
];

function setup(
  opts: {
    openings?: Array<{
      customer_id: string;
      amount: Prisma.Decimal;
      paid: Prisma.Decimal;
      as_of: Date;
    }>;
  } = {},
) {
  const log: string[] = [];
  const created: any[] = [];
  const allocations: any[] = [];
  const outbox: any[] = [];
  const audits: any[] = [];
  const raw = (q: any) => {
    // A Prisma.Sql, or a tagged template's strings array.
    const sql: string = Array.isArray(q) ? q.join('?') : (q?.sql ?? '');
    // RX-45: the shared side of the month-close lock (books still open).
    if (sql.includes('pg_advisory_xact_lock_shared')) {
      log.push('lock:books-open');
      return Promise.resolve(1);
    }
    if (sql.includes('pg_advisory_xact_lock')) {
      log.push('lock:number');
      return Promise.resolve(1);
    }
    if (sql.includes('FROM customers') && sql.includes('FOR UPDATE')) {
      log.push('lock:customer');
      return Promise.resolve([
        {
          id: C,
          status: 'active',
          credit_limit: new Prisma.Decimal(5000),
          credit_days: 0,
        },
      ]);
    }
    if (sql.includes('WITH ch AS')) {
      log.push('read:invoices');
      return Promise.resolve(invoiceRows);
    }
    if (sql.includes('cash_drawer_sessions')) {
      log.push('lock:drawer');
      return Promise.resolve([{ id: 'd-open' }]);
    }
    if (sql.includes('max("number")')) return Promise.resolve([{ next: 7 }]);
    // RX-45: the customer's opening balance and its `paid` counter.
    if (sql.includes('FROM customer_opening_balances'))
      return Promise.resolve(opts.openings ?? []);
    if (sql.includes('UPDATE "customer_opening_balances"')) {
      log.push('opening:paid');
      return Promise.resolve(1);
    }
    return Promise.resolve([]);
  };
  const tx = {
    $queryRaw: jest.fn(raw),
    $executeRaw: jest.fn(raw),
    customerReceipt: {
      create: jest.fn(({ data }: any) => {
        created.push(data);
        return Promise.resolve({ id: data.id });
      }),
    },
    customerReceiptAllocation: {
      createMany: jest.fn(({ data }: any) => {
        allocations.push(...data);
        return Promise.resolve({ count: data.length });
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
  let stored: any = null;
  const prisma: any = {
    business: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ timezone: 'Asia/Kolkata', currency: 'INR' }),
    },
    customer: {
      findFirst: jest.fn().mockResolvedValue({ id: C }),
    },
    // RX-45: no opening balance unless a test sets one.
    customerOpeningBalance: {
      findFirst: jest.fn().mockResolvedValue(null),
    },
    customerReceipt: {
      findFirst: jest.fn(({ where, select }: any) => {
        if (where.idempotencyKey) {
          return Promise.resolve(
            stored && stored.idempotencyKey === where.idempotencyKey
              ? { id: stored.id, requestHash: stored.requestHash }
              : null,
          );
        }
        if (!stored) return Promise.resolve(null);
        return Promise.resolve(
          select
            ? { id: stored.id }
            : {
                ...stored,
                customer: { id: C, name: 'Kavya Stores' },
                allocations: allocations.map((a, i) => ({
                  id: `a-${i}`,
                  orderId: a.orderId,
                  amount: new Prisma.Decimal(a.amount),
                  createdAt: new Date(),
                  order: { invoiceNumber: a.orderId, orderNumber: a.orderId },
                })),
                amount: new Prisma.Decimal(stored.amount),
                allocatedAmount: new Prisma.Decimal(stored.allocatedAmount),
                createdAt: new Date(),
              },
        );
      }),
    },
    $transaction: jest.fn(async (cb: any) => {
      const id = await cb(tx);
      stored = created[created.length - 1];
      return id;
    }),
  };
  const drawers = {
    recordTransaction: jest.fn().mockResolvedValue(true),
  };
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
    created,
    allocations,
    outbox,
    audits,
    drawers,
  };
}

describe('RX-45 opening balances on account', () => {
  it('a receipt pays the opening balance first (due on the go-live day): opening allocation, no order, paid raised', async () => {
    const env = setup({
      openings: [
        {
          customer_id: C,
          amount: new Prisma.Decimal(500),
          paid: new Prisma.Decimal(100),
          as_of: new Date('2026-04-01T00:00:00Z'),
        },
      ],
    });
    await env.service.createReceipt(
      B,
      {
        customerId: C,
        amount: 600,
        method: 'upi',
        idempotencyKey: 'key-00000045',
      },
      MGR,
    );
    expect(env.allocations.map((a) => [a.target, a.orderId, a.amount])).toEqual(
      [
        ['opening', null, '400.00'],
        ['invoice', 'o-old', '200.00'],
      ],
    );
    expect(env.log).toContain('opening:paid');
    const upd = env.tx.$executeRaw.mock.calls.find((c: any) =>
      (Array.isArray(c[0]) ? c[0].join('?') : '').includes(
        'customer_opening_balances',
      ),
    );
    // Scoped by business and customer, never past the amount.
    expect(upd.slice(1)).toEqual(expect.arrayContaining([B, C]));
  });

  it('a receipt dated in a closed month is refused before anything is locked or written', async () => {
    const env = setup();
    (env.tx as any).ledgerPeriodLock = {
      findUnique: jest.fn().mockResolvedValue({
        lockedThrough: new Date('2026-09-30T00:00:00Z'),
      }),
    };
    await expect(
      env.service.createReceipt(
        B,
        {
          customerId: C,
          amount: 100,
          method: 'upi',
          receivedOn: '2026-09-15',
          idempotencyKey: 'key-00000046',
        },
        MGR,
      ),
    ).rejects.toMatchObject({ response: { code: 'PERIOD_CLOSED' } });
    expect(env.log).not.toContain('lock:customer');
    expect(env.created).toHaveLength(0);
  });
});

describe('RX-31 customer receipts', () => {
  it('locks the customer, allocates oldest due first, writes outbox + drawer receipt + audit (ids only)', async () => {
    const env = setup();
    const res = await env.service.createReceipt(
      B,
      {
        customerId: C,
        amount: 1200,
        method: 'cash',
        receivedInto: 'cash_drawer',
        idempotencyKey: 'key-00000001',
      },
      MGR,
    );
    expect(env.log.slice(0, 3)).toEqual([
      'lock:number',
      'lock:books-open',
      'lock:customer',
    ]);
    expect(env.log.indexOf('read:invoices')).toBeGreaterThan(
      env.log.indexOf('lock:customer'),
    );
    expect(env.allocations.map((a) => [a.orderId, a.amount])).toEqual([
      ['o-old', '1000.00'],
      ['o-new', '200.00'],
    ]);
    expect(env.created[0]).toMatchObject({
      businessId: B,
      number: 7,
      customerId: C,
      method: 'cash',
      receivedInto: 'cash_drawer',
      drawerSessionId: 'd-open',
      amount: '1200.00',
      allocatedAmount: '1200.00',
    });
    expect(env.outbox).toEqual([
      expect.objectContaining({
        businessId: B,
        docType: 'customer_receipt',
        version: 1,
      }),
    ]);
    expect(env.drawers.recordTransaction).toHaveBeenCalledWith(
      B,
      expect.objectContaining({ type: 'receipt', amount: 1200 }),
      env.tx,
    );
    const audit = JSON.stringify(env.audits);
    expect(audit).toContain(C);
    expect(audit).not.toContain('Kavya');
    expect(res.receipt.receiptNumber).toBe('CR-0007');
    expect(res.receipt.unallocatedAmount).toBe('0.00');
  });

  it('a same-key retry replays; another body under that key is a 409', async () => {
    const env = setup();
    const body = {
      customerId: C,
      amount: 300,
      method: 'upi' as const,
      idempotencyKey: 'key-00000002',
    };
    await env.service.createReceipt(B, body, MGR);
    const again = await env.service.createReceipt(B, body, MGR);
    expect(again.idempotentReplay).toBe(true);
    expect(env.created).toHaveLength(1);
    await expect(
      env.service.createReceipt(B, { ...body, amount: 301 }, MGR),
    ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
  });

  it('QA-F3 ACC-3: the ACCOUNTANT records a receipt but can’t change credit terms', async () => {
    const env = setup();
    const ACC = { userId: 'u-3', role: USER_ROLES.ACCOUNTANT };
    const res = await env.service.createReceipt(
      B,
      {
        customerId: C,
        amount: 300,
        method: 'upi',
        idempotencyKey: 'key-acct-0001',
      },
      ACC,
    );
    expect(env.created).toHaveLength(1);
    expect(res.receipt).toBeDefined();
    await expect(
      env.service.updateCredit(B, C, { creditLimit: 5000 } as never, ACC),
    ).rejects.toMatchObject({ response: { code: 'ROLE_REQUIRED' } });
    // Not into the till's drawer: that's for whoever runs it.
    await expect(
      env.service.createReceipt(
        B,
        {
          customerId: C,
          amount: 100,
          method: 'cash',
          receivedInto: 'cash_drawer',
          idempotencyKey: 'key-acct-0002',
        },
        ACC,
      ),
    ).rejects.toMatchObject({ response: { code: 'ROLE_REQUIRED' } });
    expect(env.drawers.recordTransaction).not.toHaveBeenCalled();
    await expect(
      env.service.applyReceipt(
        B,
        '00000000-0000-4000-8000-000000000001',
        { idempotencyKey: 'key-staff-apply' } as never,
        { userId: 'u-2', role: USER_ROLES.STAFF },
      ),
    ).rejects.toMatchObject({ response: { code: 'ROLE_REQUIRED' } });
  });

  it('STAFF can’t record a receipt; cash-only fields and cheque numbers are checked', async () => {
    const env = setup();
    await expect(
      env.service.createReceipt(
        B,
        {
          customerId: C,
          amount: 10,
          method: 'cash',
          idempotencyKey: 'key-staff-1',
        },
        { userId: 'u-2', role: USER_ROLES.STAFF },
      ),
    ).rejects.toMatchObject({ response: { code: 'ROLE_REQUIRED' } });
    await expect(
      env.service.createReceipt(
        B,
        {
          customerId: C,
          amount: 10,
          method: 'upi',
          receivedInto: 'cash_drawer',
          idempotencyKey: 'key-val-0001',
        },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'CUSTOMER_RECEIPT_INVALID',
        details: { field: 'receivedInto' },
      },
    });
    await expect(
      env.service.createReceipt(
        B,
        {
          customerId: C,
          amount: 10,
          method: 'cheque',
          idempotencyKey: 'key-val-0002',
        },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'CUSTOMER_RECEIPT_INVALID',
        details: { field: 'reference' },
      },
    });
    await expect(
      env.service.createReceipt(
        B,
        {
          customerId: C,
          amount: 10,
          method: 'upi',
          receivedOn: '2999-01-01',
          idempotencyKey: 'key-val-0003',
        },
        MGR,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'CUSTOMER_RECEIPT_INVALID',
        details: { field: 'receivedOn' },
      },
    });
    expect(env.created).toHaveLength(0);
  });

  it('a reference is a UTR or cheque number only (a UPI id or email is refused)', async () => {
    const env = setup();
    for (const reference of [
      '9876543210@ybl',
      'ravi@example.com',
      'paid by ravi',
    ]) {
      await expect(
        env.service.createReceipt(
          B,
          {
            customerId: C,
            amount: 10,
            method: 'upi',
            reference,
            idempotencyKey: `key-ref-${reference.length}`,
          },
          MGR,
        ),
      ).rejects.toMatchObject({
        response: {
          code: 'CUSTOMER_RECEIPT_INVALID',
          details: { field: 'reference' },
        },
      });
    }
    expect(env.created).toHaveLength(0);
  });

  it('scrubs contact details out of the note before it is stored', async () => {
    const env = setup();
    await env.service.createReceipt(
      B,
      {
        customerId: C,
        amount: 50,
        method: 'upi',
        note: 'Paid by Ravi 9876543210 ravi@example.com',
        idempotencyKey: 'key-note-001',
      },
      MGR,
    );
    expect(env.created[0].note).not.toMatch(/9876543210|ravi@example\.com/);
  });
});

describe('RX-31 customer statement', () => {
  it('decrypts the GSTIN only for the response; never reads phone, email or address', async () => {
    const env = setup();
    const findFirst = jest.fn().mockResolvedValue({
      id: C,
      name: 'Kavya Stores',
      taxId: encryptField('27AAPFU0939F1ZV'),
    });
    env.prisma.customer.findFirst = findFirst;
    env.prisma.$queryRaw = jest.fn().mockResolvedValue([]);
    env.prisma.customerReceipt.findMany = jest.fn().mockResolvedValue([
      {
        id: 'cr-1',
        number: 1,
        receivedOn: new Date('2026-10-10T00:00:00Z'),
        method: 'upi',
        reference: null,
        amount: new Prisma.Decimal(500),
        createdAt: new Date('2026-10-10T05:00:00Z'),
      },
    ]);
    const st = await env.service.statement(B, C, {
      from: '2026-10-01',
      to: '2026-10-31',
    });
    expect(findFirst.mock.calls[0][0]).toEqual({
      where: { id: C, businessId: B },
      select: { id: true, name: true, taxId: true },
    });
    expect(st.customer).toEqual({
      id: C,
      name: 'Kavya Stores',
      gstin: '27AAPFU0939F1ZV',
    });
    expect(st.rows.map((r) => [r.reference, r.credit, r.balance])).toEqual([
      ['CR-0001 · UPI', '500.00', '-500.00'],
    ]);
    await expect(
      env.service.statement(B, C, { from: '2026-11-01', to: '2026-10-01' }),
    ).rejects.toMatchObject({ response: { code: 'RECEIVABLE_RANGE_INVALID' } });
  });
});

describe('QA ACC-5 customer statement PDF and email', () => {
  function withStatement() {
    const env = setup();
    env.prisma.customer.findFirst = jest.fn(({ select }: any) =>
      Promise.resolve(
        select.email
          ? { email: encryptField('kavya@example.test') }
          : { id: C, name: 'Kavya Stores', taxId: null },
      ),
    );
    env.prisma.$queryRaw = jest.fn().mockResolvedValue([]);
    env.prisma.customerReceipt.findMany = jest.fn().mockResolvedValue([]);
    env.prisma.business.findUnique = jest.fn().mockResolvedValue({
      name: 'Trendz Andheri',
      address: null,
      settings: {},
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    });
    env.prisma.auditLog = { create: jest.fn().mockResolvedValue({}) };
    const pdf = { render: jest.fn().mockResolvedValue(Buffer.from('%PDF')) };
    const mail = { send: jest.fn().mockResolvedValue(undefined) };
    const service = new ReceivablesService(
      env.prisma,
      env.drawers as never,
      pdf as never,
      mail as never,
    );
    return { ...env, service, pdf, mail };
  }

  it('renders the statement as a PDF named after the customer', async () => {
    const env = withStatement();
    const out = await env.service.statementPdf(B, C, { to: '2026-10-31' });
    expect(out.filename).toBe('Statement-Kavya-Stores-2026-10-31.pdf');
    const doc = env.pdf.render.mock.calls[0][0];
    expect(JSON.stringify(doc)).toContain('STATEMENT OF ACCOUNT');
    expect(JSON.stringify(doc)).not.toContain('kavya@example.test');
  });

  it('emails the address on file, masks it in the reply and audits flags only', async () => {
    const env = withStatement();
    const res = await env.service.emailStatement(B, C, {}, MGR);
    expect(env.mail.send.mock.calls[0][0].to).toBe('kavya@example.test');
    expect(res.sentTo).not.toContain('kavya@example.test');
    const audit = env.prisma.auditLog.create.mock.calls[0][0].data;
    expect(audit.details).toMatchObject({
      action: 'statement_emailed',
      toCustomerOnFile: true,
    });
    expect(JSON.stringify(audit)).not.toContain('kavya');
  });

  it('asks for an address when the customer has none on file', async () => {
    const env = withStatement();
    env.prisma.customer.findFirst = jest
      .fn()
      .mockResolvedValue({ email: null });
    await expect(
      env.service.emailStatement(B, C, {}, MGR),
    ).rejects.toMatchObject({
      response: { code: 'RECEIVABLE_STATEMENT_EMAIL_REQUIRED' },
    });
    expect(env.mail.send).not.toHaveBeenCalled();
  });
});
