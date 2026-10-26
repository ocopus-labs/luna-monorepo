import { gstinCheckCharacter } from '@ocopus/domain';
import { priceOrder } from '../utils/order-pricing';
import { Gstr1Service } from './gstr1.service';

jest.mock('../utils/gst-return', () => {
  const actual = jest.requireActual<typeof import('../utils/gst-return')>(
    '../utils/gst-return',
  );
  return {
    ...actual,
    // The GST summary's fold, off by one paisa of tax.
    buildGstReturn: (i: Parameters<typeof actual.buildGstReturn>[0]) => {
      const out = actual.buildGstReturn(i);
      return { ...out, net: { ...out.net, totalTax: out.net.totalTax + 0.01 } };
    },
  };
});

/**
 * RX-26 reconciliation guard (see gstr1.service.spec.ts for the scope rules): who is in the return (the caller's own outlets on the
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
    purchaseReturn: { findMany: jest.fn().mockResolvedValue([]) },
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

describe('RX-26 reconciliation guard', () => {
  it('a GSTR-1 that does not equal the GST summary carries a blocking problem', async () => {
    const { service } = build({});
    const s = await service.summary('biz', 'me', '2026-10');
    expect(s.reconciliation.matches).toBe(false);
    expect(s.problems).toContainEqual(
      expect.objectContaining({
        code: 'reconciliation_mismatch',
        blocking: true,
      }),
    );
  });
});
