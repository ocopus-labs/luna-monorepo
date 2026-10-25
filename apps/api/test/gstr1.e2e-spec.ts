/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- rows read loosely in this e2e */
// RX-26: GSTR-1 per GSTIN against a REAL database (pos_test), through the
// real Gstr1Service and TaxService.
//
//  - Scope: the owner's two outlets on one GSTIN are one return; a manager
//    of one outlet gets only it (the other counted, never named); another
//    owner's outlet on the same GSTIN is never read.
//  - The file validates against the vendored GSTN save schema v4.1.
//  - Totals equal the two outlets' GST summaries to the paisa.
//  - Table 13: both prefixes, a cancelled invoice counted.
//  - A credit note against last month's invoice is in this month's CDNR.
//  - The download leaves an audit row; no log line carries a buyer GSTIN.
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/gstr1.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');

import Ajv from 'ajv';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { gstinCheckCharacter } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { TaxService } from 'src/modules/tax/tax.service';
import { Gstr1Service } from 'src/modules/tax/gstr1/gstr1.service';
import { buildEncryptedCustomerPii } from 'src/lib/crypto';
import { purgeBusinesses } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const gstin = (first14: string) => first14 + gstinCheckCharacter(first14);
const G = gstin('27AAPFU0939F1Z');
const BUYER_G = gstin('27AAACR5055K1Z');
const TZ = 'Asia/Kolkata';

const validate = new Ajv({
  strict: false,
  allErrors: true,
  unicodeRegExp: false,
  multipleOfPrecision: 9,
}).compile(
  JSON.parse(
    readFileSync(
      join(
        __dirname,
        '../src/modules/tax/gstr1/schema/gstn-gstr1-save-v4.1-schema.json',
      ),
      'utf8',
    ),
  ),
);

