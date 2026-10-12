import { Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PdfService } from 'src/lib/common/services/pdf.service';
import {
  PlatformInvoiceIssueError,
  PlatformInvoiceService,
  supplyPeriodLabel,
  taxInvoiceView,
} from './platform-invoice.service';

/**
 * BE-INV-06/07/08/09: issue inside the caller's transaction, idempotent,
 * encrypted buyer snapshot, Dodo (merchant of record) skipped, credit notes
 * pro-rata and linked, tenant-scoped PDF, audited admin PDF. Money/tax path.
 */
type Row = Record<string, any>;

function fakeDb(seed: Partial<Record<string, Row[]>> = {}) {
  const t: Record<string, Row[]> = {
    restaurant: [],
    subscription: [],
    subscriptionPlan: [],
    subscriptionPayment: [],
    subscriptionRefund: [],
    platformInvoice: [],
    platformAuditLog: [],
    ...seed,
  };
  const counters = new Map<string, number>();
  const matches = (row: Row, where: Row = {}): boolean =>
    Object.entries(where).every(([k, v]) => {
      if (k === 'AND') return (v as Row[]).every((w) => matches(row, w));
      if (v && typeof v === 'object' && !(v instanceof Date)) {
        if ('in' in v) return (v.in as unknown[]).includes(row[k]);
        if ('startsWith' in v) return String(row[k]).startsWith(v.startsWith);
        if ('gte' in v || 'lt' in v)
          return (!v.gte || row[k] >= v.gte) && (!v.lt || row[k] < v.lt);
      }
      return row[k] === v;
    });
  const withInclude = (table: string, row: Row | undefined, include?: Row) => {
    if (!row || !include) return row ?? null;
    const out = { ...row };
    if (include.plan)
      out.plan = t.subscriptionPlan.find((p) => p.id === row.planId);
    if (include.restaurant)
      out.restaurant = t.restaurant.find((r) => r.id === row.restaurantId);
    if (include.originalInvoice)
      out.originalInvoice =
        t.platformInvoice.find((r) => r.id === row.originalInvoiceId) ?? null;
    return out;
  };
  const model = (table: string) => ({
    findUnique: jest.fn(async ({ where, include }: Row) =>
      withInclude(
        table,
        t[table].find((r) => matches(r, where)),
        include,
      ),
    ),
    findFirst: jest.fn(async ({ where, include }: Row) =>
      withInclude(
        table,
        t[table].find((r) => matches(r, where)),
        include,
      ),
    ),
    findMany: jest.fn(async ({ where, include }: Row) =>
      t[table]
        .filter((r) => matches(r, where))
        .map((r) => withInclude(table, r, include)),
    ),
    create: jest.fn(async ({ data }: Row) => {
      const row = {
        id: randomUUID(),
        createdAt: new Date(),
        emailedAt: null,
        irn: null,
        ...data,
      };
      t[table].push(row);
      return row;
    }),
    updateMany: jest.fn(async ({ where, data }: Row) => {
      const rows = t[table].filter((r) => matches(r, where));
      rows.forEach((r) => Object.assign(r, data));
      return { count: rows.length };
    }),
    aggregate: jest.fn(async ({ where, _sum }: Row) => {
      const rows = t[table].filter((r) => matches(r, where));
      const sum: Row = {};
      for (const k of Object.keys(_sum ?? {}))
        sum[k] = rows.length ? rows.reduce((n, r) => n + r[k], 0) : null;
      return { _sum: sum, _count: { _all: rows.length } };
    }),
  });
  const db: Row = Object.fromEntries(Object.keys(t).map((k) => [k, model(k)]));
  db.tables = t;
  db.$queryRaw = jest.fn(
    async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      if (sql.includes('platform_invoice_counters')) {
        const key = `${values[0]}|${values[1]}`;
        const next = (counters.get(key) ?? 0) + 1;
        counters.set(key, next);
        return [{ last_number: next }];
      }
      return []; // SELECT … FOR UPDATE
    },
  );
  return db;
}

