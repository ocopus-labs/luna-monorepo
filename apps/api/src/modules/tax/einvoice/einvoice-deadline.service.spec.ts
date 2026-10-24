import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { encryptField } from 'src/lib/crypto/field-encryption';
import type { NoticeCopy } from 'src/lib/i18n/email-copy';
import { EinvoiceDeadlineService } from './einvoice-deadline.service';
import { EinvoiceDeadlineScheduler } from './einvoice-deadline.scheduler';

const BIZ = 'biz-1';
const GSTIN = '27AAPFU0939F1ZV';
const IRN = 'a'.repeat(64);

const taxOn = (aatoBand: string | undefined, over: object = {}) => ({
  enabled: true,
  regime: 'gst_india',
  gstConfig: { eInvoiceEnabled: true, einvoice: aatoBand ? { aatoBand } : {} },
  ...over,
});

type Sql = Prisma.Sql;
const text = (q: Sql) => q.sql.replace(/\s+/g, ' ');

function build(opts: {
  tax?: object;
  flagRows?: object[];
  candidates?: object[];
  customers?: object[];
  claim?: (keys: string[]) => string[];
  owners?: object[];
  sendFails?: boolean;
  order?: object | null;
  /** Another order of the business already holding the IRN. */
  taken?: object | null;
  updated?: number;
}) {
  const queries: Sql[] = [];
  const executes: Sql[] = [];
  const claimed = new Set<string>();
  const prisma = {
    business: {
      findUnique: jest.fn().mockResolvedValue({
        id: BIZ,
        name: 'Kapda House',
        type: 'retail',
        slug: 'kapda',
        timezone: 'Asia/Kolkata',
        settings: {},
      }),
    },
    $queryRaw: jest.fn((q: Sql) => {
      queries.push(q);
      const t = text(q);
      if (t.includes('INSERT INTO notice_deliveries')) {
        const keys = (q.values.find(Array.isArray) as string[]) ?? [];
        const fresh = opts.claim
          ? opts.claim(keys)
          : keys.filter((k) => !claimed.has(`${q.values[0] as string}|${k}`));
        for (const k of fresh) claimed.add(`${q.values[0] as string}|${k}`);
        return Promise.resolve(fresh.map((k) => ({ notice_key: k })));
      }
      if (t.includes('o.customer_id IS NOT NULL')) {
        return Promise.resolve(opts.candidates ?? []);
      }
      return Promise.resolve(opts.flagRows ?? []);
    }),
    $executeRaw: jest.fn((q: Sql) => {
      executes.push(q);
      return Promise.resolve(opts.updated ?? 1);
    }),
    customer: {
      findMany: jest.fn().mockResolvedValue(opts.customers ?? []),
    },
    businessUser: {
      findMany: jest
        .fn()
        .mockResolvedValue(
          opts.owners ?? [
            { userId: 'u-owner', user: { email: 'o@example.in' } },
          ],
        ),
    },
    user: {
      findMany: jest
        .fn()
        .mockResolvedValue([
          { id: 'u-owner', preferences: { language: 'hi' } },
        ]),
    },
    noticeDelivery: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      createMany: jest.fn(),
    },
    order: {
      findFirst: jest.fn((args: { where: { irn?: string } }) =>
        Promise.resolve(
          args.where.irn ? (opts.taken ?? null) : (opts.order ?? null),
        ),
      ),
    },
    auditLog: { create: jest.fn() },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
    fn(prisma),
  );
  const taxService = {
    getSettings: jest.fn().mockResolvedValue(opts.tax ?? taxOn('10cr_plus')),
  };
  const mail = {
    sendNotice: opts.sendFails
      ? jest.fn().mockRejectedValue(new Error('smtp down'))
      : jest.fn().mockResolvedValue({ suppressed: false }),
  };
  const svc = new EinvoiceDeadlineService(
    prisma as never,
    taxService as never,
    mail as never,
  );
  return { svc, prisma, mail, queries, executes };
}

/** An instant from an IST wall clock. */
const ist = (s: string) => new Date(`${s}+05:30`);

