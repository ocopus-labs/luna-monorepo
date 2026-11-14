import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CreateOrderDto } from './dto';
import { priceSubmittedLines, type PricingMenu } from './order-line-pricing';
import { buildOrderReceipt } from './order-receipt';

describe('CreateOrderDto line limits', () => {
  const errors = (items: unknown[]) =>
    validateSync(
      plainToInstance(CreateOrderDto, { orderType: 'takeaway', items }),
    ).map((e) => e.property);
  const line = (quantity: number) => ({
    menuItemId: 'm-1',
    name: 'Burger',
    quantity,
    basePrice: 100,
  });

  it('quantity is a whole number from 1 to 999; 1..200 lines', () => {
    expect(errors([line(2)])).toEqual([]);
    expect(errors([line(1.5)])).toEqual(['items']);
    expect(errors([line(0)])).toEqual(['items']);
    expect(errors([line(1000)])).toEqual(['items']);
    expect(errors([])).toEqual(['items']);
    expect(errors(Array.from({ length: 201 }, () => line(1)))).toEqual([
      'items',
    ]);
  });
});

const menu: PricingMenu = {
  items: [
    {
      id: 'm-burger',
      name: 'Burger',
      price: 120.5,
      isAvailable: true,
      modifierGroupIds: ['g-sauce'],
    },
    {
      id: 'm-fries',
      name: 'Fries',
      price: 60,
      isAvailable: true,
    },
    {
      id: 'm-combo',
      name: 'Combo',
      price: 160,
      isAvailable: true,
      isCombo: true,
      comboComponents: [
        { menuItemId: 'm-burger', quantity: 1 },
        { menuItemId: 'm-fries', quantity: 2 },
      ],
    },
    { id: 'm-off', name: 'Shake', price: 90, isAvailable: false },
  ],
  modifierGroups: [
    {
      id: 'g-sauce',
      name: 'Sauce',
      multiSelect: true,
      options: [{ id: 'o-bbq', name: 'BBQ', price: 10.25 }],
    },
  ],
};

describe('priceSubmittedLines', () => {
  it('charges menu prices × quantity, rounded to 2 dp', () => {
    const [line] = priceSubmittedLines(menu, [
      {
        menuItemId: 'm-burger',
        name: 'whatever',
        quantity: 3,
        basePrice: 120.5,
        modifiers: { addOns: [{ id: 'o-bbq', name: 'x', price: 10.25 }] },
      },
    ]);
    expect(line).toMatchObject({
      name: 'Burger',
      basePrice: 120.5,
      modifierUnitPrice: 10.25,
      totalPrice: 392.25,
    });
  });

  it('sells a combo whose components are all available', () => {
    expect(
      priceSubmittedLines(menu, [
        { menuItemId: 'm-combo', quantity: 1, basePrice: 160 },
      ])[0].totalPrice,
    ).toBe(160);
  });

  it('allowUnavailable lifts availability only, never the price check', () => {
    expect(
      priceSubmittedLines(
        menu,
        [{ menuItemId: 'm-off', quantity: 1, basePrice: 90 }],
        { allowUnavailable: true },
      )[0].totalPrice,
    ).toBe(90);
    expect(() =>
      priceSubmittedLines(
        menu,
        [{ menuItemId: 'm-off', quantity: 1, basePrice: 1 }],
        { allowUnavailable: true },
      ),
    ).toThrow(BadRequestException);
  });

  it('allowUnavailable (appointment checkout) still bills a service with a required group and a removed combo component', () => {
    const service = {
      ...menu,
      items: [
        ...menu.items,
        {
          id: 'm-cut',
          name: 'Haircut',
          price: 500,
          isAvailable: true,
          modifierGroupIds: ['g-req'],
        },
        {
          id: 'm-pack',
          name: 'Spa pack',
          price: 900,
          isAvailable: true,
          isCombo: true,
          comboComponents: [{ menuItemId: 'gone', quantity: 1 }],
        },
      ],
      modifierGroups: [
        ...(menu.modifierGroups ?? []),
        {
          id: 'g-req',
          name: 'Stylist level',
          required: true,
          options: [{ id: 'o-sr', name: 'Senior', price: 200 }],
        },
      ],
    };
    const lines = [
      { menuItemId: 'm-cut', quantity: 1, basePrice: 500 },
      { menuItemId: 'm-pack', quantity: 1, basePrice: 900 },
    ];
    expect(() => priceSubmittedLines(service, lines)).toThrow(
      BadRequestException,
    );
    expect(
      priceSubmittedLines(service, lines, { allowUnavailable: true }).map(
        (l) => l.totalPrice,
      ),
    ).toEqual([500, 900]);
    // Prices and unknown options are still checked.
    expect(() =>
      priceSubmittedLines(
        service,
        [
          {
            menuItemId: 'm-cut',
            quantity: 1,
            basePrice: 500,
            modifiers: { addOns: [{ id: 'o-sr', name: 'Senior', price: 0 }] },
          },
        ],
        { allowUnavailable: true },
      ),
    ).toThrow('Price mismatch');
  });

  it('names the offending line in the error details', () => {
    try {
      priceSubmittedLines(menu, [
        { menuItemId: 'm-fries', quantity: 1, basePrice: 60 },
        { menuItemId: 'nope', name: 'Ghost', quantity: 1, basePrice: 1 },
      ]);
      fail('expected a 400');
    } catch (e) {
      expect((e as BadRequestException).getResponse()).toMatchObject({
        code: 'ORDER_ITEM_INVALID',
        details: { reason: 'item_not_found', lineIndex: 1, menuItemId: 'nope' },
      });
    }
  });
});