const ENV = {
  PLATFORM_SELLER_LEGAL_NAME: 'Example Labs Private Limited',
  PLATFORM_SELLER_TRADE_NAME: 'Ocopus Labs',
  PLATFORM_SELLER_GSTIN: '29AAACO1234A1Z2',
  PLATFORM_SELLER_ADDRESS: '1 Example Road, Bengaluru 560001',
  FIELD_ENCRYPTION_KEY: 'a'.repeat(64),
};
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const [k, v] of Object.entries(ENV)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  saved.DODO_MERCHANT_OF_RECORD = process.env.DODO_MERCHANT_OF_RECORD;
  delete process.env.DODO_MERCHANT_OF_RECORD;
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => {
  for (const k of [...Object.keys(ENV), 'DODO_MERCHANT_OF_RECORD']) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  jest.restoreAllMocks();
});

const PAID = new Date('2026-10-12T06:00:00Z');

function seeded(
  opts: { gstin?: string | null; state?: string | null; gateway?: string } = {},
) {
  const db = fakeDb({
    restaurant: [
      {
        id: 'biz-1',
        name: 'Masala Junction',
        type: 'restaurant',
        slug: 'masala',
      },
    ],
    subscriptionPlan: [{ id: 'plan-growth', displayName: 'Growth' }],
    subscription: [
      {
        id: 'sub-1',
        restaurantId: 'biz-1',
        billingUserId: 'u-owner',
        planId: 'plan-growth',
        status: 'active',
        billingInterval: 'month',
        currentPeriodStart: PAID,
        currentPeriodEnd: new Date('2026-11-12T06:00:00Z'),
        taxId: opts.gstin === undefined ? '27AAPFU0939F1ZV' : opts.gstin,
        billingLegalName: 'Masala Junction LLP',
        billingStateCode: opts.state === undefined ? '27' : opts.state,
        billingPincode: '400001',
        billingAddressLine1: '12 Hill Road',
        billingCity: 'Mumbai',
      },
    ],
    subscriptionPayment: [
      {
        id: 'pay-1',
        dodoPaymentId: 'fake_pay_1',
        gateway: opts.gateway ?? 'fake',
        invoicedBy: (opts.gateway ?? 'fake') === 'dodo' ? 'gateway' : 'ocopus',
        gatewayPaymentId: 'fake_pay_1',
        restaurantId: 'biz-1',
        subscriptionId: 'sub-1',
        status: 'succeeded',
        amountPaise: 82_482,
        currency: 'INR',
        paidAt: PAID,
        createdAt: PAID,
        method: 'upi',
      },
    ],
  });
  const service = new PlatformInvoiceService(db as never, new PdfService());
  return { db, service, t: db.tables as Record<string, Row[]> };
}

