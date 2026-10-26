/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- jest mock calls are read loosely */
import { Prisma } from '@prisma/client';
import { gstinCheckCharacter } from '@ocopus/domain';
import { openText } from 'src/lib/crypto/contact-seal';
import { EwayBillService } from './eway-bill.service';
import { sealTransport } from './eway-bill-shared';
import { MANUAL_EWB_PROVIDER } from './ewb/ewb-provider';

/**
 * RX-25 unit rules of the e-way bill service (the export → import round
 * trip runs on pos_test in test/eway-bill-bulk.e2e-spec.ts and the retail
 * golden net): scope, thresholds, transport, import, cancel, manual.
 */

const BIZ = 'biz-1';
const gstin = (first14: string) => first14 + gstinCheckCharacter(first14);
const G = gstin('27AAPFU0939F1Z');
const BUYER_MH = gstin('27AAACR5055K1Z');
const BUYER_KA = gstin('29AAACR5055K1Z');
const EWB = '271008683051';
const text = (q: Prisma.Sql) => q.sql.replace(/\s+/g, ' ');

const taxOn = (over: object = {}) => ({
  enabled: true,
  regime: 'gst_india',
  registrationNumber: G,
  gstConfig: { eInvoiceEnabled: false },
  ...over,
});

/** An invoice of `total` rupees, goods (HSN 6205) at 5 %, intra or inter. */
function invoice(id: string, total: number, inter = false, over: object = {}) {
  const taxable = Math.round((total / 1.05) * 100) / 100;
  const tax = Math.round((total - taxable) * 100) / 100;
  const half = Math.round((tax / 2) * 100) / 100;
  return {
    id,
    invoiceNumber: `INV2627/${id}`,
    invoicedAt: new Date('2026-10-25T06:00:00Z'),
    createdAt: new Date('2026-10-25T06:00:00Z'),
    customerId: inter ? 'cust-ka' : 'cust-mh',
    irn: null,
    items: [{ id: 'l1', quantity: 10 }],
    pricing: {
      total,
      taxBreakdown: {
        items: [
          {
            itemId: 'l1',
            itemName: 'Shirt',
            taxCode: '6205',
            taxableValue: taxable,
            taxRate: 5,
            components: inter
              ? [{ name: 'IGST', rate: 5, amount: tax }]
              : [
                  { name: 'CGST', rate: 2.5, amount: half },
                  { name: 'SGST', rate: 2.5, amount: tax - half },
                ],
          },
        ],
      },
    },
    ...over,
  };
}