describe('EinvoiceDeadlineService.summary', () => {
  it('never alerts a business below ₹10 crore, or with e-invoicing off (no query)', async () => {
    for (const tax of [
      taxOn('5cr_to_10cr'),
      taxOn('under_5cr'),
      taxOn(undefined),
      taxOn('10cr_plus', { enabled: false }),
      {
        enabled: true,
        regime: 'gst_india',
        gstConfig: {
          eInvoiceEnabled: false,
          einvoice: { aatoBand: '10cr_plus' },
        },
      },
    ]) {
      const { svc, queries } = build({ tax, flagRows: [{}] });
      const s = await svc.summary(BIZ, ist('2026-10-24T10:00:00'));
      expect(s).toMatchObject({
        applies: false,
        warn: 0,
        expired: 0,
        invoices: [],
      });
      expect(queries).toHaveLength(0);
    }
  });

  it('reads the tax point (supplied_at first) in the business calendar, scoped to the business', async () => {
    const { svc, queries } = build({
      flagRows: [
        // 00:30 IST on 4 Oct is still 3 Oct in UTC: business day 4 Oct.
        {
          id: 'o1',
          invoice_number: 'INV2627/000001',
          order_number: 'A-1',
          einvoice_status: 'pending',
          tax_point: ist('2026-10-04T00:30:00'),
        },
        // 23:50 IST on 3 Oct: business day 3 Oct, one day older.
        {
          id: 'o2',
          invoice_number: 'INV2627/000002',
          order_number: 'A-2',
          einvoice_status: 'failed',
          tax_point: ist('2026-10-03T23:50:00'),
        },
        // Offline sale: time of supply 20 Sep (invoiced at sync later): expired.
        {
          id: 'o3',
          invoice_number: 'INV2627/000003',
          order_number: 'A-3',
          einvoice_status: 'pending',
          tax_point: ist('2026-09-20T13:00:00'),
        },
        {
          id: 'o4',
          invoice_number: 'INV2627/000004',
          order_number: 'A-4',
          einvoice_status: 'pending',
          tax_point: ist('2026-10-20T09:00:00'),
        },
      ],
    });
    const s = await svc.summary(BIZ, ist('2026-10-23T08:00:00'));
    const q = text(queries[0]);
    expect(q).toContain('COALESCE(o.supplied_at, o.invoiced_at, o.created_at)');
    expect(q).toContain('o.business_id =');
    expect(queries[0].values).toContain(BIZ);
    expect(q).toContain("o.tax_regime <> 'ecom_9_5'");
    // Window start: 23 Oct − 29 − 30 days = 25 Aug, IST midnight.
    expect(queries[0].values).toContainEqual(ist('2026-08-25T00:00:00'));
    expect(s.today).toBe('2026-10-23');
    const by = Object.fromEntries(s.invoices.map((i) => [i.orderId, i]));
    expect(by.o1).toMatchObject({
      taxDate: '2026-10-04',
      lastDay: '2026-11-02',
      daysLeft: 10,
      stage: 'ok',
    });
    expect(by.o2).toMatchObject({
      taxDate: '2026-10-03',
      lastDay: '2026-11-01',
      daysLeft: 9,
      stage: 'warn',
    });
    expect(by.o3).toMatchObject({
      taxDate: '2026-09-20',
      stage: 'expired',
      daysLeft: -4,
    });
    expect(by.o4.stage).toBe('ok');
    expect(s).toMatchObject({ warn: 1, expired: 1, pending: 4 });
    // Most urgent first: warn, then expired, then ok.
    expect(s.invoices.map((i) => i.orderId)).toEqual(['o2', 'o3', 'o1', 'o4']);
  });

  it('crosses the financial year: a 31 March invoice is due 29 April', async () => {
    const { svc } = build({
      flagRows: [
        {
          id: 'fy',
          invoice_number: 'INV2526/009999',
          order_number: 'Z-9',
          einvoice_status: 'pending',
          tax_point: ist('2026-03-31T23:30:00'),
        },
      ],
    });
    const s = await svc.summary(BIZ, ist('2026-04-29T09:00:00'));
    expect(s.invoices[0]).toMatchObject({
      taxDate: '2026-03-31',
      lastDay: '2026-04-29',
      daysLeft: 0,
      stage: 'warn',
    });
    const later = await svc.summary(BIZ, ist('2026-04-30T00:05:00'));
    expect(later.invoices[0].stage).toBe('expired');
  });

  it('honours a shorter configured deadline', async () => {
    const { svc } = build({
      tax: taxOn('10cr_plus', {
        gstConfig: {
          eInvoiceEnabled: true,
          einvoice: {
            aatoBand: '10cr_plus',
            reportingDeadlineDays: 10,
            warnAfterDays: 5,
          },
        },
      }),
      flagRows: [
        {
          id: 'x',
          invoice_number: 'I-1',
          order_number: 'A',
          einvoice_status: 'pending',
          tax_point: ist('2026-10-18T12:00:00'),
        },
      ],
    });
    const s = await svc.summary(BIZ, ist('2026-10-23T12:00:00'));
    expect(s.invoices[0]).toMatchObject({
      lastDay: '2026-10-27',
      stage: 'warn',
    });
  });
});