describe('issueInvoiceForPayment (BE-INV-06)', () => {
  it('issues one inter-state B2B invoice that adds up to the charge', async () => {
    const { db, service, t } = seeded();
    const inv = await service.issueInvoiceForPayment(db as never, 'pay-1');
    expect(inv).toMatchObject({
      kind: 'invoice',
      number: 'OC/26-27/000001',
      financialYear: '2026-27',
      restaurantId: 'biz-1',
      paymentId: 'pay-1',
      subscriptionId: 'sub-1',
      supplyType: 'inter',
      placeOfSupplyState: '27',
      buyerGstinState: '27',
      b2b: true,
      sac: '998315',
      taxablePaise: 69_900,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 12_582,
      totalPaise: 82_482,
      rateBp: 1800,
      issuedAt: PAID,
      einvoiceStatus: 'not_required',
      paymentRef: 'fake_pay_1',
      paymentMethod: 'upi',
    });
    expect(inv!.description).toBe(
      'Luna Growth plan, monthly, 12 Oct – 11 Nov 2026',
    );
    expect(t.platformInvoice).toHaveLength(1);
  });

  it('is idempotent: a replay returns the same invoice and uses no number', async () => {
    const { db, service, t } = seeded();
    const a = await service.issueInvoiceForPayment(db as never, 'pay-1');
    const b = await service.issueInvoiceForPayment(db as never, 'pay-1');
    expect(b!.id).toBe(a!.id);
    expect(t.platformInvoice).toHaveLength(1);
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('encrypts the buyer legal name, GSTIN and address in the snapshot', async () => {
    const { db, service } = seeded();
    const inv = await service.issueInvoiceForPayment(db as never, 'pay-1');
    const stored = JSON.stringify(inv!.buyer);
    expect(stored).not.toContain('27AAPFU0939F1ZV');
    expect(stored).not.toContain('Masala Junction LLP');
    expect(stored).not.toContain('12 Hill Road');
    const view = taxInvoiceView(inv!, null);
    expect(view.buyer).toEqual({
      legalName: 'Masala Junction LLP',
      gstin: '27AAPFU0939F1ZV',
      addressLines: ['12 Hill Road', 'Mumbai 400001'],
      stateLine: 'State: 27 – Maharashtra',
    });
  });

  it('a Karnataka buyer is intra-state: CGST + SGST', async () => {
    const { db, service } = seeded({ gstin: '29AAACO1234A1Z2', state: '29' });
    const inv = await service.issueInvoiceForPayment(db as never, 'pay-1');
    expect(inv).toMatchObject({
      supplyType: 'intra',
      cgstPaise: 6_291,
      sgstPaise: 6_291,
      igstPaise: 0,
    });
    expect(taxInvoiceView(inv!, null).taxes).toEqual([
      { label: 'CGST @ 9%', amount: '62.91' },
      { label: 'SGST @ 9%', amount: '62.91' },
    ]);
  });

  it('B2C without a GSTIN uses the billing state', async () => {
    const { db, service } = seeded({ gstin: null, state: '07' });
    const inv = await service.issueInvoiceForPayment(db as never, 'pay-1');
    expect(inv).toMatchObject({
      b2b: false,
      buyerGstinState: null,
      placeOfSupplyState: '07',
      supplyType: 'inter',
    });
  });

  it('never invoices a Dodo charge while Dodo is merchant of record', async () => {
    const { db, service, t } = seeded({ gateway: 'dodo' });
    await expect(
      service.issueInvoiceForPayment(db as never, 'pay-1'),
    ).resolves.toBeNull();
    expect(t.platformInvoice).toHaveLength(0);
    // Decided at capture: flipping the env later never re-invoices it.
    process.env.DODO_MERCHANT_OF_RECORD = 'false';
    await expect(
      service.issueInvoiceForPayment(db as never, 'pay-1'),
    ).resolves.toBeNull();
  });

  it('refuses a non-INR charge before using a number', async () => {
    const { db, service, t } = seeded();
    t.subscriptionPayment[0].currency = 'USD';
    await expect(
      service.issueInvoiceForPayment(db as never, 'pay-1'),
    ).rejects.toThrow('only INR is invoiced');
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });

  it('skips failed and ₹0 payments', async () => {
    const { db, service, t } = seeded();
    t.subscriptionPayment[0].status = 'failed';
    await expect(
      service.issueInvoiceForPayment(db as never, 'pay-1'),
    ).resolves.toBeNull();
    t.subscriptionPayment[0].status = 'succeeded';
    t.subscriptionPayment[0].amountPaise = 0;
    await expect(
      service.issueInvoiceForPayment(db as never, 'pay-1'),
    ).resolves.toBeNull();
  });

  it('refuses an incomplete seller config before using a number', async () => {
    const { db, service, t } = seeded();
    delete process.env.PLATFORM_SELLER_GSTIN;
    await expect(
      service.issueInvoiceForPayment(db as never, 'pay-1'),
    ).rejects.toBeInstanceOf(PlatformInvoiceIssueError);
    expect(db.$queryRaw).not.toHaveBeenCalled();
    expect(t.platformInvoice).toHaveLength(0);
  });

  it('refuses billing details whose GSTIN state disagrees, without logging them', async () => {
    const { db, service } = seeded({ gstin: '27AAPFU0939F1ZV', state: '29' });
    const err = await service
      .issueInvoiceForPayment(db as never, 'pay-1')
      .catch((e) => e);
    expect(err).toBeInstanceOf(PlatformInvoiceIssueError);
    expect(String(err.message)).not.toContain('27AAPFU0939F1ZV');
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });
});

describe('fail closed on unreadable billing details (PII review)', () => {
  it.each(['production', 'development'])(
    'a GSTIN sealed under another key refuses to issue (%s), never a B2C invoice',
    async (nodeEnv) => {
      const prevEnv = process.env.NODE_ENV;
      process.env.FIELD_ENCRYPTION_KEY = 'b'.repeat(64);
      const { encryptField } = jest.requireActual(
        'src/lib/crypto/field-encryption',
      ) as typeof import('src/lib/crypto/field-encryption');
      const sealedElsewhere = encryptField('27AAPFU0939F1ZV');
      process.env.FIELD_ENCRYPTION_KEY = 'a'.repeat(64);
      process.env.NODE_ENV = nodeEnv;
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      try {
        const { db, service, t } = seeded();
        t.subscription[0].taxId = sealedElsewhere;
        await expect(
          service.issueInvoiceForPayment(db as never, 'pay-1'),
        ).rejects.toThrow('billing GSTIN could not be decrypted');
        expect(db.$queryRaw).not.toHaveBeenCalled();
        expect(t.platformInvoice).toHaveLength(0);
      } finally {
        process.env.NODE_ENV = prevEnv;
      }
    },
  );

  it('a stored B2B document whose GSTIN no longer opens is never rendered', async () => {
    const { db, service } = seeded();
    const inv = await service.issueInvoiceForPayment(db as never, 'pay-1');
    process.env.FIELD_ENCRYPTION_KEY = 'c'.repeat(64);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    expect(() => taxInvoiceView(inv!, null)).toThrow(PlatformInvoiceIssueError);
  });
});

describe('issueCreditNoteForRefund (BE-INV-07)', () => {
  async function invoiced() {
    const s = seeded();
    const invoice = await s.service.issueInvoiceForPayment(
      s.db as never,
      'pay-1',
    );
    return { ...s, invoice: invoice! };
  }
  const refund = (
    t: Record<string, Row[]>,
    id: string,
    amountPaise: number,
    at = new Date('2026-10-20T06:00:00Z'),
  ) =>
    t.subscriptionRefund.push({
      id,
      dodoRefundId: `r_${id}`,
      paymentId: 'pay-1',
      restaurantId: 'biz-1',
      amountPaise,
      refundedAt: at,
    });

  it('issues a linked, pro-rata credit note in its own series', async () => {
    const { db, service, t, invoice } = await invoiced();
    refund(t, 'rf-1', 41_241);
    const cn = await service.issueCreditNoteForRefund(db as never, 'rf-1');
    expect(cn).toMatchObject({
      kind: 'credit_note',
      number: 'OCCN/26-27/00001',
      originalInvoiceId: invoice.id,
      refundId: 'rf-1',
      supplyType: 'inter',
      taxablePaise: 34_950,
      igstPaise: 6_291,
      totalPaise: 41_241,
    });
    expect(cn!.buyer).toEqual(invoice.buyer);
    const view = taxInvoiceView(cn!, invoice);
    expect(view.kind).toBe('credit_note');
    expect(view.against).toBe('OC/26-27/000001 of 12 Oct 2026');
  });

  it('is idempotent per refund and never credits more than the invoice', async () => {
    const { db, service, t } = await invoiced();
    refund(t, 'rf-1', 60_000);
    const a = await service.issueCreditNoteForRefund(db as never, 'rf-1');
    const b = await service.issueCreditNoteForRefund(db as never, 'rf-1');
    expect(b!.id).toBe(a!.id);
    refund(t, 'rf-2', 22_483); // 1 paisa more than is left
    await expect(
      service.issueCreditNoteForRefund(db as never, 'rf-2'),
    ).rejects.toMatchObject({
      reason: 'EXCEEDS_INVOICE',
    });
    refund(t, 'rf-3', 22_482);
    const last = await service.issueCreditNoteForRefund(db as never, 'rf-3');
    const credits = t.platformInvoice.filter((d) => d.kind === 'credit_note');
    expect(credits.reduce((n, d) => n + d.totalPaise, 0)).toBe(82_482);
    expect(credits.reduce((n, d) => n + d.igstPaise, 0)).toBe(12_582);
    expect(last!.number).toBe('OCCN/26-27/00002');
  });

  it('refuses after 30 Nov of the next FY, before any write', async () => {
    const { db, service, t } = await invoiced();
    refund(t, 'rf-late', 1_000, new Date('2027-12-01T06:00:00Z'));
    const calls = (db.$queryRaw as jest.Mock).mock.calls.length;
    await expect(
      service.issueCreditNoteForRefund(db as never, 'rf-late'),
    ).rejects.toMatchObject({
      reason: 'WINDOW_CLOSED',
    });
    // Only the FOR UPDATE lock ran; no number was allocated.
    expect((db.$queryRaw as jest.Mock).mock.calls.length).toBe(calls + 1);
    expect(
      t.platformInvoice.filter((d) => d.kind === 'credit_note'),
    ).toHaveLength(0);
  });

  it('returns null for a refund of a payment we never invoiced', async () => {
    const { db, service, t } = seeded({ gateway: 'dodo' });
    refund(t, 'rf-1', 1_000);
    await expect(
      service.issueCreditNoteForRefund(db as never, 'rf-1'),
    ).resolves.toBeNull();
  });
});

describe('reads (BE-INV-08/09)', () => {
  it('the owner PDF is scoped to the business: another business gets 404', async () => {
    const { db, service } = seeded();
    const inv = await service.issueInvoiceForPayment(db as never, 'pay-1');
    await expect(
      service.pdfForBusiness('biz-2', inv!.id),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(db.platformInvoice.findFirst).toHaveBeenLastCalledWith({
      where: { id: inv!.id, restaurantId: 'biz-2' },
    });
    const { buffer, filename } = await service.pdfForBusiness('biz-1', inv!.id);
    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
    expect(filename).toBe('OC-26-27-000001.pdf');
  }, 30_000);

  it('the admin PDF writes a platform audit row without buyer details', async () => {
    const { db, service, t } = seeded();
    const inv = await service.issueInvoiceForPayment(db as never, 'pay-1');
    await service.adminPdf(inv!.id, {
      adminId: 'admin-1',
      ipAddress: '10.0.0.1',
    });
    expect(t.platformAuditLog).toHaveLength(1);
    expect(t.platformAuditLog[0]).toMatchObject({
      actorUserId: 'admin-1',
      action: 'platform_invoice.pdf_viewed',
      targetType: 'platform_invoice',
      targetId: inv!.id,
      restaurantId: 'biz-1',
    });
    expect(JSON.stringify(t.platformAuditLog[0])).not.toContain(
      '27AAPFU0939F1ZV',
    );
  }, 30_000);

  it('the admin list nets credit notes out of the totals', async () => {
    const { db, service, t } = seeded();
    await service.issueInvoiceForPayment(db as never, 'pay-1');
    t.subscriptionRefund.push({
      id: 'rf-1',
      dodoRefundId: 'r1',
      paymentId: 'pay-1',
      restaurantId: 'biz-1',
      amountPaise: 41_241,
      refundedAt: new Date('2026-10-20T06:00:00Z'),
    });
    await service.issueCreditNoteForRefund(db as never, 'rf-1');
    const list = await service.adminList({});
    expect(list.invoices.map((r) => r.number)).toEqual(
      expect.arrayContaining(['OC/26-27/000001', 'OCCN/26-27/00001']),
    );
    expect(list.totals).toEqual({
      count: 2,
      taxablePaise: 34_950,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 6_291,
      totalPaise: 41_241,
    });
    expect(JSON.stringify(list)).not.toContain('Masala Junction LLP');
  });

  it('the PDF view is deterministic from the snapshot', async () => {
    const { db, service } = seeded();
    const inv = await service.issueInvoiceForPayment(db as never, 'pay-1');
    process.env.PLATFORM_SELLER_LEGAL_NAME = 'Renamed Pvt Ltd';
    const a = taxInvoiceView(inv!, null);
    const b = taxInvoiceView(inv!, null);
    expect(a).toEqual(b);
    expect(a.seller.legalName).toBe('Example Labs Private Limited');
    expect(a.totalInWords).toBe(
      'Rupees eight hundred twenty-four and paise eighty-two only',
    );
    expect(a.placeOfSupply).toBe('27 – Maharashtra');
  });

  it('labels the supply period with an inclusive last day in IST', () => {
    expect(
      supplyPeriodLabel(
        new Date('2026-10-11T18:30:00Z'),
        new Date('2026-11-11T18:30:00Z'),
      ),
    ).toBe('12 Oct – 11 Nov 2026');
  });
});