function build(
  opts: {
    tax?: object;
    orders?: object[];
    docs?: object[];
    siblings?: object[];
    members?: object[];
    executed?: number;
  } = {},
) {
  const executes: Prisma.Sql[] = [];
  const docs = [...(opts.docs ?? [])] as Array<Record<string, unknown>>;
  const prisma = {
    // RX-11: the transfer source (no transfers in these cases).
    stockTransfer: { findMany: jest.fn().mockResolvedValue([]) },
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
              address: {
                street: '12 MG Road',
                city: 'Pune',
                postalCode: '411001',
              },
              settings: { tax: taxOn() },
              status: 'active',
              enabledFeatures: id === 'sib-off' ? [] : ['einvoice'],
            })),
          );
        },
      ),
    },
    businessUser: { findMany: jest.fn().mockResolvedValue(opts.members ?? []) },
    order: {
      findMany: jest.fn(
        (args: {
          where: { invoiceNumber?: unknown; id?: { in: string[] } };
        }) => {
          const all = (opts.orders ?? []) as Array<{
            id: string;
            invoiceNumber: string;
          }>;
          if (typeof args.where.invoiceNumber === 'string') {
            return Promise.resolve(
              all
                .filter((o) => o.invoiceNumber === args.where.invoiceNumber)
                .map((o) => ({ id: o.id, businessId: BIZ })),
            );
          }
          const ids = args.where.id?.in;
          return Promise.resolve(
            ids ? all.filter((o) => ids.includes(o.id)) : all,
          );
        },
      ),
      findFirst: jest.fn((args: { where: { id: string } }) => {
        const o = (opts.orders ?? []).find(
          (x) => (x as { id: string }).id === args.where.id,
        );
        return Promise.resolve(
          o ? { id: args.where.id, businessId: BIZ } : null,
        );
      }),
    },
    customer: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'cust-mh',
          name: 'Shree Traders',
          taxId: BUYER_MH,
          address: { street: '4 Laxmi Rd', city: 'Pune', postalCode: '411002' },
        },
        {
          id: 'cust-ka',
          name: 'KA Traders',
          taxId: BUYER_KA,
          address: {
            street: '1 MG Rd',
            city: 'Bengaluru',
            postalCode: '560001',
          },
        },
      ]),
    },
    ewayBillDocument: {
      findMany: jest.fn((args: { where: Record<string, unknown> }) => {
        const w = args.where;
        return Promise.resolve(
          docs.filter(
            (d) =>
              (!w.docNumber || d.docNumber === w.docNumber) &&
              (!w.status || d.status === w.status),
          ),
        );
      }),
      findFirst: jest.fn((args: { where: Record<string, unknown> }) => {
        const w = args.where;
        const hit = docs.find(
          (d) =>
            (w.id === undefined || d.id === w.id) &&
            (w.ewbNo === undefined || d.ewbNo === w.ewbNo) &&
            !(w.id && typeof w.id === 'object'),
        );
        if (w.id && typeof w.id === 'object') {
          const not = (w.id as { not: string }).not;
          return Promise.resolve(
            docs.find((d) => d.ewbNo === w.ewbNo && d.id !== not) ?? null,
          );
        }
        return Promise.resolve(hit ?? null);
      }),
      findUnique: jest.fn(() => Promise.resolve(docs[0] ?? null)),
      create: jest.fn((args: { data: object }) =>
        Promise.resolve({
          id: 'new-doc',
          status: 'draft',
          partBPending: false,
          ...args.data,
        }),
      ),
      update: jest.fn((args: { data: Record<string, unknown> }) =>
        Promise.resolve({
          id: (docs[0]?.id as string) ?? 'doc-1',
          status: (args.data.status as string) ?? docs[0]?.status,
          partBPending:
            (args.data.partBPending as boolean) ??
            docs[0]?.partBPending ??
            false,
        }),
      ),
      updateMany: jest.fn(
        (args: {
          where?: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          if (docs[0]) Object.assign(docs[0], args.data);
          return Promise.resolve({ count: 1 });
        },
      ),
      findFirstOrThrow: jest.fn(() => {
        const d = docs[0] ?? {};
        return Promise.resolve({
          id: (d.id as string) ?? 'doc-1',
          status: d.status,
          partBPending: d.partBPending ?? false,
        });
      }),
      upsert: jest.fn().mockResolvedValue({ id: 'doc-1', businessId: BIZ }),
    },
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
  const svc = new EwayBillService(prisma as never, taxService as never);
  return { svc, prisma, executes };
}

const RANGE = { from: '2026-10-01', to: '2026-10-31' };