describe('EinvoiceDeadlineService.classify', () => {
  const prev = process.env.FIELD_ENCRYPTION_KEY;
  afterAll(() => {
    process.env.FIELD_ENCRYPTION_KEY = prev;
  });

  it('stamps B2B (valid GSTIN) orders pending and clears pending ones that lost it, without touching updated_at', async () => {
    const { svc, executes, queries } = build({
      candidates: [
        { id: 'b2b', customer_id: 'c-gst', einvoice_status: null },
        { id: 'b2c', customer_id: 'c-none', einvoice_status: null },
        { id: 'lost', customer_id: 'c-pan', einvoice_status: 'pending' },
        { id: 'kept', customer_id: 'c-gst', einvoice_status: 'pending' },
      ],
      customers: [
        { id: 'c-gst', name: 'Trader', taxId: encryptField(GSTIN) },
        { id: 'c-none', name: 'Guest', taxId: null },
        { id: 'c-pan', name: 'Other', taxId: encryptField('AAPFU0939F') },
      ],
    });
    await svc.classify(BIZ, { since: new Date('2026-10-23T00:00:00Z') });
    expect(text(queries[0])).toContain('o.updated_at >=');
    expect(executes).toHaveLength(2);
    const [stamp, clear] = executes.map(text);
    expect(stamp).toContain("SET einvoice_status = 'pending'");
    expect(stamp).toContain('business_id =');
    expect(stamp).not.toContain('updated_at');
    expect(executes[0].values).toEqual(expect.arrayContaining([BIZ, 'b2b']));
    expect(executes[0].values).not.toContain('b2c');
    expect(clear).toContain('SET einvoice_status = NULL');
    expect(executes[1].values).toEqual(expect.arrayContaining([BIZ, 'lost']));
    expect(executes[1].values).not.toContain('kept');
  });

  it('does nothing without candidates', async () => {
    const { svc, executes } = build({ candidates: [] });
    expect(await svc.classify(BIZ, { taxPointFrom: new Date() })).toEqual({
      stamped: 0,
      cleared: 0,
    });
    expect(executes).toHaveLength(0);
  });
});

