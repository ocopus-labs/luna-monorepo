/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- rows read loosely in this e2e */
// RX-24: e-invoice by manual bulk upload, against a REAL database (pos_test),
// through the real EinvoiceDocumentsService and TaxService.
//
//  - Scope: the owner's two outlets on one GSTIN are one file; a manager of
//    one outlet sees only it; another owner's outlet on the same GSTIN is
//    never read.
//  - Export → the IRP bulk JSON (validated against the vendored NIC schema),
//    totals = the invoices to the paisa, payload encrypted at rest.
//  - Import of the portal's response → IRN, ack and signed QR stored
//    (encrypted), orders `generated` (TAX-3 clears), re-import unchanged,
//    rows for another GSTIN / unknown / wrong value refused, refusals
//    `failed`.
//  - Cancel within 24 h → cancel list → cancellation imported → cancelled;
//    after 24 h refused.
//  - Manual IRN paste lands on the same table.
//  - No log line carries the buyer's name or GSTIN.
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/einvoice-bulk.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');

import Ajv from 'ajv';
import { Logger } from '@nestjs/common';
import { gstinCheckCharacter } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { TaxService } from 'src/modules/tax/tax.service';
import { EinvoiceDocumentsService } from 'src/modules/tax/einvoice/einvoice-documents.service';
import { einvoicePrintFor } from 'src/lib/einvoice';
import { TenantContext } from 'src/lib/tenant';
import { EinvoiceDeadlineService } from 'src/modules/tax/einvoice/einvoice-deadline.service';
import { nicEinvoiceSchema } from 'src/modules/tax/einvoice/irp/schema/nic-schema';
import { buildEncryptedCustomerPii } from 'src/lib/crypto';
import { purgeBusinesses } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const gstin = (first14: string) => first14 + gstinCheckCharacter(first14);
const G = gstin('27AAPFU0939F1Z');
const OTHER_G = gstin('27AAACB1234C1Z');
const BUYER_G = gstin('27AAACR5055K1Z');
const TZ = 'Asia/Kolkata';
const BUYER_NAME = 'Shree Uniform Traders';

const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