describe('EwayBillService: scope and thresholds', () => {
  it('uses the manual-upload provider by default', () => {
    expect(build().svc.mode).toBe(MANUAL_EWB_PROVIDER.mode);
  });

  it('refuses without GST and a valid GSTIN (EWAY_BILL_NO_GSTIN), but not without e-invoicing', async () => {
    for (const tax of [
      taxOn({ registrationNumber: '27AAPFU0939F1ZX' }),
      taxOn({ enabled: false }),
      taxOn({ regime: 'vat' }),
    ]) {
      await expect(
        build({ tax }).svc.documents(BIZ, 'owner', RANGE),
      ).rejects.toMatchObject({
        response: { code: 'EWAY_BILL_NO_GSTIN' },
      });
    }
    await expect(
      build().svc.documents(BIZ, 'owner', RANGE),
    ).resolves.toBeDefined();
  });

  it('refuses a bad range (EWAY_BILL_RANGE_INVALID)', async () => {
    await expect(
      build().svc.documents(BIZ, 'owner', {
        from: '2026-01-01',
        to: '2026-12-31',
      }),
    ).rejects.toMatchObject({ response: { code: 'EWAY_BILL_RANGE_INVALID' } });
  });

  it('lists only invoices above the state threshold: MH ₹1 L within, ₹50 k across', async () => {
    const { svc } = build({
      orders: [
        invoice('000001', 60_000), // MH→MH, under ₹1 L
        invoice('000002', 120_000), // MH→MH, over ₹1 L
        invoice('000003', 60_000, true), // MH→KA, over ₹50 k
        invoice('000004', 40_000, true), // MH→KA, under ₹50 k
      ],
    });
    const view = await svc.documents(BIZ, 'owner', RANGE);
    expect(view.documents.map((d) => d.docNumber)).toEqual([
      'INV2627/000002',
      'INV2627/000003',
    ]);
    expect(view.documents[0]).toMatchObject({
      required: true,
      interState: false,
      threshold: 100_000,
      status: 'pending',
      channel: 'ewb_portal',
      problems: expect.arrayContaining([
        'distance_missing',
        'transport_missing',
      ]),
    });
    expect(view.documents[1]).toMatchObject({
      interState: true,
      threshold: 50_000,
    });
    // No buyer data reaches the screen.
    expect(JSON.stringify(view)).not.toMatch(
      /Shree|KA Traders|Laxmi|AAACR5055K/,
    );
    const all = await svc.documents(BIZ, 'owner', { ...RANGE, all: true });
    expect(all.documents).toHaveLength(4);
    expect(
      all.documents.find((d) => d.docNumber === 'INV2627/000001'),
    ).toMatchObject({
      required: false,
    });
  });

  it('a GSTIN on e-invoicing takes the IRP channel and only checks the transport', async () => {
    const { svc } = build({
      tax: taxOn({ gstConfig: { eInvoiceEnabled: true } }),
      orders: [invoice('000002', 120_000, false, { irn: 'a'.repeat(64) })],
    });
    const [doc] = (await svc.documents(BIZ, 'owner', RANGE)).documents;
    expect(doc).toMatchObject({ channel: 'irp', byIrn: true });
    expect(doc.problems).toEqual(['distance_missing', 'transport_missing']);
  });

  it('includes a same-GSTIN sibling only where the caller is its owner or an active MANAGER+', async () => {
    const t = build({
      siblings: [
        {
          id: 'sib-a',
          name: 'A',
          ownerId: 'someone',
          settings: { tax: taxOn() },
        },
        {
          id: 'sib-off',
          name: 'Off',
          ownerId: 'owner',
          settings: { tax: taxOn() },
        },
      ],
      members: [{ businessId: 'sib-a' }],
    });
    const view = await t.svc.documents(BIZ, 'mgr', RANGE);
    expect(t.prisma.businessUser.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: 'mgr', status: 'active' }),
      }),
    );
    // sib-off is the caller's? No: owner is "owner", caller "mgr"; and its feature is off.
    expect(view.outlets.map((o) => o.id)).toEqual([BIZ, 'sib-a']);
  });
});