describe('EinvoiceDeadlineService.scanBusiness (notifications)', () => {
  const flagRows = [
    {
      id: 'w1',
      invoice_number: 'I-1',
      order_number: 'A-1',
      einvoice_status: 'pending',
      tax_point: ist('2026-10-01T12:00:00'),
    },
    {
      id: 'e1',
      invoice_number: 'I-2',
      order_number: 'A-2',
      einvoice_status: 'pending',
      tax_point: ist('2026-09-10T12:00:00'),
    },
    {
      id: 'ok',
      invoice_number: 'I-3',
      order_number: 'A-3',
      einvoice_status: 'pending',
      tax_point: ist('2026-10-20T12:00:00'),
    },
  ];
  const now = ist('2026-10-24T09:30:00');

  it('emails each owner once per (invoice, stage), in their language', async () => {
    const t = build({ flagRows });
    const r1 = await t.svc.scanBusiness(BIZ, now);
    expect(r1).toMatchObject({ warn: 1, expired: 1, notified: 1 });
    expect(t.mail.sendNotice).toHaveBeenCalledTimes(1);
    const [to, copy, lang] = t.mail.sendNotice.mock.calls[0] as [
      string,
      NoticeCopy,
      string,
    ];
    expect(to).toBe('o@example.in');
    expect(lang).toBe('hi');
    expect(copy.subject).toContain('IRN');
    expect(copy.actions[0].url).toMatch(/\/retail\/kapda\/gst$/);
    // Counts and dates only.
    expect(JSON.stringify(copy)).not.toMatch(/I-1|27AAPFU|₹/);
    const claim = t.queries.find((q) =>
      text(q).includes('INSERT INTO notice_deliveries'),
    );
    expect(claim?.values.find(Array.isArray)).toEqual([
      'einvoice:w1:warn',
      'einvoice:e1:expired',
    ]);
    expect(t.prisma.noticeDelivery.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'sent', error: null } }),
    );

    const r2 = await t.svc.scanBusiness(BIZ, now);
    expect(r2.notified).toBe(0);
    expect(t.mail.sendNotice).toHaveBeenCalledTimes(1);
  });

  it('a new stage for the same invoice (warn → expired) notifies again', async () => {
    const t = build({ flagRows: [flagRows[0]] });
    await t.svc.scanBusiness(BIZ, now);
    await t.svc.scanBusiness(BIZ, ist('2026-10-31T09:30:00'));
    expect(t.mail.sendNotice).toHaveBeenCalledTimes(2);
    const second = t.mail.sendNotice.mock.calls[1] as [string, NoticeCopy];
    expect(second[1].paragraphs.join(' ')).toMatch(/30/);
  });

  it('releases its claims when the send fails, so the next run retries', async () => {
    const t = build({ flagRows, sendFails: true });
    const r = await t.svc.scanBusiness(BIZ, now);
    expect(r.notified).toBe(0);
    expect(t.prisma.noticeDelivery.deleteMany).toHaveBeenCalledWith({
      where: {
        noticeKey: { in: ['einvoice:w1:warn', 'einvoice:e1:expired'] },
        userId: 'u-owner',
      },
    });
  });

  it('sends nothing when only ok-stage invoices are pending, or below the threshold', async () => {
    const quiet = build({ flagRows: [flagRows[2]] });
    expect((await quiet.svc.scanBusiness(BIZ, now)).notified).toBe(0);
    const small = build({ tax: taxOn('5cr_to_10cr'), flagRows });
    expect(await small.svc.scanBusiness(BIZ, now)).toMatchObject({
      notified: 0,
      warn: 0,
    });
    expect(small.mail.sendNotice).not.toHaveBeenCalled();
    expect(small.queries).toHaveLength(0);
  });
});