function jwt(data: object): string {
  const b64 = (o: object) =>
    Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ data: JSON.stringify(data), iss: 'NIC' })}.c2lnbmF0dXJl`;
}
const irnOf = (n: number) => n.toString(16).padStart(64, 'a');

d('RX-24 e-invoice bulk upload round trip on pos_test', () => {
  let prisma: PrismaService;
  let tax: TaxService;
  let svc: EinvoiceDocumentsService;
  let deadlines: EinvoiceDeadlineService;
  const logs: string[] = [];
  const run = randomUUID().slice(0, 8);
  const owner = randomUUID();
  const manager = randomUUID();
  const otherOwner = randomUUID();
  const a = randomUUID();
  const b = randomUUID();
  const c = randomUUID();
  const businesses = [a, b, c];
  let seq = 0;
  const orders: Record<
    string,
    { id: string; invoiceNumber: string; total: number }
  > = {};
  let exportedFile: any[] = [];

  const settings = (prefix: string, g = G) => ({
    tax: {
      enabled: true,
      regime: 'gst_india',
      registrationNumber: g,
      legalName: 'Kapda House Private Limited',
      regionCode: '27',
      defaultTaxRate: 5,
      invoicePrefix: prefix,
      financialYearStart: 4,
      gstConfig: { eInvoiceEnabled: true, einvoice: { aatoBand: '10cr_plus' } },
    },
  });

  async function business(id: string, ownerId: string, prefix: string, g = G) {
    await prisma.business.create({
      data: {
        id,
        name: `RX24 ${prefix} ${run}`,
        slug: `rx24-${prefix.toLowerCase()}-${run}`,
        type: 'retail',
        timezone: TZ,
        currency: 'INR',
        ownerId,
        address: {
          street: '12 MG Road',
          city: 'Pune',
          state: 'Maharashtra',
          postalCode: '411001',
          country: 'IN',
        },
        contact: {},
        businessInfo: {},
        enabledFeatures: ['pos', 'orders', 'einvoice'],
        settings: settings(prefix, g),
      },
    });
    await prisma.businessUser.create({
      data: { businessId: id, userId: ownerId, role: 'restaurant_owner' },
    });
  }

  async function buyer(businessId: string, withAddress = true) {
    return prisma.customer.create({
      data: {
        businessId,
        name: BUYER_NAME,
        createdBy: owner,
        ...buildEncryptedCustomerPii({
          phone: `+9198111${String(++seq).padStart(5, '0')}`,
          taxId: BUYER_G,
          ...(withAddress && {
            address: {
              street: '4 Laxmi Road',
              city: 'Pune',
              postalCode: '411002',
            },
          }),
        }),
      } as never,
    });
  }

  /** A paid B2B invoice: one shirt at 5 % (taxable 1,000) + one jacket at 18 % (2,000). */
  async function invoice(
    key: string,
    businessId: string,
    prefix: string,
    customerId: string,
  ) {
    const n = ++seq;
    const invoiceNumber = `${prefix}2627/${String(n).padStart(6, '0')}`;
    const pricing = {
      subtotal: 3000,
      discountAmount: 0,
      serviceCharge: 0,
      taxAmount: 410,
      total: 3410,
      taxBreakdown: {
        regime: 'gst_india',
        componentTotals: { CGST: 205, SGST: 205 },
        totalTax: 410,
        rateSummary: [],
        items: [
          {
            itemId: 'l1',
            itemName: 'Cotton shirt',
            taxCode: '6205',
            taxableValue: 1000,
            taxRate: 5,
            components: [
              { name: 'CGST', rate: 2.5, amount: 25 },
              { name: 'SGST', rate: 2.5, amount: 25 },
            ],
            totalTax: 50,
          },
          {
            itemId: 'l2',
            itemName: 'Jacket',
            taxCode: '620193',
            taxableValue: 2000,
            taxRate: 18,
            components: [
              { name: 'CGST', rate: 9, amount: 180 },
              { name: 'SGST', rate: 9, amount: 180 },
            ],
            totalTax: 360,
          },
        ],
      },
    };
    const order = await prisma.order.create({
      data: {
        orderNumber: `RX24-${run}-${n}`,
        businessId,
        orderType: 'counter',
        status: 'completed',
        paymentStatus: 'paid',
        customerId,
        customerInfo: { name: BUYER_NAME },
        items: [
          { id: 'l1', name: 'Cotton shirt', quantity: 1, basePrice: 1050 },
          { id: 'l2', name: 'Jacket', quantity: 1, basePrice: 2360 },
        ],
        pricing,
        timestamps: {},
        currency: 'INR',
        invoiceNumber,
        invoicedAt: new Date(),
      } as never,
    });
    orders[key] = { id: order.id, invoiceNumber, total: 3410 };
    return order;
  }

  /** A completed refund of `amount` with a credit note number. */
  async function creditNote(
    orderKey: string,
    businessId: string,
    prefix: string,
    amount: number,
  ) {
    const o = orders[orderKey];
    const n = ++seq;
    const payment = await prisma.payment.create({
      data: {
        businessId,
        orderId: o.id,
        orderNumber: `RX24-${run}`,
        paymentNumber: `RX24P-${run}-${n}`,
        amount: o.total,
        method: 'upi',
        status: 'completed',
        customerInfo: {},
        taxDetails: {},
      } as never,
    });
    return prisma.refund.create({
      data: {
        paymentId: payment.id,
        businessId,
        amount,
        reason: 'returned',
        method: 'original',
        refundedBy: owner,
        status: 'completed',
        creditNoteNumber: `${prefix}2627/C${String(n).padStart(6, '0')}`,
        creditNoteFinancialYear: '2026-27',
      },
    });
  }

  /** The portal's response for exported documents: one IRN each. */
  const responseFor = (docs: any[], start: number, ackAt = new Date()) =>
    docs.map((doc, i) => {
      const irn = irnOf(start + i);
      const ackIst = new Date(ackAt.getTime() + 330 * 60_000)
        .toISOString()
        .replace('T', ' ')
        .slice(0, 19);
      return {
        AckNo: 112610000000000 + start + i,
        AckDt: ackIst,
        Irn: irn,
        SignedInvoice: jwt({
          Irn: irn,
          DocDtls: doc.DocDtls,
          BuyerDtls: doc.BuyerDtls,
        }),
        SignedQRCode: jwt({
          SellerGstin: doc.SellerDtls.Gstin,
          BuyerGstin: doc.BuyerDtls.Gstin,
          DocNo: doc.DocDtls.No,
          DocTyp: doc.DocDtls.Typ,
          DocDt: doc.DocDtls.Dt,
          TotInvVal: doc.ValDtls.TotInvVal,
          ItemCnt: doc.ItemList.length,
          MainHsnCode: doc.ItemList[0].HsnCd,
          Irn: irn,
        }),
        Status: 'ACT',
      };
    });
  const file = (rows: unknown) => ({
    buffer: Buffer.from(JSON.stringify(rows)),
    originalname: 'irp-response.json',
  });

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    // Every log line the services write, to prove none carries buyer data.
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((...args: unknown[]) => {
          logs.push(args.map(String).join(' '));
        });
    }
    prisma = new PrismaService();
    await prisma.$connect();
    tax = new TaxService(prisma);
    svc = new EinvoiceDocumentsService(prisma, tax);
    deadlines = new EinvoiceDeadlineService(prisma, tax);
    for (const [id, name] of [
      [owner, 'Owner'],
      [manager, 'Manager'],
      [otherOwner, 'Other owner'],
    ]) {
      await prisma.user.create({
        data: { id, email: `rx24-${id.slice(0, 8)}@example.test`, name },
      });
    }
    await business(a, owner, 'KA');
    await business(b, owner, 'KB');
    await business(c, otherOwner, 'KC');
    await prisma.businessUser.create({
      data: { businessId: a, userId: manager, role: 'manager' },
    });
    const buyerA = await buyer(a);
    const buyerB = await buyer(b);
    const buyerC = await buyer(c);
    const noAddress = await buyer(a, false);
    await invoice('a1', a, 'KA', buyerA.id);
    await invoice('a2', a, 'KA', buyerA.id);
    await invoice('b1', b, 'KB', buyerB.id);
    await invoice('c1', c, 'KC', buyerC.id);
    await invoice('blocked', a, 'KA', noAddress.id);
    await creditNote('a1', a, 'KA', 1023);
  });

  afterAll(async () => {
    if (prisma) {
      await purgeBusinesses(prisma, businesses);
      await prisma.user.deleteMany({
        where: { id: { in: [owner, manager, otherOwner] } },
      });
      await prisma.$disconnect();
    }
    jest.restoreAllMocks();
  });

  const range = () => ({ from: today(), to: today() });

  it('lists the owner’s B2B documents across both outlets on the GSTIN, never another owner’s', async () => {
    const view = await svc.documents(a, owner, range());
    expect(view.gstin).toBe(G);
    expect(view.outlets.map((o) => o.id).sort()).toEqual([a, b].sort());
    const numbers = view.documents.map((x) => x.docNumber);
    expect(numbers).toEqual(
      expect.arrayContaining([
        orders.a1.invoiceNumber,
        orders.a2.invoiceNumber,
        orders.b1.invoiceNumber,
      ]),
    );
    expect(numbers).not.toContain(orders.c1.invoiceNumber);
    expect(view.documents.filter((x) => x.docType === 'CRN')).toHaveLength(1);
    const blocked = view.documents.find(
      (x) => x.docNumber === orders.blocked.invoiceNumber,
    )!;
    expect(blocked.problems).toEqual(
      expect.arrayContaining(['buyer_address', 'buyer_pin']),
    );
    expect(view.counts).toMatchObject({ pending: 5, ready: 4, blocked: 1 });
    // The list carries no buyer name or GSTIN.
    expect(JSON.stringify(view)).not.toContain(BUYER_NAME);
    expect(JSON.stringify(view)).not.toContain(BUYER_G);
  });

  it('a manager of one outlet sees only that outlet', async () => {
    const view = await svc.documents(a, manager, range());
    expect(view.outlets.map((o) => o.id)).toEqual([a]);
    expect(view.documents.map((x) => x.docNumber)).not.toContain(
      orders.b1.invoiceNumber,
    );
  });

  it('exports the IRP bulk JSON: schema-valid, totals = the invoices to the paisa, payload encrypted at rest', async () => {
    const out = await svc.exportBulk(a, owner, range());
    expect(out).toMatchObject({ documentCount: 4, blocked: 1, remaining: 0 });
    expect(out.fileName).toBe(`einvoice-${G}-${today()}-to-${today()}.json`);
    const validate = new Ajv({
      strict: false,
      allErrors: true,
      unicodeRegExp: false,
    }).compile(nicEinvoiceSchema());
    for (const doc of out.file) {
      if (!validate(doc)) throw new Error(JSON.stringify(validate.errors));
    }
    const inv = out.file.find(
      (x: any) => x.DocDtls.No === orders.a1.invoiceNumber,
    ) as any;
    expect(inv.ValDtls).toMatchObject({
      AssVal: 3000,
      CgstVal: 205,
      SgstVal: 205,
      TotInvVal: 3410,
      RndOffAmt: 0,
    });
    expect(inv.BuyerDtls).toMatchObject({
      Gstin: BUYER_G,
      LglNm: BUYER_NAME,
      Pin: 411002,
      Pos: '27',
    });
    const crn = out.file.find((x: any) => x.DocDtls.Typ === 'CRN') as any;
    expect(crn.ValDtls.TotInvVal).toBe(1023);
    expect(crn.RefDtls.PrecDocDtls[0].InvNo).toBe(orders.a1.invoiceNumber);
    exportedFile = out.file;

    const rows = await prisma.$queryRaw<
      { payload: string; status: string; payload_total: string }[]
    >`
      SELECT payload, status, payload_total::text FROM einvoice_documents WHERE business_id IN (${a}, ${b})`;
    expect(rows).toHaveLength(4);
    for (const r of rows) {
      expect(r.status).toBe('exported');
      expect(r.payload.startsWith('v1:')).toBe(true);
      expect(r.payload).not.toContain(BUYER_NAME);
      expect(r.payload).not.toContain(BUYER_G);
    }
    // Nothing ready is left, so another export refuses (the blocked one stays).
    await expect(svc.exportBulk(a, owner, range())).rejects.toMatchObject({
      response: { code: 'EINVOICE_NOTHING_TO_EXPORT', details: { blocked: 1 } },
    });
  });

  it('imports the portal’s response: IRN, ack and signed QR stored encrypted, orders generated, TAX-3 cleared', async () => {
    const res = await svc.importResponse(
      a,
      owner,
      file(responseFor(exportedFile, 1)),
    );
    expect(res.counts).toEqual({
      generated: 4,
      unchanged: 0,
      cancelled: 0,
      failed: 0,
      error: 0,
    });
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: orders.a1.id },
    });
    expect(order.einvoiceStatus).toBe('generated');
    expect(order.irn).toMatch(/^[0-9a-f]{64}$/);
    const raw = await prisma.$queryRaw<
      { signed_qr_code: string; signed_invoice: string; ack_no: string }[]
    >`
      SELECT signed_qr_code, signed_invoice, ack_no FROM einvoice_documents
       WHERE business_id = ${a} AND source_kind = 'order' AND source_id = ${orders.a1.id}`;
    expect(raw[0].signed_qr_code.startsWith('v1:')).toBe(true);
    expect(raw[0].signed_invoice.startsWith('v1:')).toBe(true);
    expect(raw[0].ack_no).toMatch(/^1126100000000\d\d$/);
    // The signed invoice is now the record: the bulk payload copy is gone.
    const doc = await prisma.einvoiceDocument.findFirstOrThrow({
      where: { businessId: a, sourceKind: 'order', sourceId: orders.a1.id },
    });
    expect(doc.payload).toBeNull();
    const print = await einvoicePrintFor(prisma, a, order);
    expect(print).toMatchObject({ irn: order.irn });
    expect(print!.signedQrCode).toMatch(/^eyJ/);
    expect(print!.ackDate).toMatch(/^\d\d-\d\d-\d{4} \d\d:\d\d$/);
    // The other outlet's invoice got its IRN too (one GSTIN, one file).
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: orders.b1.id } }))
        .einvoiceStatus,
    ).toBe('generated');
    // TAX-3: nothing left pending but the blocked invoice.
    const s = await deadlines.summary(
      a,
      new Date(Date.now() + 21 * 86_400_000),
    );
    expect(s.invoices.map((i) => i.orderId)).not.toContain(orders.a1.id);
  });

  it('re-importing the same file changes nothing', async () => {
    const before = await prisma.einvoiceDocument.findMany({
      where: { businessId: { in: [a, b] } },
      orderBy: { id: 'asc' },
    });
    const res = await svc.importResponse(
      a,
      owner,
      file(responseFor(exportedFile, 1)),
    );
    expect(res.counts).toEqual({
      generated: 0,
      unchanged: 4,
      cancelled: 0,
      failed: 0,
      error: 0,
    });
    const after = await prisma.einvoiceDocument.findMany({
      where: { businessId: { in: [a, b] } },
      orderBy: { id: 'asc' },
    });
    expect(after.map((x) => [x.irn, x.updatedAt.getTime()])).toEqual(
      before.map((x) => [x.irn, x.updatedAt.getTime()]),
    );
  });

  it('refuses rows for another GSTIN, unknown documents, a different IRN and a wrong value; keeps refusals as failed', async () => {
    const [doc] = responseFor(exportedFile.slice(0, 1), 50);
    const foreign = {
      ...doc,
      SignedQRCode: jwt({
        SellerGstin: OTHER_G,
        DocNo: orders.c1.invoiceNumber,
        DocTyp: 'INV',
        DocDt: '01/01/2026',
        Irn: doc.Irn,
      }),
    };
    const unknown = {
      ...doc,
      Irn: irnOf(60),
      SignedQRCode: jwt({
        SellerGstin: G,
        DocNo: 'KA2627/999999',
        DocTyp: 'INV',
        Irn: irnOf(60),
      }),
    };
    const other = exportedFile.find(
      (x: any) => x.DocDtls.No === orders.a2.invoiceNumber,
    );
    const conflicting = responseFor([other], 70)[0];
    const res = await svc.importResponse(
      a,
      owner,
      file([foreign, unknown, conflicting]),
    );
    expect(res.results.map((r) => r.error)).toEqual([
      'gstin_mismatch',
      'not_found',
      'irn_conflict',
    ]);

    // The blocked invoice, refused by the portal (after the owner keyed it there).
    const refused = {
      DocDtls: {
        Typ: 'INV',
        No: orders.blocked.invoiceNumber,
        Dt: today().split('-').reverse().join('/'),
      },
      ErrorDetails: [
        { ErrorCode: '3029', ErrorMessage: 'Pincode of buyer is invalid' },
      ],
    };
    const r2 = await svc.importResponse(a, owner, file([refused]));
    expect(r2.counts.failed).toBe(1);
    const blocked = await prisma.order.findUniqueOrThrow({
      where: { id: orders.blocked.id },
    });
    expect(blocked.einvoiceStatus).toBe('failed');
    const doc2 = await prisma.einvoiceDocument.findFirstOrThrow({
      where: { businessId: a, sourceId: orders.blocked.id },
    });
    expect(doc2).toMatchObject({
      status: 'failed',
      lastError: '3029: Pincode of buyer is invalid',
    });

    // An IRN issued for another value than the invoice is refused.
    const fresh = await invoice('a3', a, 'KA', (await buyer(a)).id);
    const out = await svc.exportBulk(a, owner, range());
    const mine = out.file.find(
      (x: any) => x.DocDtls.No === fresh.invoiceNumber,
    ) as any;
    const wrong = responseFor(
      [{ ...mine, ValDtls: { ...mine.ValDtls, TotInvVal: 3400 } }],
      80,
    );
    const r3 = await svc.importResponse(a, owner, file(wrong));
    expect(r3.results[0].error).toBe('value_mismatch');
    const r4 = await svc.importResponse(
      a,
      owner,
      file(responseFor([mine], 81)),
    );
    expect(r4.counts.generated).toBe(1);
  });

  it('cancels within 24 h: request → cancel list → cancellation imported → cancelled; past 24 h refused', async () => {
    const doc = await prisma.einvoiceDocument.findFirstOrThrow({
      where: { businessId: a, sourceKind: 'order', sourceId: orders.a2.id },
    });
    const req = await svc.requestCancel(a, owner, doc.id, {
      reason: '2',
      remark: 'Wrong buyer, call 9811122233',
    });
    expect(req.status).toBe('cancel_requested');
    const list = await svc.cancelList(a, owner);
    expect(list.file).toEqual([
      { Irn: doc.irn, CnlRsn: '2', CnlRem: 'Wrong buyer, call [number]' },
    ]);
    const res = await svc.importResponse(
      a,
      owner,
      file([{ Irn: doc.irn, CancelDate: '2026-10-25 18:00:00' }]),
    );
    expect(res.counts.cancelled).toBe(1);
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: orders.a2.id },
    });
    expect(order.einvoiceStatus).toBe('cancelled');
    expect(await einvoicePrintFor(prisma, a, order)).toBeNull();

    const old = await prisma.einvoiceDocument.findFirstOrThrow({
      where: { businessId: b, sourceKind: 'order', sourceId: orders.b1.id },
    });
    await expect(
      svc.requestCancel(
        b,
        owner,
        old.id,
        { reason: '1' },
        new Date(Date.now() + 25 * 3600_000),
      ),
    ).rejects.toMatchObject({
      response: { code: 'EINVOICE_CANCEL_WINDOW_CLOSED' },
    });
    // Another business's document is not found from here.
    await expect(
      svc.requestCancel(a, owner, old.id, { reason: '1' }),
    ).rejects.toMatchObject({
      response: { code: 'EINVOICE_DOCUMENT_NOT_FOUND' },
    });
  });

  it('a pasted IRN lands on the same table (origin manual)', async () => {
    const o = await invoice('a4', a, 'KA', (await buyer(a)).id);
    const r = await svc.recordIrn(
      a,
      o.id,
      { irn: irnOf(90).toUpperCase(), ackNo: '112610000000090' },
      owner,
    );
    expect(r).toEqual({
      id: o.id,
      irn: irnOf(90),
      einvoiceStatus: 'generated',
    });
    const doc = await prisma.einvoiceDocument.findFirstOrThrow({
      where: { businessId: a, sourceId: o.id },
    });
    expect(doc).toMatchObject({
      status: 'generated',
      origin: 'manual',
      irn: irnOf(90),
      docType: 'INV',
    });
    await expect(
      svc.recordIrn(a, o.id, { irn: irnOf(90) }, owner),
    ).resolves.toMatchObject({ einvoiceStatus: 'generated' });
  });

  it('a QR added later to a pasted IRN keeps its acknowledgement and origin', async () => {
    const doc = await prisma.einvoiceDocument.findFirstOrThrow({
      where: { businessId: a, sourceId: orders.a4.id },
    });
    const qr = jwt({
      SellerGstin: G,
      DocNo: doc.docNumber,
      DocTyp: 'INV',
      TotInvVal: 3410,
      Irn: irnOf(90),
    });
    const res = await svc.importResponse(
      a,
      owner,
      file([{ Irn: irnOf(90), SignedQRCode: qr }]),
    );
    expect(res.counts.unchanged).toBe(1);
    const after = await prisma.einvoiceDocument.findFirstOrThrow({
      where: { id: doc.id },
    });
    expect(after).toMatchObject({
      origin: 'manual',
      ackNo: '112610000000090',
      status: 'generated',
    });
    expect(after.signedQrCode).toMatch(/^v1:/);
  });

  it('a signed QR that belongs to another document is refused (a sorted sheet) and nothing is written', async () => {
    const o = await invoice('a5', a, 'KA', (await buyer(a)).id);
    const out = await svc.exportBulk(a, owner, range());
    const mine = out.file.find((x: any) => x.DocDtls.No === o.invoiceNumber);
    const [row] = responseFor([mine], 95);
    const otherQr = jwt({
      SellerGstin: G,
      DocNo: orders.a1.invoiceNumber,
      DocTyp: 'INV',
      TotInvVal: 3410,
      Irn: row.Irn,
    });
    const res = await svc.importResponse(
      a,
      owner,
      file([{ ...row, SignedQRCode: otherQr }]),
    );
    expect(res.results[0].error).toBe('qr_mismatch');
    const order = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(order.irn).toBeNull();
    const doc = await prisma.einvoiceDocument.findFirstOrThrow({
      where: { businessId: a, sourceId: o.id },
    });
    expect(doc).toMatchObject({ status: 'exported', irn: null });
  });

  it('a line return of the 18 % jacket is a credit note of the jacket alone', async () => {
    const o = await invoice('a6', a, 'KA', (await buyer(a)).id);
    const n = ++seq;
    const payment = await prisma.payment.create({
      data: {
        businessId: a,
        orderId: o.id,
        orderNumber: `RX24-${run}`,
        paymentNumber: `RX24P-${run}-${n}`,
        amount: 3410,
        method: 'upi',
        status: 'completed',
        customerInfo: {},
        taxDetails: {},
      } as never,
    });
    const refund = await prisma.refund.create({
      data: {
        paymentId: payment.id,
        businessId: a,
        amount: 2360,
        reason: 'returned',
        method: 'original',
        refundedBy: owner,
        status: 'completed',
        creditNoteNumber: `KA2627/C${String(n).padStart(6, '0')}`,
        creditNoteFinancialYear: '2026-27',
        creditNoteTaxable: 2000,
        creditNoteTax: 360,
      },
    });
    await prisma.salesReturn.create({
      data: {
        businessId: a,
        orderId: o.id,
        currency: 'INR',
        taxableValue: 2000,
        taxValue: 360,
        totalValue: 2360,
        refundIds: [refund.id],
        idempotencyKey: randomUUID(),
        idempotencyHash: 'h',
        createdBy: owner,
        lines: {
          create: [
            {
              businessId: a,
              orderId: o.id,
              orderLineId: 'l2',
              name: 'Jacket',
              quantity: 1,
              lineQuantity: 1,
              taxRate: 18,
              taxableValue: 2000,
              taxValue: 360,
              totalValue: 2360,
            },
          ],
        },
      },
    });
    const out = await svc.exportBulk(a, owner, range());
    const crn = out.file.find(
      (x: any) => x.DocDtls.No === refund.creditNoteNumber,
    ) as any;
    expect(crn.ItemList).toHaveLength(1);
    expect(crn.ItemList[0]).toMatchObject({
      PrdDesc: 'Jacket',
      GstRt: 18,
      AssAmt: 2000,
      CgstAmt: 180,
      SgstAmt: 180,
      Qty: 1,
    });
    expect(crn.ValDtls).toMatchObject({
      AssVal: 2000,
      TotInvVal: 2360,
      RndOffAmt: 0,
    });
  });

  it('runs cleanly with tenant isolation enforced (the cross-outlet reads are deliberate)', async () => {
    const before = process.env.TENANT_ISOLATION_ENFORCE;
    process.env.TENANT_ISOLATION_ENFORCE = 'true';
    const strict = new PrismaService();
    try {
      await strict.$connect();
      const strictSvc = new EinvoiceDocumentsService(
        strict,
        new TaxService(strict),
      );
      const seen = logs.length;
      await TenantContext.run({ businessId: a }, async () => {
        const view = await strictSvc.documents(a, owner, range());
        expect(view.outlets.map((x) => x.id).sort()).toEqual([a, b].sort());
        await strictSvc.cancelList(a, owner);
        const res = await strictSvc.importResponse(
          a,
          owner,
          file(responseFor(exportedFile, 1)),
        );
        expect(res.counts.error).toBe(0);
      });
      const fresh = logs.slice(seen);
      expect(fresh.filter((l) => /cross-tenant/i.test(l))).toEqual([]);
    } finally {
      await strict.$disconnect();
      if (before === undefined) delete process.env.TENANT_ISOLATION_ENFORCE;
      else process.env.TENANT_ISOLATION_ENFORCE = before;
    }
  });

  it('wrote no buyer name or GSTIN to any log line', () => {
    expect(logs.length).toBeGreaterThan(0);
    for (const line of logs) {
      expect(line).not.toContain(BUYER_NAME);
      expect(line).not.toContain(BUYER_G);
    }
  });
});