describe('EwayBillService: what counts toward the threshold', () => {
  it('an untaxed delivery fee counts: goods ₹49,800 + ₹500 fee inter-state is required', async () => {
    const goods = invoice('000010', 49_800, true);
    const withFee = {
      ...goods,
      pricing: { ...goods.pricing, total: 50_300, deliveryFee: 500 },
    };
    const { svc } = build({ orders: [withFee] });
    const [doc] = (await svc.documents(BIZ, 'owner', RANGE)).documents;
    expect(doc).toMatchObject({
      required: true,
      consignmentValue: 50_300,
      threshold: 50_000,
    });
    // Without the fee, the same goods are under the limit.
    const none = build({ orders: [goods] });
    expect(
      (await none.svc.documents(BIZ, 'owner', RANGE)).documents,
    ).toHaveLength(0);
  });

  it('a cancelled order stays listed only while its e-way bill stands', async () => {
    const cancelled = invoice('000011', 120_000, false, {
      status: 'cancelled',
    });
    const live = build({
      orders: [cancelled],
      docs: [
        {
          id: 'doc-1',
          businessId: BIZ,
          sourceKind: 'order',
          sourceId: '000011',
          status: 'generated',
          channel: 'ewb_portal',
          ewbNo: EWB,
          ewbDate: new Date(),
          transport: null,
          partBPending: false,
        },
      ],
    });
    const [doc] = (await live.svc.documents(BIZ, 'owner', RANGE)).documents;
    expect(doc).toMatchObject({ orderCancelled: true, cancellable: true });
    const gone = build({ orders: [cancelled] });
    expect(
      (await gone.svc.documents(BIZ, 'owner', RANGE)).documents,
    ).toHaveLength(0);
  });
});

describe('EwayBillService: transport', () => {
  const draftDoc = (over: object = {}) => ({
    id: 'doc-1',
    businessId: BIZ,
    sourceKind: 'order',
    sourceId: '000002',
    status: 'draft',
    channel: 'ewb_portal',
    ewbNo: null,
    ewbDate: null,
    validUntil: null,
    distanceKm: 18,
    transport: sealTransport({
      mode: '1',
      vehicleNo: 'MH12AB1234',
      vehicleType: 'R',
    }),
    partBPending: false,
    partBReason: null,
    lastError: null,
    ...over,
  });

  it('refuses invalid details before touching anything (EWAY_BILL_TRANSPORT_INVALID)', async () => {
    const t = build({ orders: [invoice('000002', 120_000)] });
    await expect(
      t.svc.saveTransport(BIZ, 'owner', 'order', '000002', {
        distanceKm: 4500,
        mode: '1',
        vehicleNo: 'X1',
      }),
    ).rejects.toMatchObject({
      response: {
        code: 'EWAY_BILL_TRANSPORT_INVALID',
        details: { problems: ['distance_too_far', 'vehicle_invalid'] },
      },
    });
    expect(t.prisma.ewayBillDocument.create).not.toHaveBeenCalled();
  });

  it('saves a draft with the vehicle encrypted, never plaintext', async () => {
    const saved = process.env.FIELD_ENCRYPTION_KEY;
    process.env.FIELD_ENCRYPTION_KEY = 'ab'.repeat(32);
    try {
      await saveDraft();
    } finally {
      if (saved === undefined) delete process.env.FIELD_ENCRYPTION_KEY;
      else process.env.FIELD_ENCRYPTION_KEY = saved;
    }
  });

  async function saveDraft() {
    const t = build({ orders: [invoice('000002', 120_000)] });
    t.prisma.ewayBillDocument.findUnique.mockResolvedValueOnce(null);
    await t.svc.saveTransport(BIZ, 'owner', 'order', '000002', {
      distanceKm: 18,
      mode: '1',
      vehicleNo: 'mh 12 ab 1234',
      transporterName: 'Ramesh Transport',
    });
    const data = t.prisma.ewayBillDocument.create.mock.calls[0][0]
      .data as Record<string, string>;
    expect(data).toMatchObject({
      businessId: BIZ,
      sourceKind: 'order',
      sourceId: '000002',
      status: 'draft',
      channel: 'ewb_portal',
      distanceKm: 18,
      sellerGstin: G,
      docNumber: 'INV2627/000002',
    });
    expect(data.transport).not.toMatch(/MH12AB1234|Ramesh/);
    expect(JSON.parse(openText(data.transport)!)).toMatchObject({
      mode: '1',
      vehicleNo: 'MH12AB1234',
      transporterName: 'Ramesh Transport',
    });
    expect(t.prisma.auditLog.create.mock.calls[0][0].data.details).toEqual({
      documentId: 'new-doc',
      orderId: '000002',
      partBPending: false,
    });
  }

  it('after the number exists, a new vehicle waits for the Part-B file (Part-A stays)', async () => {
    const t = build({
      orders: [invoice('000002', 120_000)],
      docs: [draftDoc({ status: 'generated', ewbNo: EWB })],
    });
    const out = await t.svc.saveTransport(BIZ, 'owner', 'order', '000002', {
      distanceKm: 999,
      mode: '1',
      vehicleNo: 'MH14CD9876',
      partBReason: '1',
    });
    const data = t.prisma.ewayBillDocument.updateMany.mock.calls[0][0].data;
    expect(data).toMatchObject({ partBPending: true, partBReason: '1' });
    expect(data.distanceKm).toBeUndefined();
    expect(data.status).toBeUndefined();
    expect(out.partBPending).toBe(true);
  });

  it('a cancelled bill starts again as a draft (its replacement)', async () => {
    const t = build({
      orders: [invoice('000002', 120_000)],
      docs: [draftDoc({ status: 'cancelled', ewbNo: EWB })],
    });
    await t.svc.saveTransport(BIZ, 'owner', 'order', '000002', {
      distanceKm: 20,
      mode: '1',
      vehicleNo: 'MH14CD9876',
    });
    const call = t.prisma.ewayBillDocument.updateMany.mock.calls[0][0];
    expect(call.where).toEqual({ id: 'doc-1', businessId: BIZ });
    expect(call.data).toMatchObject({
      status: 'draft',
      ewbNo: null,
      validUntil: null,
      cancelledAt: null,
      distanceKm: 20,
    });
    expect(
      t.prisma.auditLog.create.mock.calls[0][0].data.details,
    ).toMatchObject({
      replaces: EWB,
    });
  });

  it('a bill being cancelled is locked (EWAY_BILL_LOCKED)', async () => {
    const t = build({
      orders: [invoice('000002', 120_000)],
      docs: [draftDoc({ status: 'cancel_requested', ewbNo: EWB })],
    });
    await expect(
      t.svc.saveTransport(BIZ, 'owner', 'order', '000002', {
        distanceKm: 18,
        mode: '1',
        vehicleNo: 'MH14CD9876',
      }),
    ).rejects.toMatchObject({ response: { code: 'EWAY_BILL_LOCKED' } });
  });

  it('an order that is not a B2B invoice of this GSTIN is a 404', async () => {
    const t = build({ orders: [] });
    await expect(
      t.svc.saveTransport(BIZ, 'owner', 'order', 'nope', {
        distanceKm: 18,
        mode: '1',
        vehicleNo: 'MH14CD9876',
      }),
    ).rejects.toMatchObject({
      response: { code: 'EWAY_BILL_DOCUMENT_NOT_FOUND' },
    });
  });
});