const istDay = (at: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(at);

d('RX-26 GSTR-1 per GSTIN on pos_test', () => {
  let prisma: PrismaService;
  let tax: TaxService;
  let svc: Gstr1Service;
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
  const now = new Date();
  const period = istDay(now).slice(0, 7);
  // A day in the previous month (IST).
  const firstOfMonth = new Date(`${period}-01T12:00:00+05:30`);
  const lastMonthAt = new Date(firstOfMonth.getTime() - 3 * 86_400_000);
  const lastPeriod = istDay(lastMonthAt).slice(0, 7);
  const orders: Record<string, { id: string; invoiceNumber: string }> = {};

  const settings = (prefix: string) => ({
    tax: {
      enabled: true,
      regime: 'gst_india',
      registrationNumber: G,
      legalName: 'Kapda House Private Limited',
      regionCode: '27',
      defaultTaxRate: 5,
      invoicePrefix: prefix,
      financialYearStart: 4,
      gstConfig: { einvoice: { aatoBand: '10cr_plus' } },
    },
  });

  async function business(id: string, ownerId: string, prefix: string) {
    await prisma.business.create({
      data: {
        id,
        name: `RX26 ${prefix} ${run}`,
        slug: `rx26-${prefix.toLowerCase()}-${run}`,
        type: 'retail',
        timezone: TZ,
        currency: 'INR',
        ownerId,
        address: {},
        contact: {},
        businessInfo: {},
        enabledFeatures: ['pos', 'orders'],
        settings: settings(prefix),
      },
    });
    await prisma.businessUser.create({
      data: { businessId: id, userId: ownerId, role: 'restaurant_owner' },
    });
  }

  async function buyer(businessId: string) {
    return prisma.customer.create({
      data: {
        businessId,
        name: 'Shree Uniform Traders',
        createdBy: owner,
        ...buildEncryptedCustomerPii({
          phone: `+9198222${String(++seq).padStart(5, '0')}`,
          taxId: BUYER_G,
        }),
      } as never,
    });
  }

  /** One shirt at 5 % (taxable 1,000) + one jacket at 18 % (2,000.55). */
  async function invoice(
    key: string,
    businessId: string,
    prefix: string,
    opts: { customerId?: string; at?: Date; status?: string } = {},
  ) {
    const n = ++seq;
    const invoiceNumber = `${prefix}2627/${String(n).padStart(6, '0')}`;
    const pricing = {
      subtotal: 3000.55,
      discountAmount: 0,
      serviceCharge: 0,
      taxAmount: 410.1,
      total: 3410.65,
      taxBreakdown: {
        regime: 'gst_india',
        componentTotals: { CGST: 205.05, SGST: 205.05 },
        totalTax: 410.1,
        rateSummary: [],
        items: [
          {
            itemId: 'l1',
            itemName: 'Cotton shirt',
            taxCode: '620520',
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
            taxableValue: 2000.55,
            taxRate: 18,
            components: [
              { name: 'CGST', rate: 9, amount: 180.05 },
              { name: 'SGST', rate: 9, amount: 180.05 },
            ],
            totalTax: 360.1,
          },
        ],
      },
    };
    const order = await prisma.order.create({
      data: {
        orderNumber: `RX26-${run}-${n}`,
        businessId,
        orderType: 'counter',
        status: opts.status ?? 'completed',
        paymentStatus: 'paid',
        customerId: opts.customerId ?? null,
        customerInfo: {},
        items: [
          { id: 'l1', name: 'Cotton shirt', quantity: 1, basePrice: 1050 },
          { id: 'l2', name: 'Jacket', quantity: 2, basePrice: 1180.32 },
        ],
        pricing,
        timestamps: {},
        currency: 'INR',
        invoiceNumber,
        invoicedAt: opts.at ?? now,
      } as never,
    });
    orders[key] = { id: order.id, invoiceNumber };
    return order;
  }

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
        orderNumber: `RX26-${run}`,
        paymentNumber: `RX26P-${run}-${n}`,
        amount: 3410.65,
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
        refundedAt: now,
        creditNoteNumber: `${prefix}2627/C${String(n).padStart(6, '0')}`,
        creditNoteFinancialYear: '2026-27',
      },
    });
  }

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
    svc = new Gstr1Service(prisma, tax);
    for (const [id, name] of [
      [owner, 'Owner'],
      [manager, 'Manager'],
      [otherOwner, 'Other owner'],
    ]) {
      await prisma.user.create({
        data: { id, email: `rx26-${id.slice(0, 8)}@example.test`, name },
      });
    }
    await business(a, owner, 'GA');
    await business(b, owner, 'GB');
    await business(c, otherOwner, 'GC');
    await prisma.businessUser.create({
      data: { businessId: a, userId: manager, role: 'manager' },
    });
    const buyerA = await buyer(a);
    await invoice('a1', a, 'GA', { customerId: buyerA.id });
    await invoice('aLast', a, 'GA', { customerId: buyerA.id, at: lastMonthAt });
    await invoice('b1', b, 'GB');
    await invoice('b2', b, 'GB');
    await invoice('bCancelled', b, 'GB', { status: 'cancelled' });
    await prisma.order.update({
      where: { id: orders.bCancelled.id },
      data: { deletedAt: now },
    });
    await invoice('c1', c, 'GC');
    // Against last month's invoice, issued this month.
    await creditNote('aLast', a, 'GA', 682.13);
    // A B2C refund this month.
    await creditNote('b1', b, 'GB', 341.07);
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

  it('the owner gets both outlets on the GSTIN as one return, never another owner’s', async () => {
    const s = await svc.summary(a, owner, period);
    expect(s.gstin).toBe(G);
    expect(s.outlets.map((o) => o.id).sort()).toEqual([a, b].sort());
    expect(s.outletsNotIncluded).toBe(0);
    expect(JSON.stringify(s)).not.toContain(c);
    expect(JSON.stringify(s)).not.toContain('GC2627');
    // The summary never carries a buyer.
    expect(JSON.stringify(s)).not.toContain(BUYER_G);
    expect(JSON.stringify(s)).not.toContain('Shree Uniform');
  });

  it('a manager of one outlet gets only it; the other is counted, not named', async () => {
    const s = await svc.summary(a, manager, period);
    expect(s.outlets.map((o) => o.id)).toEqual([a]);
    expect(s.outletsNotIncluded).toBe(1);
    expect(JSON.stringify(s)).not.toContain(b);
  });

  it('the file validates against the GSTN save schema v4.1', async () => {
    const out = await svc.file(a, owner, period, { ipAddress: '10.0.0.1' });
    const ok = validate(out.file);
    if (!ok) throw new Error(JSON.stringify(validate.errors?.slice(0, 5)));
    expect(out.filename).toBe(
      `GSTR1_${G}_${period.slice(5)}${period.slice(0, 4)}.json`,
    );
    expect(out.file.b2b?.[0].ctin).toBe(BUYER_G);
    // The file has the buyer's GSTIN only: no name, no phone.
    expect(JSON.stringify(out.file)).not.toContain('Shree Uniform');
    expect(JSON.stringify(out.file)).not.toContain('+9198222');
    expect(out.file.b2b?.[0].inv.map((i) => i.inum)).toEqual([
      orders.a1.invoiceNumber,
    ]);
    // The credit note against last month's invoice is this month's.
    expect(out.file.cdnr?.[0].nt[0]).toMatchObject({ val: 682.13 });
    // One audit row on each outlet whose sales are in the file.
    const audits = await prisma.auditLog.findMany({
      where: { businessId: { in: [a, b, c] }, action: 'finance.gstr1.export' },
    });
    expect(audits.map((x) => x.businessId).sort()).toEqual([a, b].sort());
    expect(JSON.stringify(audits.map((x) => x.details))).not.toContain(BUYER_G);
  });

  it('equals the two outlets’ GST summaries to the paisa', async () => {
    const from = `${period}-01`;
    const to = istDay(now);
    const [sa, sb] = await Promise.all([
      tax.getGstSummary(a, from, to),
      tax.getGstSummary(b, from, to),
    ]);
    const s = await svc.summary(a, owner, period);
    const sum = (k: 'taxableValue' | 'cgst' | 'sgst' | 'igst' | 'totalTax') =>
      Math.round((sa.net[k] + sb.net[k]) * 100) / 100;
    expect(s.net.taxableValue).toBe(sum('taxableValue'));
    expect(s.net.cgst).toBe(sum('cgst'));
    expect(s.net.sgst).toBe(sum('sgst'));
    expect(s.net.totalTax).toBe(sum('totalTax'));
    expect(s.reconciliation.matches).toBe(true);
  });

  it('Table 13: one row per outlet prefix, the deleted invoice counted as cancelled', async () => {
    const s = await svc.summary(a, owner, period);
    const inv = s.documents.filter((r) => r.docNum === 1);
    const ga = inv.find((r) => r.from.startsWith('GA'))!;
    const gb = inv.find((r) => r.from.startsWith('GB'))!;
    expect(ga).toMatchObject({ total: 1, cancelled: 0, netIssued: 1 });
    expect(gb).toMatchObject({
      from: orders.b1.invoiceNumber,
      to: orders.bCancelled.invoiceNumber,
      total: 3,
      cancelled: 1,
      netIssued: 2,
    });
    expect(s.documents.filter((r) => r.docNum === 5)).toHaveLength(2);
  });

  it('last month has the invoice and no credit note', async () => {
    const out = await svc.file(a, owner, lastPeriod);
    expect(out.file.b2b?.[0].inv.map((i) => i.inum)).toContain(
      orders.aLast.invoiceNumber,
    );
    expect(out.file.cdnr).toBeUndefined();
  });

  it('no log line carries the buyer GSTIN', () => {
    expect(logs.join('\n')).not.toContain(BUYER_G);
  });
});