// Recipe consumption moved to src/lib/inventory/consumption.spec.ts (BE-INV-04).

describe('buildOrderReceipt (BE-POS-07)', () => {
  const order = {
    id: 'o-1',
    orderNumber: 'ORD-7',
    invoiceNumber: 'INV/26-27/0001',
    orderType: 'dine_in',
    status: 'completed',
    paymentStatus: 'paid',
    tableNumber: null,
    staffName: 'Asha',
    currency: 'INR',
    createdAt: '2026-10-07T10:00:00.000Z',
    customerInfo: { name: 'Rahul', phone: '+919812345678' },
    table: { displayName: 'T4', tableNumber: '4' },
    items: [
      {
        id: 'i-1',
        menuItemId: 'm-burger',
        name: 'Burger',
        quantity: 2,
        basePrice: 100,
        totalPrice: 220,
        status: 'served',
        modifiers: {
          size: { id: 'sz', name: 'Large', price: 10 },
          addOns: [{ id: 'a', name: 'Cheese', price: 0 }],
          removals: ['Onion'],
        },
      },
      {
        id: 'i-2',
        menuItemId: 'm-fries',
        name: 'Fries',
        quantity: 1,
        basePrice: 60,
        totalPrice: 60,
        status: 'cancelled',
      },
    ],
    pricing: {
      subtotal: 220,
      taxRate: 5,
      taxAmount: 11,
      discountAmount: 0,
      serviceCharge: 0,
      total: 231,
      taxBreakdown: {
        regime: 'gst_india',
        componentTotals: { CGST: 5.5, SGST: 5.5 },
        totalTax: 11,
      },
    },
    discountsApplied: [],
  };
  const payments = [
    {
      id: 'p-1',
      paymentNumber: 'PAY-1',
      method: 'cash',
      status: 'completed',
      amount: '131.00',
      refunds: [],
      receipt: { change: 19, receiptNumber: 'R-1' },
      createdAt: '2026-10-07T10:05:00.000Z',
    },
    {
      id: 'p-2',
      paymentNumber: 'PAY-2',
      method: 'card',
      status: 'completed',
      amount: '100.00',
      refunds: [],
      receipt: { transactionReference: 'AUTH-9', tipAmount: 20 },
      createdAt: '2026-10-07T10:06:00.000Z',
    },
  ];
  const business = {
    name: 'Cafe',
    address: { street: '1 MG Road', city: 'Bengaluru', state: 'KA' },
    contact: { phone: '080-1234' },
    businessInfo: { gstin: '29ABCDE1234F1Z5' },
  };

  it('RX-19: a retail invoice carries its number for the receipt barcode; a restaurant or an uninvoiced bill does not', () => {
    const retail = { ...business, type: 'retail' };
    expect(
      buildOrderReceipt(order, payments, retail).order.invoiceBarcode,
    ).toBe('INV/26-27/0001');
    expect(
      buildOrderReceipt(order, payments, { ...business, type: 'restaurant' })
        .order.invoiceBarcode,
    ).toBeUndefined();
    expect(
      buildOrderReceipt(order, payments, business).order.invoiceBarcode,
    ).toBeUndefined();
    expect(
      buildOrderReceipt({ ...order, invoiceNumber: null }, payments, retail)
        .order.invoiceBarcode,
    ).toBeUndefined();
  });

  it('lists every payment of a split and the server GST lines', () => {
    const r = buildOrderReceipt(order, payments, business);
    expect(r.payments.map((p) => [p.method, p.amount])).toEqual([
      ['cash', 131],
      ['card', 100],
    ]);
    expect(r.payments[0]).toMatchObject({ change: 19, receiptNumber: 'R-1' });
    expect(r.payments[1]).toMatchObject({
      transactionReference: 'AUTH-9',
      tipAmount: 20,
    });
    expect(r.pricing.taxLines).toEqual([
      { name: 'CGST', amount: 5.5 },
      { name: 'SGST', amount: 5.5 },
    ]);
    expect(r.totals).toEqual({
      paid: 231,
      refunded: 0,
      netPaid: 231,
      tips: 20,
      balanceDue: 0,
    });
    expect(r.business).toEqual({
      name: 'Cafe',
      address: '1 MG Road, Bengaluru, KA',
      phone: '080-1234',
      gstin: '29ABCDE1234F1Z5',
    });
    expect(r.order).toMatchObject({ tableNumber: 'T4', staffName: 'Asha' });
  });

  it('QA P0-5: the tip column is read first, and summed apart from what was paid', () => {
    const r = buildOrderReceipt(
      order,
      [
        { ...payments[0], tipAmount: '15.00' },
        { ...payments[1], tipAmount: '0' },
      ],
      business,
    );
    expect(r.payments[0]).toMatchObject({ tipAmount: 15 });
    // An older row with no column value keeps its receipt JSON tip.
    expect(r.payments[1]).toMatchObject({ tipAmount: 20 });
    expect(r.totals).toMatchObject({ paid: 231, tips: 35, balanceDue: 0 });
  });

  it('drops cancelled lines and shows option names and unit prices', () => {
    const r = buildOrderReceipt(order, payments, business);
    expect(r.lines).toEqual([
      {
        name: 'Burger',
        quantity: 2,
        unitPrice: 110,
        totalPrice: 220,
        modifiers: ['Large', 'Cheese'],
        removals: ['Onion'],
      },
    ]);
  });

  it('CQ-16: carries the customer as name + last four digits only, never the number or email', () => {
    const r = buildOrderReceipt(order, payments, business);
    const text = JSON.stringify(r);
    expect(r.order.customer).toEqual({ name: 'Rahul', phoneLast4: '5678' });
    expect(text).not.toContain('9812345678');
    expect(text).not.toMatch(/@/);
  });

  it('a partly paid order shows the balance; deleted payments are ignored', () => {
    const r = buildOrderReceipt(
      order,
      [payments[0], { ...payments[1], deletedAt: new Date() }],
      business,
    );
    expect(r.payments).toHaveLength(1);
    expect(r.totals).toMatchObject({ paid: 131, balanceDue: 100 });
  });

  it('a declined or pending attempt is not on the receipt', () => {
    const r = buildOrderReceipt(
      order,
      [
        { ...payments[1], id: 'p-0', status: 'failed' },
        { ...payments[1], id: 'p-00', status: 'pending' },
        ...payments,
      ],
      business,
    );
    expect(r.payments.map((p) => p.id)).toEqual(['p-1', 'p-2']);
    expect(r.totals.paid).toBe(231);
  });
});