describe('EwayBillService: import', () => {
  const exported = (over: object = {}) => ({
    id: 'doc-1',
    businessId: BIZ,
    sourceKind: 'order',
    sourceId: 'o-1',
    orderId: 'o-1',
    docType: 'INV',
    docNumber: 'INV2627/000002',
    status: 'exported',
    ewbNo: null,
    validUntil: null,
    distanceKm: 18,
    transport: sealTransport({
      mode: '1',
      vehicleNo: 'MH12AB1234',
      vehicleType: 'R',
    }),
    partBPending: false,
    payloadTotal: new Prisma.Decimal('120000.00'),
    ...over,
  });
  const file = (rows: object[]) => ({
    buffer: Buffer.from(JSON.stringify(rows)),
    originalname: 'result.json',
  });

  it('records the number and validity, sets the order tenant-scoped, writes by id and outlet', async () => {
    const t = build({ docs: [exported()] });
    const out = await t.svc.importResponse(
      BIZ,
      'owner',
      file([
        {
          docNo: 'INV2627/000002',
          ewayBillNo: EWB,
          ewayBillDate: '25/10/2026 10:30:00 AM',
          validUpto: '26/10/2026 11:59:00 PM',
          totInvValue: 120000,
        },
      ]),
    );
    expect(out.counts).toMatchObject({ generated: 1, error: 0 });
    const sql = text(t.executes[0]);
    expect(sql).toContain('UPDATE orders SET eway_bill_number =');
    expect(sql).toContain('business_id =');
    expect(t.executes[0].values).toEqual(
      expect.arrayContaining([EWB, 'o-1', BIZ]),
    );
    expect(t.prisma.ewayBillDocument.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'generated',
          origin: 'bulk_import',
          ewbNo: EWB,
          validUntil: new Date('2026-10-26T18:29:00Z'),
        }),
      }),
    );
  });

  it('computes the validity from the distance when the result omits it', async () => {
    const t = build({ docs: [exported({ distanceKm: 450 })] });
    await t.svc.importResponse(
      BIZ,
      'owner',
      file([
        {
          docNo: 'INV2627/000002',
          docDate: '25/10/2026',
          ewayBillNo: EWB,
          ewayBillDate: '25/10/2026 11:50:00 PM',
        },
      ]),
    );
    const data = t.prisma.ewayBillDocument.updateMany.mock.calls[0][0].data as {
      validUntil: Date;
    };
    expect(data.validUntil.toISOString()).toBe('2026-10-28T18:29:59.000Z');
  });

  it('a number for another value is refused (value_mismatch, to the paisa)', async () => {
    const t = build({ docs: [exported()] });
    const out = await t.svc.importResponse(
      BIZ,
      'owner',
      file([
        { docNo: 'INV2627/000002', ewayBillNo: EWB, totInvValue: 120000.01 },
      ]),
    );
    expect(out.results[0]).toMatchObject({
      outcome: 'error',
      error: 'value_mismatch',
    });
    expect(t.executes).toHaveLength(0);
  });

  it('re-importing the same result changes nothing', async () => {
    const t = build({
      docs: [
        exported({
          status: 'generated',
          ewbNo: EWB,
          validUntil: new Date('2026-10-26T18:29:00Z'),
        }),
      ],
    });
    const out = await t.svc.importResponse(
      BIZ,
      'owner',
      file([
        {
          docNo: 'INV2627/000002',
          ewayBillNo: EWB,
          validUpto: '26/10/2026 11:59:00 PM',
        },
      ]),
    );
    expect(out.counts).toMatchObject({ unchanged: 1 });
    expect(t.prisma.ewayBillDocument.updateMany).not.toHaveBeenCalled();
  });

  it('a Part-B result updates the validity and clears the waiting change', async () => {
    const t = build({
      docs: [
        exported({
          status: 'generated',
          ewbNo: EWB,
          partBPending: true,
          validUntil: new Date('2026-10-26T18:29:00Z'),
        }),
      ],
    });
    const out = await t.svc.importResponse(
      BIZ,
      'owner',
      file([
        {
          ewbNo: EWB,
          vehUpdDate: '27/10/2026 10:56:00 AM',
          validUpto: '28/10/2026 11:59:00 PM',
        },
      ]),
    );
    expect(out.counts).toMatchObject({ updated: 1 });
    expect(
      t.prisma.ewayBillDocument.updateMany.mock.calls[0][0].data,
    ).toMatchObject({
      partBPending: false,
      validUntil: new Date('2026-10-28T18:29:00Z'),
      partBUpdatedAt: new Date('2026-10-27T05:26:00Z'),
    });
  });

  it('a cancelled bill takes its replacement number, naming the old one', async () => {
    const t = build({ docs: [exported({ status: 'cancelled', ewbNo: EWB })] });
    const out = await t.svc.importResponse(
      BIZ,
      'owner',
      file([
        {
          docNo: 'INV2627/000002',
          docDate: '25/10/2026',
          ewayBillNo: 271008689999,
        },
      ]),
    );
    expect(out.counts).toMatchObject({ generated: 1, error: 0 });
    expect(
      t.prisma.ewayBillDocument.updateMany.mock.calls[0][0].data,
    ).toMatchObject({
      status: 'generated',
      ewbNo: '271008689999',
      cancelledAt: null,
    });
    expect(
      t.prisma.auditLog.create.mock.calls[0][0].data.details,
    ).toMatchObject({
      replaces: EWB,
    });
  });

  it('a row matched by number alone needs its value or date', async () => {
    const t = build({ docs: [exported()] });
    const out = await t.svc.importResponse(
      BIZ,
      'owner',
      file([{ docNo: 'INV2627/000002', ewayBillNo: EWB }]),
    );
    expect(out.results[0]).toMatchObject({
      outcome: 'error',
      error: 'missing_fields',
    });
    expect(t.executes).toHaveLength(0);
  });

  it('an invoice keyed on the portal gets a row only when its checks pass', async () => {
    const bad = build({ orders: [invoice('000002', 120_000)] });
    const refused = await bad.svc.importResponse(
      BIZ,
      'owner',
      file([{ docNo: 'INV2627/000002', ewayBillNo: EWB, totInvValue: 1 }]),
    );
    expect(refused.results[0]).toMatchObject({ error: 'value_mismatch' });
    expect(bad.prisma.ewayBillDocument.create).not.toHaveBeenCalled();
    const good = build({ orders: [invoice('000002', 120_000)] });
    const ok = await good.svc.importResponse(
      BIZ,
      'owner',
      file([{ docNo: 'INV2627/000002', ewayBillNo: EWB, totInvValue: 120000 }]),
    );
    expect(ok.counts).toMatchObject({ generated: 1 });
    expect(
      good.prisma.ewayBillDocument.create.mock.calls[0][0].data,
    ).toMatchObject({
      businessId: BIZ,
      sourceId: '000002',
      status: 'generated',
      origin: 'bulk_import',
      ewbNo: EWB,
      channel: 'ewb_portal',
    });
  });

  it('a refusal is kept masked (GSTINs, phones, emails out)', async () => {
    const t = build({ docs: [exported()] });
    await t.svc.importResponse(
      BIZ,
      'owner',
      file([
        {
          docNo: 'INV2627/000002',
          error: `312: pincode of ${BUYER_MH} (PAN AAACR5055K) wrong, call 9876543210 or a@b.in`,
        },
      ]),
    );
    const data = t.prisma.ewayBillDocument.updateMany.mock.calls[0][0].data;
    expect(data.status).toBe('failed');
    expect(data.lastError).toBe(
      '312: pincode of [gstin] (PAN [pan]) wrong, call [number] or [email]',
    );
  });

  it('a cancellation clears the order number and audits', async () => {
    const t = build({
      docs: [exported({ status: 'cancel_requested', ewbNo: EWB })],
    });
    const out = await t.svc.importResponse(
      BIZ,
      'owner',
      file([{ ewbNo: EWB, status: 'CNL', cancelDate: '25/10/2026 18:00:00' }]),
    );
    expect(out.counts).toMatchObject({ cancelled: 1 });
    expect(text(t.executes[0])).toContain('SET eway_bill_number = NULL');
    expect(t.prisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'tax.eway_bill_cancelled' }),
      }),
    );
  });

  it('an order already carrying another number is left alone (ewb_conflict)', async () => {
    const t = build({ docs: [exported()], executed: 0 });
    const out = await t.svc.importResponse(
      BIZ,
      'owner',
      file([
        { docNo: 'INV2627/000002', docDate: '25/10/2026', ewayBillNo: EWB },
      ]),
    );
    expect(out.results[0]).toMatchObject({
      outcome: 'error',
      error: 'ewb_conflict',
    });
  });

  it('another GSTIN, a bad number or an empty row are per-row errors', async () => {
    const t = build({ docs: [exported()] });
    const out = await t.svc.importResponse(
      BIZ,
      'owner',
      file([
        { docNo: 'INV2627/000002', ewayBillNo: EWB, userGstin: BUYER_KA },
        { docNo: 'INV2627/000002', ewayBillNo: '12345' },
        { docNo: 'INV2627/000002' },
      ]),
    );
    expect(out.results.map((r) => r.error)).toEqual([
      'gstin_mismatch',
      'ewb_invalid',
      'missing_fields',
    ]);
  });

  it('refuses an empty or oversized upload', async () => {
    await expect(
      build().svc.importResponse(BIZ, 'owner', undefined),
    ).rejects.toMatchObject({
      response: { code: 'EWAY_BILL_IMPORT_UNREADABLE' },
    });
    await expect(
      build().svc.importResponse(BIZ, 'owner', {
        buffer: Buffer.alloc(6 * 1024 * 1024, 32),
      }),
    ).rejects.toMatchObject({
      response: { code: 'EWAY_BILL_IMPORT_TOO_LARGE' },
    });
  });
});

