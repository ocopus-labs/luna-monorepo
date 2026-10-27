import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { gstinCheckCharacter } from '@ocopus/domain';
import { formatAckDate } from 'src/lib/einvoice';
import {
  EinvoiceDocumentsService,
  scrubPortalError,
  signedMatches,
} from './einvoice-documents.service';
import { MANUAL_UPLOAD_PROVIDER } from './irp/irp-provider';

/**
 * RX-24 unit rules of the bulk e-invoice service (the export → import round
 * trip runs on pos_test in test/einvoice-bulk.e2e-spec.ts and the retail
 * golden net).
 */

const BIZ = 'biz-1';
const gstin = (first14: string) => first14 + gstinCheckCharacter(first14);
const G = gstin('27AAPFU0939F1Z');
const BUYER = gstin('27AAACR5055K1Z');
const IRN = 'a'.repeat(64);
const text = (q: Prisma.Sql) => q.sql.replace(/\s+/g, ' ');

const taxOn = (over: object = {}) => ({
  enabled: true,
  regime: 'gst_india',
  registrationNumber: G,
  gstConfig: { eInvoiceEnabled: true },
  ...over,
});

function build(
  opts: {
    tax?: object;
    doc?: object | null;
    order?: object | null;
    customers?: object[];
    siblings?: object[];
    members?: object[];
    executed?: number;
  } = {},
) {
  const executes: Prisma.Sql[] = [];
  const prisma = {
    business: {
      findUnique: jest.fn().mockResolvedValue({
        ownerId: 'owner',
        franchiseId: null,
        franchiseRelation: null,
        settings: { tax: taxOn() },
      }),
      findMany: jest.fn(
        (args: { where: { id?: { in?: string[] }; OR?: unknown } }) => {
          if (args.where.OR) return Promise.resolve(opts.siblings ?? []);
          const ids = args.where.id?.in ?? [];
          return Promise.resolve(
            ids.map((id) => ({
              id,
              name: id,
              type: 'retail',
              timezone: 'Asia/Kolkata',
              ownerId: 'owner',
              address: {},
              settings: { tax: taxOn() },
              status: id === 'sib-closing' ? 'deleted' : 'active',
              enabledFeatures: id === 'sib-off' ? [] : ['einvoice'],
            })),
          );
        },
      ),
    },
    businessUser: { findMany: jest.fn().mockResolvedValue(opts.members ?? []) },
    einvoiceDocument: {
      findFirst: jest.fn().mockResolvedValue(opts.doc ?? null),
      update: jest.fn(),
      upsert: jest.fn(),
    },
    order: {
      findFirst: jest.fn((args: { where: { irn?: string } }) =>
        Promise.resolve(args.where.irn ? null : (opts.order ?? null)),
      ),
    },
    customer: { findMany: jest.fn().mockResolvedValue(opts.customers ?? []) },
    auditLog: { create: jest.fn() },
    $executeRaw: jest.fn((q: Prisma.Sql) => {
      executes.push(q);
      return Promise.resolve(opts.executed ?? 1);
    }),
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
    fn(prisma),
  );
  const taxService = {
    getSettings: jest.fn().mockResolvedValue(opts.tax ?? taxOn()),
  };
  const svc = new EinvoiceDocumentsService(
    prisma as never,
    taxService as never,
  );
  return { svc, prisma, executes };
}

