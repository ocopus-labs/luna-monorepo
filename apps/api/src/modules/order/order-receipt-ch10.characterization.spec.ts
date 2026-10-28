/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- jest mock args are untyped */
// CH-10 characterisation: the thermal receipt (getThermalReceiptData) and the
// per-order receipt (getOrderReceipt). The `ReceiptData` handed to the
// printer is pinned key for key (JSON snapshot), for a bill that reaches
// every section and for a bare one, before the split into order/receipt/.
// Fixtures: test/helpers/order-ch10-harness.ts.
jest.mock('./order.gateway', () => ({ OrderGateway: class OrderGateway {} }));
jest.mock('src/modules/subscription/usage-tracking.service', () => ({
  UsageTrackingService: class UsageTrackingService {},
}));
jest.mock('src/modules/table/table.service', () => ({
  TableService: class TableService {},
}));
jest.mock('src/modules/loyalty/loyalty.service', () => ({
  LoyaltyService: class LoyaltyService {},
}));
jest.mock('src/modules/tax/tax.service', () => ({
  TaxService: class TaxService {},
}));
jest.mock('src/modules/tax', () => ({
  TaxService: class TaxService {},
  resolvePlaceOfSupply: jest.requireActual(
    'src/modules/tax/utils/place-of-supply',
  ).resolvePlaceOfSupply,
  resolveTaxSettings: jest.requireActual('src/modules/tax/utils/tax-settings')
    .resolveTaxSettings,
  assignCreditNoteNumberInTx: jest.requireActual(
    'src/modules/tax/utils/credit-note-number',
  ).assignCreditNoteNumberInTx,
}));
jest.mock('src/modules/inventory/inventory.service', () => ({
  InventoryService: class InventoryService {},
}));
jest.mock('src/modules/menu/menu.service', () => ({
  MenuService: class MenuService {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  ...jest.requireActual('src/lib/common'),
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));
jest.mock('src/lib/einvoice', () => ({
  einvoicePrintFor: jest.fn((_p: unknown, _b: string, o: { irn?: string }) =>
    Promise.resolve(
      o.irn ? { irn: o.irn, ackNo: '1', ackDate: '20-10-2026', qr: 'q' } : null,
    ),
  ),
  ewayBillPrintFor: jest.fn((_p: unknown, _b: string, o: { irn?: string }) =>
    Promise.resolve(
      o.irn ? { number: '1234', validUntil: '21-10-2026' } : null,
    ),
  ),
}));
jest.mock('src/lib/menu/menu-name-translations', () => ({
  ...jest.requireActual('src/lib/menu/menu-name-translations'),
  loadMenuNameTranslations: jest.fn(() =>
    Promise.resolve(new Map([['m-a', { hi: 'चाय' }]])),
  ),
}));

import {
  AT,
  BIZ,
  ch10Service,
  fakePrisma,
  line,
  muteLoggers,
  orderRow,
  printedJson,
  type Row,
} from '../../../test/helpers/order-ch10-harness';

muteLoggers();

const GSTIN = '27AAPFU0939F1ZV';

const business = (over: Row = {}): Row => ({
  name: 'Chai Point',
  type: 'retail',
  logo: null,
  address: { street: '1 MG Rd', city: 'Pune', state: 'MH', zip: '411001' },
  contact: { phone: '+91 98200 00000' },
  businessInfo: {},
  timezone: 'Asia/Kolkata',
  settings: { tax: { regime: 'gst_india', registrationNumber: GSTIN } },
  ...over,
});

const payment = (over: Row = {}): Row => ({
  id: 'p-1',
  paymentNumber: 'PAY-1',
  method: 'cash',
  status: 'completed',
  amount: 300,
  refundedAmount: 0,
  receipt: { cashReceived: 500, change: 120.255 },
  createdAt: AT,
  deletedAt: null,
  ...over,
});

/** A retail tax invoice reaching every section of the thermal receipt. */
const richOrder = (): Row =>
  orderRow({
    invoiceNumber: 'INV2627/000123',
    invoicedAt: new Date('2026-10-21T10:00:00.000Z'),
    suppliedAt: new Date('2026-10-20T10:00:00.000Z'),
    irn: 'IRN-1',
    channel: 'swiggy',
    externalOrderId: '4521',
    staffName: null,
    staff: { id: 'u-9', name: 'Ravi' },
    tableNumber: null,
    table: { displayName: 'Patio 2' },
    salesStaffId: 'u-sell',
    items: [
      line('a', {
        modifiers: {
          size: { id: 's', name: 'Large', price: 10 },
          spiceLevel: { id: 'sp', name: 'Hot', price: 0 },
          addOns: [{ id: 'x', name: 'Ginger', price: 5 }],
        },
        lineDiscount: { type: 'fixed', value: 10, amount: 10 },
        promotions: [
          { id: 'pr-1', name: 'Buy 2', amount: 5 },
          { id: 'pr-2', name: 'Happy hour', amount: 8 },
        ],
        promotionId: 'pr-2',
      }),
      line('b', {
        modifiers: { addOns: [] },
        promotions: [{ id: 'pr-3', name: 'Combo', amount: 4 }],
        promotionId: 'missing',
      }),
      line('c', { status: 'cancelled' }),
      line('d', { soldBy: 'u-line' }),
    ],
    pricing: {
      subtotal: 290,
      discountAmount: 20,
      taxAmount: 14.5,
      total: 300,
      taxNote: 'GST paid by the operator',
      taxContext: {
        mode: 'regime',
        regime: 'gst_india',
        pricesIncludeTax: true,
      },
      taxInclusive: true,
      taxIncluded: 5,
      taxBreakdown: {
        componentTotals: { CGST: 7.25, SGST: 7.25 },
        items: [
          {
            itemId: 'a',
            taxRate: 5,
            taxCode: '9963',
            taxableValue: 95,
            components: [
              { name: 'CGST', rate: 2.5, amount: 2.5 },
              { name: 'SGST', rate: 2.5, amount: 2.5 },
            ],
          },
        ],
      },
    },
    payments: [
      payment(),
      payment({
        id: 'p-2',
        paymentNumber: 'PAY-2',
        method: 'on_account',
        amount: 10,
        receipt: {},
      }),
    ],
    business: business(),
    dueDate: new Date('2026-11-20T00:00:00.000Z'),
  });

const members = [
  { userId: 'u-sell', user: { name: 'Meera Joshi' } },
  { userId: 'u-line', user: { name: 'Kiran Rao' } },
];

describe('thermal receipt (CH-10 characterisation)', () => {
  it('a bill reaching every section: the printer gets the same data', async () => {
    const prisma = fakePrisma({ orders: [richOrder()], members });
    const { service, printService } = ch10Service(prisma);
    const buf = await service.getThermalReceiptData(BIZ, 'o-1');
    expect([...buf]).toEqual([27, 64]);
    expect(prisma.order.findFirst.mock.calls[0][0]).toMatchSnapshot();
    expect(printedJson(printService)).toMatchSnapshot();
  });

  it('an app order under s.9(5): the operator line, no tax invoice', async () => {
    const order = { ...richOrder(), taxRegime: 'ecom_9_5', irn: null };
    const prisma = fakePrisma({ orders: [order], members });
    const { service, printService } = ch10Service(prisma);
    await service.getThermalReceiptData(BIZ, 'o-1');
    expect(printedJson(printService)).toMatchSnapshot();
  });

  it('a bare bill: no payments, no address, no registration', async () => {
    const order = orderRow({
      payments: [],
      table: null,
      staff: null,
      business: business({
        type: 'restaurant',
        address: null,
        contact: null,
        timezone: null,
        settings: {},
        businessInfo: { gstin: 'UNVALIDATED' },
      }),
      items: [line('a', { modifiers: { size: { id: 's', name: '' } } })],
    });
    const prisma = fakePrisma({ orders: [order] });
    const { service, printService } = ch10Service(prisma);
    await service.getThermalReceiptData(BIZ, 'o-1');
    expect(printedJson(printService)).toMatchSnapshot();
    expect(prisma.businessUser.findMany).not.toHaveBeenCalled();
  });

  it('an unknown order is a 404 and nothing prints', async () => {
    const prisma = fakePrisma({ orders: [] });
    const { service, printService } = ch10Service(prisma);
    await expect(service.getThermalReceiptData(BIZ, 'o-x')).rejects.toThrow(
      'Order not found',
    );
    expect(printService.generateReceipt).not.toHaveBeenCalled();
  });
});

describe('per-order receipt (CH-10 characterisation)', () => {
  it('the bill with translations, e-invoice, e-way bill and salespeople', async () => {
    const order = richOrder();
    const prisma = fakePrisma({
      orders: [order],
      payments: order.payments,
      members,
    });
    const { service } = ch10Service(prisma);
    const res = await service.getOrderReceipt(BIZ, 'o-1');
    expect(prisma.payment.findMany.mock.calls[0][0]).toEqual({
      where: { orderId: 'o-1', businessId: BIZ, deletedAt: null },
      orderBy: { createdAt: 'asc' },
    });
    expect(JSON.stringify(res, null, 1)).toMatchSnapshot();
  });

  it('an unknown order is a 404 before the payments are read', async () => {
    const prisma = fakePrisma({ orders: [] });
    const { service } = ch10Service(prisma);
    await expect(service.getOrderReceipt(BIZ, 'o-x')).rejects.toThrow(
      'Order not found',
    );
    expect(prisma.payment.findMany).not.toHaveBeenCalled();
  });
});