describe('EwayBillService: cancel and manual', () => {
  const gen = (ewbDate: Date, status = 'generated') => ({
    id: 'doc-1',
    businessId: BIZ,
    sourceKind: 'order',
    sourceId: 'o-1',
    orderId: 'o-1',
    status,
    ewbNo: EWB,
    ewbDate,
  });

  it('cancels only within 24 hours of generation', async () => {
    const at = new Date('2026-10-25T05:00:00Z');
    const ok = build({ docs: [gen(at)] });
    await expect(
      ok.svc.requestCancel(
        BIZ,
        'owner',
        'doc-1',
        { reason: '2', remark: 'call 9876543210' },
        new Date('2026-10-26T04:00:00Z'),
      ),
    ).resolves.toMatchObject({ status: 'cancel_requested' });
    expect(
      ok.prisma.ewayBillDocument.updateMany.mock.calls[0][0].data.cancelRemark,
    ).toBe('call [number]');
    const late = build({ docs: [gen(at)] });
    await expect(
      late.svc.requestCancel(
        BIZ,
        'owner',
        'doc-1',
        { reason: '2' },
        new Date('2026-10-26T05:00:01Z'),
      ),
    ).rejects.toMatchObject({
      response: { code: 'EWAY_BILL_CANCEL_WINDOW_CLOSED' },
    });
  });

  it('confirms a cancellation only after it was asked for', async () => {
    const t = build({ docs: [gen(new Date(), 'generated')] });
    await expect(
      t.svc.confirmCancelled(BIZ, 'owner', 'doc-1'),
    ).rejects.toMatchObject({
      response: { code: 'EWAY_BILL_NOT_CANCELLABLE' },
    });
    const c = build({ docs: [gen(new Date(), 'cancel_requested')] });
    await expect(
      c.svc.confirmCancelled(BIZ, 'owner', 'doc-1'),
    ).resolves.toEqual({
      id: 'doc-1',
      status: 'cancelled',
    });
  });

  it('records a keyed number only if it is 12 digits and free', async () => {
    await expect(
      build().svc.recordManual(BIZ, 'owner', 'order', 'o-1', {
        ewbNo: 'SIMULATED-1',
      }),
    ).rejects.toMatchObject({ response: { code: 'EWAY_BILL_NUMBER_INVALID' } });

    const t = build({ orders: [invoice('000002', 120_000)] });
    t.prisma.ewayBillDocument.findFirst.mockResolvedValueOnce(null);
    const out = await t.svc.recordManual(BIZ, 'owner', 'order', '000002', {
      ewbNo: '2710 0868 3051',
    });
    expect(out).toMatchObject({ ewbNo: EWB, status: 'generated' });
    expect(text(t.executes[0])).toContain(
      "eway_bill_number LIKE 'SIMULATED-%'",
    );
    expect(
      t.prisma.ewayBillDocument.upsert.mock.calls[0][0].create,
    ).toMatchObject({
      origin: 'manual',
      ewbNo: EWB,
      businessId: BIZ,
    });

    const taken = build({
      orders: [invoice('000002', 120_000)],
      docs: [
        {
          id: 'other',
          ewbNo: EWB,
          sourceId: 'x',
          sourceKind: 'order',
          status: 'generated',
        },
      ],
    });
    await expect(
      taken.svc.recordManual(BIZ, 'owner', 'order', '000002', { ewbNo: EWB }),
    ).rejects.toMatchObject({ response: { code: 'EWAY_BILL_NUMBER_TAKEN' } });
  });
});