describe('EinvoiceDocumentsService: scope', () => {
  it('refuses without a valid GSTIN, GST or e-invoicing on (EINVOICE_NO_GSTIN)', async () => {
    for (const tax of [
      taxOn({ registrationNumber: '27AAPFU0939F1ZX' }),
      taxOn({ enabled: false }),
      taxOn({ regime: 'vat' }),
      taxOn({ gstConfig: { eInvoiceEnabled: false } }),
    ]) {
      await expect(
        build({ tax }).svc.documents(BIZ, 'owner', {
          from: '2026-10-01',
          to: '2026-10-31',
        }),
      ).rejects.toMatchObject({ response: { code: 'EINVOICE_NO_GSTIN' } });
    }
  });

  it('refuses a bad or over-long range (EINVOICE_RANGE_INVALID)', async () => {
    const { svc } = build();
    for (const range of [
      { from: '2026-10-31', to: '2026-10-01' },
      { from: '2026-01-01', to: '2026-12-31' },
      { from: '25/10/2026', to: '2026-10-31' },
    ]) {
      await expect(svc.documents(BIZ, 'owner', range)).rejects.toMatchObject({
        response: { code: 'EINVOICE_RANGE_INVALID' },
      });
    }
  });

  it('includes a same-GSTIN sibling only where the caller is its owner or an active MANAGER+', async () => {
    const t = build({
      siblings: [
        {
          id: 'sib-owned',
          name: 'Owned',
          ownerId: 'caller',
          settings: { tax: taxOn() },
        },
        {
          id: 'sib-managed',
          name: 'Managed',
          ownerId: 'owner',
          settings: { tax: taxOn() },
        },
        {
          id: 'sib-other',
          name: 'Other',
          ownerId: 'owner',
          settings: { tax: taxOn() },
        },
        // Owned, but the einvoice feature is off / the outlet is closing.
        {
          id: 'sib-off',
          name: 'Off',
          ownerId: 'caller',
          settings: { tax: taxOn() },
        },
        {
          id: 'sib-closing',
          name: 'Closing',
          ownerId: 'caller',
          settings: { tax: taxOn() },
        },
      ],
      members: [{ businessId: 'sib-managed' }],
    });
    // Stop after the scope is known.
    jest
      .spyOn(t.svc as never, 'candidates' as never)
      .mockResolvedValue([] as never);
    const view = await t.svc.documents(BIZ, 'caller', {
      from: '2026-10-01',
      to: '2026-10-31',
    });
    expect(view.outlets.map((o) => o.id)).toEqual([
      BIZ,
      'sib-owned',
      'sib-managed',
    ]);
    expect(t.prisma.businessUser.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: 'caller',
          status: 'active',
          businessId: {
            in: [
              'sib-owned',
              'sib-managed',
              'sib-other',
              'sib-off',
              'sib-closing',
            ],
          },
        }),
      }),
    );
  });

  it('is manual upload unless a GSP provider is bound', () => {
    expect(build().svc.mode).toBe(MANUAL_UPLOAD_PROVIDER.mode);
  });
});

