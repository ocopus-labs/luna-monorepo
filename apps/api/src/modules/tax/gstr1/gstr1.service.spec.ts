import { BadRequestException, ConflictException } from '@nestjs/common';
import { gstinCheckCharacter } from '@ocopus/domain';
import { priceOrder } from '../utils/order-pricing';
import { Gstr1Service } from './gstr1.service';

/**
 * RX-26 service rules: who is in the return (the caller's own outlets on the
 * GSTIN only, others counted, never named), the GSTIN and period checks, and
 * the export audit row. The real-DB run is test/gstr1.e2e-spec.ts.
 */

const gstin = (first14: string) => first14 + gstinCheckCharacter(first14);
const G = gstin('27AAPFU0939F1Z');

const tax = (over: object = {}) => ({
  enabled: true,
  regime: 'gst_india',
  registrationNumber: G,
  gstConfig: { einvoice: { aatoBand: 'under_5cr' } },
  ...over,
});

const pricing = priceOrder({
  lines: [
    { id: 'l1', name: 'Shirt', amount: 1000, taxRate: 5, taxCode: '6205' },
  ],
  tax: {
    mode: 'regime',
    regime: 'gst_india',
    regionCode: '27',
    placeOfSupply: '27',
  },
});

function build(opts: {
  settings?: object;
  siblings?: Array<{ id: string; ownerId: string; settings?: object }>;
  status?: Record<string, string>;
  members?: Array<{ businessId: string }>;
}) {
  const orderCalls: Array<{ where: { businessId: string } }> = [];
  const prisma = {
    business: {
      findUnique: jest.fn().mockResolvedValue({
        ownerId: 'owner',
        franchiseId: null,
        franchiseRelation: null,
        settings: { tax: tax() },
      }),
      findMany: jest.fn(
        (args: { where: { id?: { in?: string[] }; OR?: unknown } }) => {
          if (args.where.OR) {
            return Promise.resolve(
              (opts.siblings ?? []).map((s) => ({
                name: s.id,
                settings: { tax: tax() },
                ...s,
              })),
            );
          }
          return Promise.resolve(
            (args.where.id?.in ?? []).map((id) => ({
              id,
              name: `Outlet ${id}`,
              type: 'retail',
              timezone: 'Asia/Kolkata',
              settings: { tax: tax() },
              status: opts.status?.[id] ?? 'active',
              closingPurgeAfter:
                opts.status?.[id] === 'deleted'
                  ? new Date(Date.now() + 86_400_000)
                  : null,
              piiErasedAt: null,
            })),
          );
        },
      ),
    },
    businessUser: { findMany: jest.fn().mockResolvedValue(opts.members ?? []) },
    order: {
      findMany: jest.fn((args: { where: { businessId: string } }) => {
        orderCalls.push(args);
        if ('invoiceNumber' in args.where) {
          return Promise.resolve([
            {
              invoiceNumber: `${args.where.businessId.toUpperCase()}2627/000001`,
              status: 'completed',
              deletedAt: null,
              einvoiceStatus: null,
            },
          ]);
        }
        return Promise.resolve([
          {
            id: `o-${args.where.businessId}`,
            orderNumber: 'ORD-1',
            invoiceNumber: `${args.where.businessId.toUpperCase()}2627/000001`,
            invoicedAt: new Date('2026-10-05T06:00:00Z'),
            suppliedAt: null,
            createdAt: new Date('2026-10-05T06:00:00Z'),
            customerId: null,
            customerInfo: null,
            pricing,
            items: [{ id: 'l1', quantity: 1 }],
            status: 'completed',
            paymentStatus: 'paid',
            taxRegime: null,
            channel: null,
          },
        ]);
      }),
    },
    refund: { findMany: jest.fn().mockResolvedValue([]) },
    purchaseReturn: {
      findMany: jest.fn((args: { where: { businessId: string } }) =>
        Promise.resolve(
          args.where.businessId === 'biz'
            ? [{ debitNoteNumber: 'BIZ2627/D000001' }]
            : [],
        ),
      ),
    },
    stockTransfer: {
      findMany: jest.fn((args: { where: { businessId: string } }) =>
        Promise.resolve(
          args.where.businessId === 'biz'
            ? [
                { challanNumber: 'BIZ2627/T000001', status: 'received' },
                { challanNumber: 'BIZ2627/T000002', status: 'cancelled' },
              ]
            : [],
        ),
      ),
    },
    customer: { findMany: jest.fn().mockResolvedValue([]) },
    salesReturn: { findMany: jest.fn().mockResolvedValue([]) },
    einvoiceDocument: { findMany: jest.fn().mockResolvedValue([]) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const taxService = {
    getSettings: jest.fn().mockResolvedValue(opts.settings ?? tax()),
  };
  const service = new Gstr1Service(prisma as never, taxService as never);
  return { service, prisma, orderCalls };
}

describe('RX-26 Gstr1Service scope', () => {
  it('includes owned and managed siblings, counts the rest without naming them', async () => {
    const { service, orderCalls } = build({
      siblings: [
        { id: 'own', ownerId: 'me' },
        { id: 'managed', ownerId: 'other-owner' },
        { id: 'hidden', ownerId: 'other-owner' },
      ],
      members: [{ businessId: 'managed' }],
    });
    const s = await service.summary('biz', 'me', '2026-10');
    expect(s.outlets.map((o) => o.id)).toEqual(['biz', 'own', 'managed']);
    expect(s.outletsNotIncluded).toBe(1);
    expect(JSON.stringify(s)).not.toContain('hidden');
    // Every outlet query names one of the caller's outlets only.
    const queried = new Set(orderCalls.map((c) => c.where.businessId));
    expect([...queried].sort()).toEqual(['biz', 'managed', 'own']);
  });

  it('never reads a suspended sibling (counted instead); a closing one stays in', async () => {
    const { service, orderCalls } = build({
      siblings: [
        { id: 'susp', ownerId: 'me' },
        { id: 'closing', ownerId: 'me' },
      ],
      status: { susp: 'suspended', closing: 'deleted' },
    });
    const s = await service.summary('biz', 'me', '2026-10');
    expect(s.outlets.map((o) => o.id)).toEqual(['biz', 'closing']);
    expect(s.outletsNotIncluded).toBe(1);
    expect(orderCalls.some((c) => c.where.businessId === 'susp')).toBe(false);
  });

  it('asks only for active memberships with a GST report role', async () => {
    const { service, prisma } = build({
      siblings: [{ id: 's', ownerId: 'x' }],
    });
    await service.summary('biz', 'me', '2026-10');
    expect(prisma.businessUser.findMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        userId: 'me',
        status: 'active',
        businessId: { in: ['s'] },
        role: { in: expect.arrayContaining(['accountant', 'manager']) },
      }),
      select: { businessId: true },
    });
  });

  it('merges outlets: Table 13 has each prefix, totals reconcile with the summary', async () => {
    const { service } = build({ siblings: [{ id: 'own', ownerId: 'me' }] });
    const s = await service.summary('biz', 'me', '2026-10');
    expect(s.documents.map((d) => [d.docNum, d.from])).toEqual([
      [1, 'BIZ2627/000001'],
      [1, 'OWN2627/000001'],
      // RX-06: the outlet's purchase-return debit note (nature 4).
      [4, 'BIZ2627/D000001'],
      [12, 'BIZ2627/T000001'],
    ]);
    // RX-09: the cancelled challan is counted, not dropped.
    expect(s.documents[3]).toMatchObject({
      total: 2,
      cancelled: 1,
      netIssued: 1,
    });
    expect(s.invoices.count).toBe(2);
    expect(s.net.taxableValue).toBe(2000);
    expect(s.reconciliation.matches).toBe(true);
    expect(s.hsnMinDigits).toBe(4);
    expect(s).toMatchObject({
      fp: '102026',
      schemaVersion: 'v4.1',
      fileVersion: 'GST3.2.4',
    });
  });
});

