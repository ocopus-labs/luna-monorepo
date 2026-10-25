/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call -- rows read loosely in this e2e */
// RX-25: e-way bill by manual bulk upload, against a REAL database
// (pos_test), through the real EwayBillService and TaxService.
//
//  - Scope + thresholds: the owner's two outlets on one GSTIN are one list;
//    MH ₹1 L within the state, ₹50 k across; a manager of one outlet sees
//    only it; another owner's outlet on the same GSTIN is never read.
//  - Transport → export → the portal's bulk JSON (validated against the
//    vendored NIC schema v1.0.0621), totals = the invoices to the paisa,
//    entry and vehicle encrypted at rest.
//  - Import of the portal's result → number + validity stored, order's
//    `eway_bill_number` set, prints on the invoice; re-import unchanged;
//    wrong value / unknown / other GSTIN refused.
//  - Part-B: a vehicle change → the vehicle-update JSON (vendored schema) →
//    its result updates the validity; first-time Part-B for a Part-A bill.
//  - Cancel within 24 h → cancel list → cancellation imported → cancelled,
//    number off the order and the print; after 24 h refused.
//  - Manual number for an invoice below the threshold.
//  - On e-invoicing: the transport rides in the e-invoice file (`EwbDtls`)
//    and the IRP's `EwbNo` comes back with the IRN.
//  - Tenant isolation enforced; no log line carries the buyer or vehicle.
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/eway-bill-bulk.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');

import Ajv from 'ajv';
import { Logger } from '@nestjs/common';
import { gstinCheckCharacter } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { TaxService } from 'src/modules/tax/tax.service';
import { EwayBillService } from 'src/modules/tax/eway-bill/eway-bill.service';
import { EinvoiceDocumentsService } from 'src/modules/tax/einvoice/einvoice-documents.service';
import {
  nicEwbBulkSchema,
  nicEwbVehicleSchema,
} from 'src/modules/tax/eway-bill/ewb/schema/ewb-schema';
import { nicEinvoiceSchema } from 'src/modules/tax/einvoice/irp/schema/nic-schema';
import { ewayBillPrintFor } from 'src/lib/einvoice';
import { TenantContext } from 'src/lib/tenant';
import { buildEncryptedCustomerPii } from 'src/lib/crypto';
import { purgeBusinesses } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const gstin = (first14: string) => first14 + gstinCheckCharacter(first14);
const G = gstin('27AAPFU0939F1Z');
const G_EINV = gstin('27AAACE7777E1Z');
const BUYER_MH = gstin('27AAACR5055K1Z');
const BUYER_KA = gstin('29AAACR5055K1Z');
const TZ = 'Asia/Kolkata';
const BUYER_NAME = 'Shree Uniform Traders';
const VEHICLE = 'MH12AB1234';

const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const nicDate = (at: Date) => {
  const ist = new Date(at.getTime() + 330 * 60_000).toISOString();
  return `${ist.slice(8, 10)}/${ist.slice(5, 7)}/${ist.slice(0, 4)} ${ist.slice(11, 19)}`;
};

const ajv = new Ajv({
  strict: false,
  allErrors: true,
  unicodeRegExp: false,
  multipleOfPrecision: 8,
});
const validBulk = ajv.compile<any>(nicEwbBulkSchema());
const validVehicle = ajv.compile<any>(nicEwbVehicleSchema());
const validIrp = new Ajv({
  strict: false,
  allErrors: true,
  unicodeRegExp: false,
}).compile<any>(nicEinvoiceSchema());