describe('EinvoiceDocumentsService.requestCancel', () => {
  const now = new Date('2026-10-25T12:00:00Z');
  const generated = { id: 'd1', status: 'generated', orderId: 'o1' };

  it('marks a generated IRN for cancellation within 24 h, remark scrubbed, with an audit row', async () => {
    const t = build({
      doc: { ...generated, ackDate: new Date('2026-10-24T13:00:00Z') },
    });
    const r = await t.svc.requestCancel(
      BIZ,
      'u1',
      'd1',
      { reason: '3', remark: 'call 9811122233 or a@b.in' },
      now,
    );
    expect(r).toEqual({
      id: 'd1',
      status: 'cancel_requested',
      cancellableUntil: '2026-10-25T13:00:00.000Z',
    });
    expect(t.prisma.einvoiceDocument.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'd1', businessId: BIZ } }),
    );
    expect(t.prisma.einvoiceDocument.update).toHaveBeenCalledWith({
      where: { id: 'd1' },
      data: expect.objectContaining({
        status: 'cancel_requested',
        cancelReason: '3',
        cancelRemark: 'call [number] or [email]',
      }),
    });
    expect(t.prisma.auditLog.create).toHaveBeenCalled();
  });

  it('refuses after 24 h, for a document without an IRN, and for another business', async () => {
    await expect(
      build({
        doc: { ...generated, ackDate: new Date('2026-10-24T11:59:00Z') },
      }).svc.requestCancel(BIZ, 'u1', 'd1', { reason: '1' }, now),
    ).rejects.toMatchObject({
      response: { code: 'EINVOICE_CANCEL_WINDOW_CLOSED' },
    });
    await expect(
      build({
        doc: { ...generated, status: 'exported', ackDate: null },
      }).svc.requestCancel(BIZ, 'u1', 'd1', { reason: '1' }, now),
    ).rejects.toMatchObject({ response: { code: 'EINVOICE_NOT_CANCELLABLE' } });
    await expect(
      build({ doc: null }).svc.requestCancel(
        BIZ,
        'u1',
        'd1',
        { reason: '1' },
        now,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('EinvoiceDocumentsService.recordIrn (manual paste)', () => {
  const b2bOrder = {
    id: 'o1',
    irn: null,
    einvoiceStatus: 'pending',
    invoiceNumber: 'INV2627/000001',
    invoicedAt: new Date('2026-10-25T06:00:00Z'),
    createdAt: new Date('2026-10-25T06:00:00Z'),
    paymentStatus: 'paid',
    customerId: 'c1',
    taxRegime: 'regular',
    pricing: { total: 1050 },
    business: { timezone: 'Asia/Kolkata', settings: { tax: taxOn() } },
  };
  const buyer = [
    { id: 'c1', name: 'Shree Traders', taxId: BUYER, address: null },
  ];

  it('records the IRN lower-cased: the order generated (raw SQL, tenant-scoped), a manual document row, an audit row', async () => {
    const t = build({ order: b2bOrder, customers: buyer });
    const r = await t.svc.recordIrn(
      BIZ,
      'o1',
      { irn: ` ${'A'.repeat(64)} `, ackNo: '112610000000001' },
      'u1',
    );
    expect(r).toEqual({ id: 'o1', irn: IRN, einvoiceStatus: 'generated' });
    expect(text(t.executes[0])).toContain("einvoice_status = 'generated'");
    expect(t.executes[0].values).toEqual(
      expect.arrayContaining([IRN, 'o1', BIZ]),
    );
    expect(t.prisma.einvoiceDocument.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          businessId_sourceKind_sourceId: {
            businessId: BIZ,
            sourceKind: 'order',
            sourceId: 'o1',
          },
        },
        create: expect.objectContaining({
          status: 'generated',
          origin: 'manual',
          irn: IRN,
          sellerGstin: G,
          docType: 'INV',
          docNumber: 'INV2627/000001',
        }),
      }),
    );
    expect(t.prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'tax.einvoice_irn_recorded',
        businessId: BIZ,
      }),
    });
  });

  it('refuses a malformed IRN, and an order that is not a B2B invoice waiting for one', async () => {
    await expect(
      build({ order: b2bOrder, customers: buyer }).svc.recordIrn(
        BIZ,
        'o1',
        { irn: 'abc' },
        'u1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    for (const [order, customers] of [
      [{ ...b2bOrder, invoiceNumber: null, paymentStatus: 'pending' }, buyer],
      [
        { ...b2bOrder, irn: 'b'.repeat(64), einvoiceStatus: 'generated' },
        buyer,
      ],
      [{ ...b2bOrder, taxRegime: 'ecom_9_5' }, buyer],
      [b2bOrder, [{ ...buyer[0], taxId: 'ABCDE1234F' }]],
    ] as const) {
      await expect(
        build({ order, customers: [...customers] }).svc.recordIrn(
          BIZ,
          'o1',
          { irn: IRN },
          'u1',
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    }
    const raced = build({ order: b2bOrder, customers: buyer, executed: 0 });
    await expect(
      raced.svc.recordIrn(BIZ, 'o1', { irn: IRN }, 'u1'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(raced.prisma.einvoiceDocument.upsert).not.toHaveBeenCalled();
  });

  it('answers a retry of a recording that worked the same', async () => {
    const t = build({
      order: { ...b2bOrder, irn: IRN, einvoiceStatus: 'generated' },
    });
    await expect(
      t.svc.recordIrn(BIZ, 'o1', { irn: IRN }, 'u1'),
    ).resolves.toEqual({
      id: 'o1',
      irn: IRN,
      einvoiceStatus: 'generated',
    });
    expect(t.executes).toHaveLength(0);
  });
});

describe('formatAckDate', () => {
  it('prints the acknowledgement in India time', () => {
    expect(formatAckDate(new Date('2026-10-25T09:48:00Z'))).toBe(
      '25-10-2026 15:18',
    );
    expect(formatAckDate(null)).toBeNull();
  });
});

describe('signedMatches (the signed QR is this document’s)', () => {
  const doc = {
    irn: IRN,
    docNumber: 'INV2627/000001',
    docType: 'INV',
    payloadTotal: new Prisma.Decimal(1050),
  };
  const qr = (over: object = {}) => ({
    SellerGstin: G,
    DocNo: 'INV2627/000001',
    DocTyp: 'INV',
    TotInvVal: 1050,
    Irn: IRN,
    ...over,
  });

  it('accepts its own QR and refuses another IRN, number, type, supplier or value', () => {
    expect(signedMatches(qr(), doc, G)).toBe(true);
    expect(signedMatches(qr({ Irn: 'b'.repeat(64) }), doc, G)).toBe(false);
    expect(signedMatches(qr({ DocNo: 'INV2627/000002' }), doc, G)).toBe(false);
    expect(signedMatches(qr({ DocTyp: 'CRN' }), doc, G)).toBe(false);
    expect(signedMatches(qr({ SellerGstin: BUYER }), doc, G)).toBe(false);
    expect(signedMatches(qr({ TotInvVal: 1049.98 }), doc, G)).toBe(false);
    // A signed invoice carries the same facts nested.
    expect(
      signedMatches(
        {
          Irn: IRN,
          DocDtls: { No: 'INV2627/000001', Typ: 'INV' },
          ValDtls: { TotInvVal: 1050 },
        },
        doc,
        G,
      ),
    ).toBe(true);
  });
});

describe('scrubPortalError', () => {
  it('masks GSTINs, emails and phone numbers in the portal text', () => {
    expect(
      scrubPortalError(
        `3028: GSTIN - ${BUYER} is not present; mail a@b.in or call +91 98111 22233`,
      ),
    ).toBe(
      '3028: GSTIN - [gstin] is not present; mail [email] or call [number]',
    );
  });
});

describe('recordIrn with a pasted signed QR', () => {
  it('refuses a QR that is not this invoice’s (EINVOICE_QR_MISMATCH) and writes nothing', async () => {
    const order = {
      id: 'o1',
      irn: null,
      einvoiceStatus: 'pending',
      invoiceNumber: 'INV2627/000001',
      invoicedAt: new Date('2026-10-25T06:00:00Z'),
      createdAt: new Date('2026-10-25T06:00:00Z'),
      paymentStatus: 'paid',
      customerId: 'c1',
      taxRegime: 'regular',
      pricing: { total: 1050 },
      business: { timezone: 'Asia/Kolkata', settings: { tax: taxOn() } },
    };
    const customers = [
      { id: 'c1', name: 'Shree Traders', taxId: BUYER, address: null },
    ];
    const b64 = (o: object) =>
      Buffer.from(JSON.stringify(o)).toString('base64url');
    const jwt = (data: object) =>
      `${b64({ alg: 'RS256' })}.${b64({ data: JSON.stringify(data) })}.c2ln`;
    const other = jwt({
      Irn: IRN,
      DocNo: 'INV2627/000002',
      DocTyp: 'INV',
      TotInvVal: 1050,
      SellerGstin: G,
    });
    for (const signedQrCode of [other, 'not-a-jwt']) {
      const t = build({ order, customers });
      await expect(
        t.svc.recordIrn(BIZ, 'o1', { irn: IRN, signedQrCode }, 'u1'),
      ).rejects.toMatchObject({ response: { code: 'EINVOICE_QR_MISMATCH' } });
      expect(t.executes).toHaveLength(0);
    }
    const ok = build({ order, customers });
    const mine = jwt({
      Irn: IRN,
      DocNo: 'INV2627/000001',
      DocTyp: 'INV',
      TotInvVal: 1050,
      SellerGstin: G,
    });
    await expect(
      ok.svc.recordIrn(BIZ, 'o1', { irn: IRN, signedQrCode: mine }, 'u1'),
    ).resolves.toMatchObject({ einvoiceStatus: 'generated' });
  });
});

describe('importResponse cancellations (QA-F3: cancelling stays MANAGER+)', () => {
  const file = {
    buffer: Buffer.from(
      JSON.stringify([{ Irn: IRN, CancelDate: '2026-10-25 18:00:00' }]),
    ),
    originalname: 'cancel.json',
  };
  const doc = (status: string) => ({
    id: 'doc-1',
    businessId: BIZ,
    sourceKind: 'order',
    sourceId: 'o1',
    orderId: 'o1',
    docType: 'INV',
    docNumber: 'INV2627/000001',
    docDate: new Date('2026-10-25T00:00:00Z'),
    status,
    irn: IRN,
    ackNo: null,
    ackDate: null,
    origin: 'bulk',
    signedQrCode: null,
    payloadTotal: null,
  });
  const accountant = [{ businessId: BIZ, role: 'accountant' }];

  it('an ACCOUNTANT’s file can’t cancel a generated IRN', async () => {
    const t = build({ doc: doc('generated'), members: accountant });
    const r = await t.svc.importResponse(BIZ, 'acct', file);
    expect(r.results[0]).toMatchObject({
      outcome: 'error',
      error: 'cancel_not_requested',
    });
    expect(t.prisma.einvoiceDocument.update).not.toHaveBeenCalled();
  });

  it('an ACCOUNTANT confirms one a manager marked; a manager’s file cancels outright', async () => {
    const marked = build({ doc: doc('cancel_requested'), members: accountant });
    const a = await marked.svc.importResponse(BIZ, 'acct', file);
    expect(a.results[0]).toMatchObject({ outcome: 'cancelled' });
    const mgr = build({
      doc: doc('generated'),
      members: [{ businessId: BIZ, role: 'manager' }],
    });
    const b = await mgr.svc.importResponse(BIZ, 'mgr', file);
    expect(b.results[0]).toMatchObject({ outcome: 'cancelled' });
  });
});