describe('EinvoiceDeadlineService.recordIrn', () => {
  const pending = {
    id: 'o1',
    irn: null,
    einvoiceStatus: 'pending',
    invoiceNumber: 'INV2627/000001',
    paymentStatus: 'paid',
  };

  it('records a portal IRN, lower-cased, tenant-scoped, with an audit row', async () => {
    const t = build({ order: pending });
    const r = await t.svc.recordIrn(
      BIZ,
      'o1',
      { irn: ` ${'A'.repeat(64)} ` },
      'u1',
    );
    expect(r).toEqual({ id: 'o1', irn: IRN, einvoiceStatus: 'registered' });
    expect(t.prisma.order.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'o1', businessId: BIZ, deletedAt: null },
      }),
    );
    expect(text(t.executes[0])).toContain("einvoice_status = 'registered'");
    expect(t.executes[0].values).toEqual(
      expect.arrayContaining([IRN, 'o1', BIZ]),
    );
    expect(t.prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'tax.einvoice_irn_recorded',
        businessId: BIZ,
        userId: 'u1',
      }),
    });
  });

  it('answers a retry of a recording that worked the same, and refuses an IRN already on another invoice', async () => {
    const done = build({
      order: { ...pending, irn: IRN, einvoiceStatus: 'registered' },
    });
    await expect(
      done.svc.recordIrn(BIZ, 'o1', { irn: IRN }, 'u1'),
    ).resolves.toEqual({ id: 'o1', irn: IRN, einvoiceStatus: 'registered' });
    expect(done.executes).toHaveLength(0);

    const dup = build({ order: pending, taken: { id: 'o9' } });
    await expect(
      dup.svc.recordIrn(BIZ, 'o1', { irn: IRN }, 'u1'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(dup.prisma.order.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { businessId: BIZ, irn: IRN, id: { not: 'o1' } },
      }),
    );
    expect(dup.executes).toHaveLength(0);
  });

  it('refuses a malformed IRN', async () => {
    const t = build({ order: pending });
    await expect(
      t.svc.recordIrn(BIZ, 'o1', { irn: 'abc' }, 'u1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses an order that is not a pending B2B invoice, or that changed meanwhile', async () => {
    for (const order of [
      { ...pending, einvoiceStatus: null },
      { ...pending, einvoiceStatus: 'registered', irn: 'b'.repeat(64) },
      { ...pending, invoiceNumber: null, paymentStatus: 'pending' },
    ]) {
      const t = build({ order });
      await expect(
        t.svc.recordIrn(BIZ, 'o1', { irn: IRN }, 'u1'),
      ).rejects.toBeInstanceOf(ConflictException);
    }
    const raced = build({ order: pending, updated: 0 });
    await expect(
      raced.svc.recordIrn(BIZ, 'o1', { irn: IRN }, 'u1'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(raced.prisma.auditLog.create).not.toHaveBeenCalled();
  });
});

describe('EinvoiceDeadlineScheduler', () => {
  function sched(
    claimCount: number,
    pages?: { id: string; timezone: string }[][],
  ) {
    const queue = pages
      ? [...pages]
      : [[{ id: BIZ, timezone: 'Asia/Kolkata' }]];
    const prisma = {
      $queryRaw: jest.fn(() => Promise.resolve(queue.shift() ?? [])),
      noticeDelivery: {
        createMany: jest.fn().mockResolvedValue({ count: claimCount }),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const deadlines = {
      classify: jest.fn().mockResolvedValue({ stamped: 0, cleared: 0 }),
      scanBusiness: jest.fn().mockResolvedValue({}),
    };
    return {
      s: new EinvoiceDeadlineScheduler(prisma as never, deadlines as never),
      prisma,
      deadlines,
    };
  }

  it('picks only opted-in GST businesses at ₹10 crore+', async () => {
    const { s, prisma } = sched(1);
    await s.tick(ist('2026-10-24T10:20:00'));
    const q = text((prisma.$queryRaw.mock.calls[0] as unknown as [Sql])[0]);
    expect(q).toContain("'eInvoiceEnabled') = 'true'");
    expect(q).toContain("'aatoBand') = '10cr_plus'");
  });

  it('classifies every hour but scans once per business day, from 09:00 local', async () => {
    const early = sched(1);
    await early.s.tick(ist('2026-10-24T08:20:00'));
    expect(early.deadlines.classify).toHaveBeenCalledTimes(1);
    expect(early.deadlines.scanBusiness).not.toHaveBeenCalled();

    const due = sched(1);
    expect(await due.s.tick(ist('2026-10-24T09:20:00'))).toEqual({
      scanned: 1,
    });
    expect(due.prisma.noticeDelivery.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          noticeKey: `einvoice:scan:${BIZ}:2026-10-24`,
        }),
      ],
      skipDuplicates: true,
    });

    const done = sched(0);
    expect(await done.s.tick(ist('2026-10-24T11:20:00'))).toEqual({
      scanned: 0,
    });
    expect(done.deadlines.scanBusiness).not.toHaveBeenCalled();
  });

  it('gives the day back when the scan fails, so the next tick retries', async () => {
    const { s, prisma, deadlines } = sched(1);
    deadlines.scanBusiness.mockRejectedValueOnce(new Error('db blip'));
    await expect(s.tick(ist('2026-10-24T10:20:00'))).resolves.toEqual({
      scanned: 0,
    });
    expect(prisma.noticeDelivery.deleteMany).toHaveBeenCalledWith({
      where: { noticeKey: `einvoice:scan:${BIZ}:2026-10-24`, userId: 'system' },
    });
  });

  it('pages through every opted-in business, not only the first 500', async () => {
    const page = (from: number, n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `b-${String(from + i).padStart(4, '0')}`,
        timezone: 'Asia/Kolkata',
      }));
    const { s, prisma, deadlines } = sched(0, [page(0, 500), page(500, 3)]);
    await s.tick(ist('2026-10-24T10:20:00'));
    expect(deadlines.classify).toHaveBeenCalledTimes(503);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
    expect(
      (prisma.$queryRaw.mock.calls[1] as unknown as [Sql])[0].values,
    ).toContain('b-0499');
  });

  it('a failure for one business does not stop the tick', async () => {
    const { s, deadlines } = sched(1);
    deadlines.classify.mockRejectedValueOnce(new Error('boom'));
    await expect(s.tick(ist('2026-10-24T10:20:00'))).resolves.toEqual({
      scanned: 0,
    });
  });
});