d('RX-25 e-way bill bulk upload round trip on pos_test', () => {
  let prisma: PrismaService;
  let tax: TaxService;
  let svc: EwayBillService;
  let einvoice: EinvoiceDocumentsService;
  const logs: string[] = [];
  const run = randomUUID().slice(0, 8);
  const owner = randomUUID();
  const manager = randomUUID();
  const otherOwner = randomUUID();
  const a = randomUUID();
  const b = randomUUID();
  const c = randomUUID();
  const e = randomUUID();
  const f = randomUUID();
  const businesses = [a, b, c, e, f];
  let seq = 0;
  const orders: Record<
    string,
    { id: string; invoiceNumber: string; total: number }
  > = {};
  let bulk: any = null;

  const settings = (prefix: string, g = G, einv = false) => ({
    tax: {
      enabled: true,
      regime: 'gst_india',
      registrationNumber: g,
      legalName: 'Kapda House Private Limited',
      regionCode: '27',
      defaultTaxRate: 5,
      invoicePrefix: prefix,
      financialYearStart: 4,
      gstConfig: { eInvoiceEnabled: einv },
    },
  });

  async function business(
    id: string,
    ownerId: string,
    prefix: string,
    g = G,
    einv = false,
  ) {
    await prisma.business.create({
      data: {
        id,
        name: `RX25 ${prefix} ${run}`,
        slug: `rx25-${prefix.toLowerCase()}-${run}`,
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
        settings: settings(prefix, g, einv),
      },
    });
    await prisma.businessUser.create({
      data: { businessId: id, userId: ownerId, role: 'restaurant_owner' },
    });
  }

  async function buyer(businessId: string, g = BUYER_MH) {
    return prisma.customer.create({
      data: {
        businessId,
        name: BUYER_NAME,
        createdBy: owner,
        ...buildEncryptedCustomerPii({
          phone: `+9198222${String(++seq).padStart(5, '0')}`,
          taxId: g,
          address: g.startsWith('29')
            ? {
                street: '1 Brigade Road',
                city: 'Bengaluru',
                postalCode: '560001',
              }
            : { street: '4 Laxmi Road', city: 'Pune', postalCode: '411002' },
        }),
      } as never,
    });
  }

  /** A paid B2B invoice of shirts at 5 % worth `taxable` before tax. */
  async function invoice(
    key: string,
    businessId: string,
    prefix: string,
    customerId: string,
    taxable: number,
    inter = false,
  ) {
    const n = ++seq;
    const invoiceNumber = `${prefix}2627/${String(n).padStart(6, '0')}`;
    const tax5 = Math.round(taxable * 5) / 100;
    const half = tax5 / 2;
    const total = taxable + tax5;
    const pricing = {
      subtotal: taxable,
      discountAmount: 0,
      serviceCharge: 0,
      taxAmount: tax5,
      total,
      taxBreakdown: {
        regime: 'gst_india',
        componentTotals: inter ? { IGST: tax5 } : { CGST: half, SGST: half },
        totalTax: tax5,
        rateSummary: [],
        items: [
          {
            itemId: 'l1',
            itemName: 'Cotton shirt',
            taxCode: '6205',
            taxableValue: taxable,
            taxRate: 5,
            components: inter
              ? [{ name: 'IGST', rate: 5, amount: tax5 }]
              : [
                  { name: 'CGST', rate: 2.5, amount: half },
                  { name: 'SGST', rate: 2.5, amount: half },
                ],
            totalTax: tax5,
          },
        ],
      },
    };
    const order = await prisma.order.create({
      data: {
        orderNumber: `RX25-${run}-${n}`,
        businessId,
        orderType: 'counter',
        status: 'completed',
        paymentStatus: 'paid',
        customerId,
        customerInfo: { name: BUYER_NAME },
        items: [
          {
            id: 'l1',
            name: 'Cotton shirt',
            quantity: 100,
            basePrice: total / 100,
          },
        ],
        pricing,
        timestamps: {},
        currency: 'INR',
        invoiceNumber,
        invoicedAt: new Date(),
      } as never,
    });
    orders[key] = { id: order.id, invoiceNumber, total };
    return order;
  }

  const file = (rows: unknown, name = 'ewb-result.json') => ({
    buffer: Buffer.from(JSON.stringify(rows)),
    originalname: name,
  });
  const range = () => ({ from: today(), to: today() });
  const ewbNo = (n: number) => `27100868${String(3000 + n).padStart(4, '0')}`;
  const row = (outlet: string, key: string) =>
    prisma.ewayBillDocument.findFirstOrThrow({
      where: {
        businessId: outlet,
        sourceKind: 'order',
        sourceId: orders[key].id,
      },
    });
  const orderEwb = async (outlet: string, key: string) =>
    (
      await prisma.order.findFirstOrThrow({
        where: { id: orders[key].id, businessId: outlet },
        select: { ewayBillNumber: true },
      })
    ).ewayBillNumber;

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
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
    svc = new EwayBillService(prisma, tax);
    einvoice = new EinvoiceDocumentsService(prisma, tax);
    for (const [id, name] of [
      [owner, 'Owner'],
      [manager, 'Manager'],
      [otherOwner, 'Other owner'],
    ]) {
      await prisma.user.create({
        data: { id, email: `rx25-${id.slice(0, 8)}@example.test`, name },
      });
    }
    await business(a, owner, 'WA');
    await business(b, owner, 'WB');
    await business(c, otherOwner, 'WC');
    await business(e, owner, 'WE', G_EINV, true);
    await prisma.businessUser.create({
      data: { businessId: a, userId: manager, role: 'manager' },
    });
    // The same owner's outlet on the GSTIN with the feature off, and the
    // manager of A only STAFF at B: neither joins the list.
    await business(f, owner, 'WF');
    await prisma.business.update({
      where: { id: f },
      data: { enabledFeatures: ['pos', 'orders'] },
    });
    await prisma.businessUser.create({
      data: { businessId: b, userId: manager, role: 'staff' },
    });
    const ba = await buyer(a);
    const bk = await buyer(a, BUYER_KA);
    const bb = await buyer(b);
    const bc = await buyer(c);
    const be = await buyer(e);
    await invoice('big', a, 'WA', ba.id, 120_000); // ₹1,26,000 within MH: required
    await invoice('small', a, 'WA', ba.id, 60_000); // ₹63,000 within MH: not
    await invoice('inter', a, 'WA', bk.id, 50_000, true); // ₹52,500 to KA: required
    await invoice('rail', b, 'WB', bb.id, 150_000); // sibling outlet: required
    await invoice('other', c, 'WC', bc.id, 200_000); // another owner's
    await invoice('einv', e, 'WE', be.id, 100_000); // on e-invoicing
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

  it('lists only invoices above the state threshold, across the owner’s outlets on the GSTIN', async () => {
    const view = await svc.documents(a, owner, range());
    expect(view.outlets.map((o) => o.id).sort()).toEqual([a, b].sort());
    const numbers = view.documents.map((x) => x.docNumber).sort();
    expect(numbers).toEqual(
      [
        orders.big.invoiceNumber,
        orders.inter.invoiceNumber,
        orders.rail.invoiceNumber,
      ].sort(),
    );
    const big = view.documents.find(
      (x) => x.docNumber === orders.big.invoiceNumber,
    )!;
    expect(big).toMatchObject({
      required: true,
      interState: false,
      threshold: 100_000,
      status: 'pending',
    });
    const inter = view.documents.find(
      (x) => x.docNumber === orders.inter.invoiceNumber,
    )!;
    expect(inter).toMatchObject({ interState: true, threshold: 50_000 });
    expect(JSON.stringify(view)).not.toContain(BUYER_NAME);
    expect(JSON.stringify(view)).not.toContain(BUYER_MH);

    // f has the feature off; the manager is only STAFF at b.
    expect(view.outlets.map((o) => o.id)).not.toContain(f);
    const mgr = await svc.documents(a, manager, range());
    expect(mgr.outlets.map((o) => o.id)).toEqual([a]);
    // Another owner's order on the same GSTIN is a 404, never touched.
    await expect(
      svc.saveTransport(a, owner, 'order', orders.other.id, {
        distanceKm: 10,
        mode: '1',
        vehicleNo: VEHICLE,
      }),
    ).rejects.toMatchObject({
      response: { code: 'EWAY_BILL_DOCUMENT_NOT_FOUND' },
    });
    await expect(
      svc.recordManual(a, owner, 'order', orders.other.id, {
        ewbNo: '271008681111',
      }),
    ).rejects.toMatchObject({
      response: { code: 'EWAY_BILL_DOCUMENT_NOT_FOUND' },
    });
    const all = await svc.documents(a, owner, { ...range(), all: true });
    expect(all.documents.map((x) => x.docNumber)).toContain(
      orders.small.invoiceNumber,
    );
  });

  it('holds everything back until the transport is in (EWAY_BILL_NOTHING_TO_EXPORT)', async () => {
    await expect(svc.exportBulk(a, owner, range())).rejects.toMatchObject({
      response: {
        code: 'EWAY_BILL_NOTHING_TO_EXPORT',
        details: { blocked: 3 },
      },
    });
  });

  it('exports a schema-valid bulk file equal to the invoices, encrypted at rest', async () => {
    await svc.saveTransport(a, owner, 'order', orders.big.id, {
      distanceKm: 18,
      mode: '1',
      vehicleNo: 'mh 12 ab 1234',
      vehicleType: 'R',
    });
    await svc.saveTransport(a, owner, 'order', orders.inter.id, {
      distanceKm: 820,
      mode: '1',
      transporterId: '29AKLPM8755F1Z2',
      transporterName: 'BKP Logistics',
    });
    // The sibling's invoice, from the acting outlet's screen.
    await svc.saveTransport(a, owner, 'order', orders.rail.id, {
      distanceKm: 0,
      mode: '2',
      transDocNo: 'FSBC123456789',
      transDocDate: today(),
    });
    const stored = await row(a, 'big');
    expect(stored.status).toBe('draft');
    expect(stored.transport).not.toContain(VEHICLE);

    const out = await svc.exportBulk(a, owner, range());
    bulk = out.file;
    expect(out.documentCount).toBe(3);
    if (!validBulk(bulk))
      throw new Error(JSON.stringify(validBulk.errors, null, 2));
    expect(bulk.version).toBe('1.0.0621');
    for (const bill of bulk.billLists) {
      const key = Object.keys(orders).find(
        (k) => orders[k].invoiceNumber === bill.docNo,
      )!;
      expect(bill.totInvValue).toBe(orders[key].total);
      const parts =
        bill.totalValue +
        bill.cgstValue +
        bill.sgstValue +
        bill.igstValue +
        bill.cessValue +
        bill.OthValue;
      expect(Math.round(parts * 100)).toBe(Math.round(orders[key].total * 100));
      expect(bill.fromGstin).toBe(G);
    }
    const inter = bulk.billLists.find(
      (x: any) => x.docNo === orders.inter.invoiceNumber,
    );
    expect(inter).toMatchObject({
      toStateCode: 29,
      igstValue: 2500,
      vehicleNo: '',
      transporterId: '29AKLPM8755F1Z2',
    });
    const big = bulk.billLists.find(
      (x: any) => x.docNo === orders.big.invoiceNumber,
    );
    expect(big).toMatchObject({
      vehicleNo: VEHICLE,
      transDistance: 18,
      transMode: 1,
    });

    // No copy of the buyer is kept: the entry is rebuilt on every export.
    const raw = await prisma.$queryRaw<
      Array<{
        payload: string | null;
        transport: string;
        payload_total: string;
      }>
    >`SELECT payload, transport, payload_total::text FROM eway_bill_documents
      WHERE business_id = ${a} AND source_id = ${orders.big.id}`;
    expect(raw[0].payload).toBeNull();
    expect(raw[0].transport).not.toContain(VEHICLE);
    expect(Number(raw[0].payload_total)).toBe(orders.big.total);
    expect((await row(a, 'big')).status).toBe('exported');
  });

  it('imports the portal result: number, validity, order and print; re-import changes nothing', async () => {
    const at = new Date();
    const result = bulk.billLists.map((bill: any, i: number) => ({
      docNo: bill.docNo,
      docDate: bill.docDate,
      ewayBillNo: Number(ewbNo(i)),
      ewayBillDate: nicDate(at),
      ...(bill.vehicleNo || bill.transDocNo
        ? { validUpto: nicDate(new Date(at.getTime() + 2 * 86_400_000)) }
        : {}),
      totInvValue: bill.totInvValue,
    }));
    const res = await svc.importResponse(a, owner, file(result));
    expect(res.counts).toMatchObject({ generated: 3, error: 0 });
    const bigNo = result.find(
      (r: any) => r.docNo === orders.big.invoiceNumber,
    ).ewayBillNo;
    expect(await orderEwb(a, 'big')).toBe(String(bigNo));
    const doc = await row(a, 'big');
    expect(doc).toMatchObject({
      status: 'generated',
      origin: 'bulk_import',
      payload: null,
    });
    expect(doc.validUntil).not.toBeNull();
    // A Part-A-only bill has a number and no validity yet.
    expect((await row(a, 'inter')).validUntil).toBeNull();
    // The sibling's order got its number too.
    expect(await orderEwb(b, 'rail')).toMatch(/^\d{12}$/);

    const print = await ewayBillPrintFor(prisma, a, {
      id: orders.big.id,
      ewayBillNumber: String(bigNo),
    });
    expect(print).toMatchObject({ number: String(bigNo) });
    expect(print!.validUntil).toMatch(/^\d{2}-\d{2}-\d{4} \d{2}:\d{2}$/);

    const again = await svc.importResponse(a, owner, file(result));
    expect(again.counts).toMatchObject({ unchanged: 3, generated: 0 });
  });

  it('refuses rows for another value, another GSTIN, or no invoice of this GSTIN', async () => {
    const res = await svc.importResponse(
      a,
      owner,
      file([
        {
          docNo: orders.small.invoiceNumber,
          ewayBillNo: 271008689999,
          totInvValue: 1,
        },
        {
          docNo: orders.big.invoiceNumber,
          ewayBillNo: 271008689998,
          userGstin: BUYER_KA,
        },
        { docNo: orders.other.invoiceNumber, ewayBillNo: 271008689997 },
        { docNo: 'NOPE/1', ewayBillNo: 271008689996 },
      ]),
    );
    expect(res.results.map((r) => r.error)).toEqual([
      'value_mismatch',
      'gstin_mismatch',
      'not_found',
      'not_found',
    ]);
    expect(await orderEwb(c, 'other')).toBeNull();
  });

  it('Part-B: a vehicle change → the vehicle-update file → its result updates the validity', async () => {
    await svc.saveTransport(a, owner, 'order', orders.big.id, {
      distanceKm: 18,
      mode: '1',
      vehicleNo: 'MH14CD9876',
      partBReason: '1',
    });
    // First-time Part-B for the Part-A-only bill.
    await svc.saveTransport(a, owner, 'order', orders.inter.id, {
      distanceKm: 820,
      mode: '1',
      vehicleNo: 'KA01AB0001',
    });
    const big = await row(a, 'big');
    expect(big).toMatchObject({
      partBPending: true,
      partBReason: '1',
      distanceKm: 18,
    });
    expect((await row(a, 'inter')).partBReason).toBe('4');

    const out = await svc.exportPartB(a, owner);
    expect(out.documentCount).toBe(2);
    if (!validVehicle(out.file))
      throw new Error(JSON.stringify(validVehicle.errors, null, 2));
    expect(out.file).toMatchObject({ version: '1.0.0621', userGstin: G });
    const upd = (out.file as any).vehicleUpdts.find(
      (u: any) => String(u.ewbno) === big.ewbNo,
    );
    expect(upd).toMatchObject({
      vehicleNo: 'MH14CD9876',
      reason: 1,
      fromPlace: 'Pune',
      fromState: 27,
    });

    const later = new Date(Date.now() + 5 * 86_400_000);
    const res = await svc.importResponse(
      a,
      owner,
      file([
        {
          ewbNo: Number(big.ewbNo),
          vehUpdDate: nicDate(new Date()),
          validUpto: nicDate(later),
        },
      ]),
    );
    expect(res.counts).toMatchObject({ updated: 1 });
    const after = await row(a, 'big');
    expect(after.partBPending).toBe(false);
    expect(
      Math.abs(after.validUntil!.getTime() - later.getTime()),
    ).toBeLessThan(1000);
  });

  it('cancels within 24 h: cancel list → import → cancelled, number off order and print', async () => {
    const doc = await row(b, 'rail');
    await expect(
      svc.requestCancel(a, owner, doc.id, { reason: '2' }),
    ).rejects.toMatchObject({
      response: { code: 'EWAY_BILL_DOCUMENT_NOT_FOUND' },
    });
    await svc.requestCancel(b, owner, doc.id, {
      reason: '2',
      remark: 'order cancelled',
    });
    const list = await svc.cancelList(a, owner);
    expect(list.file).toEqual([
      {
        ewbNo: Number(doc.ewbNo),
        cancelRsnCode: 2,
        cancelRmrk: 'order cancelled',
      },
    ]);
    const res = await svc.importResponse(
      a,
      owner,
      file([
        {
          ewbNo: Number(doc.ewbNo),
          status: 'CNL',
          cancelDate: nicDate(new Date()),
        },
      ]),
    );
    expect(res.counts).toMatchObject({ cancelled: 1 });
    expect((await row(b, 'rail')).status).toBe('cancelled');
    expect(await orderEwb(b, 'rail')).toBeNull();
    expect(
      await ewayBillPrintFor(prisma, b, {
        id: orders.rail.id,
        ewayBillNumber: doc.ewbNo,
      }),
    ).toBeNull();

    // A replacement: new transport → the next file → a new number.
    await svc.saveTransport(a, owner, 'order', orders.rail.id, {
      distanceKm: 0,
      mode: '1',
      vehicleNo: 'MH12ZZ0001',
    });
    expect(await row(b, 'rail')).toMatchObject({
      status: 'draft',
      ewbNo: null,
    });
    const again = await svc.exportBulk(a, owner, range());
    expect(again.file.billLists.map((x: any) => x.docNo)).toEqual([
      orders.rail.invoiceNumber,
    ]);
    const replaced = await svc.importResponse(
      a,
      owner,
      file([
        {
          docNo: orders.rail.invoiceNumber,
          ewayBillNo: 271008684444,
          ewayBillDate: nicDate(new Date()),
          totInvValue: orders.rail.total,
        },
      ]),
    );
    expect(replaced.counts).toMatchObject({ generated: 1, error: 0 });
    expect(await orderEwb(b, 'rail')).toBe('271008684444');

    // Past 24 hours the portal won't: refused.
    const inter = await row(a, 'inter');
    await prisma.ewayBillDocument.update({
      where: { id: inter.id },
      data: { ewbDate: new Date(Date.now() - 25 * 3600_000) },
    });
    await expect(
      svc.requestCancel(a, owner, inter.id, { reason: '3' }),
    ).rejects.toMatchObject({
      response: { code: 'EWAY_BILL_CANCEL_WINDOW_CLOSED' },
    });
  });

  it('records a number keyed on the portal for an invoice below the threshold', async () => {
    await expect(
      svc.recordManual(a, owner, 'order', orders.small.id, { ewbNo: ewbNo(0) }),
    ).rejects.toMatchObject({ response: { code: 'EWAY_BILL_NUMBER_TAKEN' } });
    const out = await svc.recordManual(a, owner, 'order', orders.small.id, {
      ewbNo: '2710 0868 7777',
    });
    expect(out).toMatchObject({ ewbNo: '271008687777', status: 'generated' });
    expect(await orderEwb(a, 'small')).toBe('271008687777');
    const status = await svc.orderStatus(a, orders.small.id);
    expect(status).toMatchObject({
      ewayBillNumber: '271008687777',
      document: { status: 'generated', channel: 'ewb_portal' },
    });
  });

  it('on e-invoicing: EwbDtls ride in the e-invoice file, the IRP’s EwbNo comes back with the IRN', async () => {
    const view = await svc.documents(e, owner, range());
    expect(view.einvoicing).toBe(true);
    expect(view.documents[0]).toMatchObject({ channel: 'irp', byIrn: false });
    await svc.saveTransport(e, owner, 'order', orders.einv.id, {
      distanceKm: 25,
      mode: '1',
      vehicleNo: 'MH12EF4321',
    });
    await expect(svc.exportBulk(e, owner, range())).rejects.toMatchObject({
      response: { code: 'EWAY_BILL_NOTHING_TO_EXPORT' },
    });
    const irp = await einvoice.exportBulk(e, owner, range());
    const doc: any = irp.file.find(
      (x: any) => x.DocDtls.No === orders.einv.invoiceNumber,
    );
    expect(doc.EwbDtls).toEqual({
      Distance: 25,
      TransMode: '1',
      VehNo: 'MH12EF4321',
      VehType: 'R',
    });
    if (!validIrp(doc))
      throw new Error(JSON.stringify(validIrp.errors, null, 2));
    expect((await row(e, 'einv')).status).toBe('exported');

    const irn = 'e'.repeat(64);
    const ist = new Date(Date.now() + 330 * 60_000)
      .toISOString()
      .replace('T', ' ')
      .slice(0, 19);
    const res = await einvoice.importResponse(e, owner, {
      buffer: Buffer.from(
        JSON.stringify([
          {
            AckNo: 112610000099999,
            AckDt: ist,
            Irn: irn,
            DocDtls: doc.DocDtls,
            EwbNo: 271008685555,
            EwbDt: ist,
            EwbValidTill: '2099-01-01 23:59:00',
          },
        ]),
      ),
      originalname: 'irp.json',
    });
    expect(res.counts).toMatchObject({ generated: 1 });
    expect(await row(e, 'einv')).toMatchObject({
      status: 'generated',
      origin: 'irp_import',
      ewbNo: '271008685555',
      channel: 'irp',
    });
    expect(await orderEwb(e, 'einv')).toBe('271008685555');
  });

  it('runs cleanly with tenant isolation enforced (the cross-outlet reads are deliberate)', async () => {
    const before = process.env.TENANT_ISOLATION_ENFORCE;
    process.env.TENANT_ISOLATION_ENFORCE = 'true';
    const strict = new PrismaService();
    try {
      await strict.$connect();
      const strictSvc = new EwayBillService(strict, new TaxService(strict));
      const seen = logs.length;
      await TenantContext.run({ businessId: a }, async () => {
        const view = await strictSvc.documents(a, owner, range());
        expect(view.outlets.map((x) => x.id).sort()).toEqual([a, b].sort());
        await strictSvc.cancelList(a, owner);
        await strictSvc.saveTransport(a, owner, 'order', orders.big.id, {
          distanceKm: 18,
          mode: '1',
          vehicleNo: 'MH14CD9876',
        });
        const res = await strictSvc.importResponse(
          a,
          owner,
          file([
            {
              docNo: orders.big.invoiceNumber,
              ewayBillNo: Number((await row(a, 'big')).ewbNo),
            },
          ]),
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

  it('wrote no buyer name, GSTIN or vehicle to any log line', () => {
    expect(logs.length).toBeGreaterThan(0);
    for (const line of logs) {
      expect(line).not.toContain(BUYER_NAME);
      expect(line).not.toContain(BUYER_MH);
      expect(line).not.toContain(VEHICLE);
      expect(line).not.toContain('MH14CD9876');
    }
  });
});