describe('RX-26 Gstr1Service checks', () => {
  it('409 GSTR1_NO_GSTIN when GST is off or the GSTIN is invalid', async () => {
    for (const settings of [
      tax({ enabled: false }),
      tax({ registrationNumber: 'X' }),
    ]) {
      const { service } = build({ settings });
      await expect(
        service.summary('biz', 'me', '2026-10'),
      ).rejects.toMatchObject({
        constructor: ConflictException,
        response: expect.objectContaining({ code: 'GSTR1_NO_GSTIN' }),
      });
    }
  });

  it('400 GSTR1_PERIOD_INVALID for anything but YYYY-MM', async () => {
    const { service } = build({});
    for (const p of [undefined, '2026-13', '2026-1', '202610']) {
      await expect(service.summary('biz', 'me', p)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    }
  });

  it('the file download writes one audit row with counts only, and a safe filename', async () => {
    const { service, prisma } = build({});
    const out = await service.file('biz', 'me', '2026-10', {
      ipAddress: '1.2.3.4',
    });
    expect(out.filename).toBe(`GSTR1_${G}_102026.json`);
    expect(out.file.gstin).toBe(G);
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
    const data = prisma.auditLog.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      action: 'finance.gstr1.export',
      details: expect.objectContaining({
        kind: 'gstr1',
        format: 'json',
        rows: 1,
      }),
    });
    expect(JSON.stringify(data)).not.toContain(G);
  });
});
