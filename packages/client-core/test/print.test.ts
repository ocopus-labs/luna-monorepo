import { describe, expect, it } from 'vitest';
import {
  EMPTY_PRINTER_CONFIG,
  createPrinterBridge,
  createTillPrinter,
  findSamePrinter,
  parseKot,
  parseLanAddress,
  parsePrinterConfig,
  parseReceipt,
  parseStations,
  receiptDataFromPosReceipt,
  removePrinter,
  routeKot,
  upsertPrinter,
  type ConfiguredPrinter,
  type DevicePrinterConfig,
  type NativePrintTransport,
  type PrinterTarget,
} from '../src';

const latin = (b: Uint8Array) => Buffer.from(b).toString('latin1');

const printer = (
  id: string,
  target: PrinterTarget,
  extra: Partial<ConfiguredPrinter> = {},
): ConfiguredPrinter => ({
  id,
  name: id,
  target,
  paperWidth: 80,
  mode: 'text',
  ...extra,
});

const GRILL = printer('grill', { transport: 'lan', host: '192.168.1.50', port: 9100 });
const BAR = printer(
  'bar',
  { transport: 'bluetooth', address: '66:22:B3:01:02:03' },
  { paperWidth: 58 },
);
const COUNTER = printer('counter', { transport: 'sunmi' });

const stations = parseStations({
  stations: [
    { id: 's-grill', name: 'Grill', isActive: true, categoryIds: ['c-tandoor', 'c-mains'] },
    { id: 's-tandoor', name: 'Tandoor', isActive: true, categoryIds: ['c-tandoor', 'c-breads'] },
    { id: 's-bar', name: 'Bar', isActive: true, categoryIds: ['c-drinks'] },
    { id: 's-off', name: 'Old', isActive: false, categoryIds: ['c-desserts'] },
  ],
});

const kot = parseKot({
  message: 'ok',
  kot: {
    orderNumber: 'ORD-20261014-0031',
    dailyNumber: 31,
    orderType: 'dine_in',
    tableNumber: 'T4',
    tableQrPin: '4821',
    staffName: 'Asha',
    createdAt: '',
    printedAt: '2026-10-14T08:30:00.000Z',
    isReprint: false,
    round: 1,
    items: [
      {
        id: '1',
        menuItemId: 'm1',
        name: 'Paneer Tikka',
        quantity: 2,
        status: 'pending',
        categoryId: 'c-tandoor',
      },
      {
        id: '2',
        menuItemId: 'm2',
        name: 'Butter Naan',
        quantity: 4,
        status: 'pending',
        categoryId: 'c-breads',
      },
      {
        id: '3',
        menuItemId: 'm3',
        name: 'Fresh Lime Soda',
        quantity: 1,
        status: 'pending',
        categoryId: 'c-drinks',
      },
      {
        id: '4',
        menuItemId: 'm4',
        name: 'Gulab Jamun',
        quantity: 2,
        status: 'pending',
        categoryId: 'c-desserts',
      },
      {
        id: '5',
        menuItemId: 'm5',
        name: 'Dal Makhani',
        quantity: 1,
        status: 'pending',
        categoryId: 'c-mains',
      },
      { id: '6', menuItemId: 'm6', name: 'Old line', quantity: 1, status: 'pending' },
    ],
  },
});

const names = (items: readonly { name: string }[]) => items.map((i) => i.name);

describe('routeKot (station → printer)', () => {
  it('prints only each station’s lines on its printer; stations sharing a printer share a ticket', () => {
    const config: DevicePrinterConfig = {
      ...EMPTY_PRINTER_CONFIG,
      printers: [GRILL, BAR],
      stationPrinters: { 's-grill': 'grill', 's-tandoor': 'grill', 's-bar': 'bar' },
    };
    const { tickets, unrouted } = routeKot(kot.items, stations, config);
    expect(tickets).toHaveLength(2);
    expect(tickets[0]).toMatchObject({ printerId: 'grill', stationNames: ['Grill', 'Tandoor'] });
    // Paneer Tikka is in both Grill and Tandoor: printed once on their shared printer.
    expect(names(tickets[0]!.items)).toEqual(['Paneer Tikka', 'Butter Naan', 'Dal Makhani']);
    expect(tickets[1]).toMatchObject({ printerId: 'bar', stationNames: ['Bar'] });
    expect(names(tickets[1]!.items)).toEqual(['Fresh Lime Soda']);
    // Desserts belong to an inactive station, the last line to no category: nowhere to print.
    expect(names(unrouted)).toEqual(['Gulab Jamun', 'Old line']);
  });

  it('a line in two stations on two printers prints on both', () => {
    const config: DevicePrinterConfig = {
      ...EMPTY_PRINTER_CONFIG,
      printers: [GRILL, BAR],
      stationPrinters: { 's-grill': 'grill', 's-tandoor': 'bar' },
    };
    const { tickets } = routeKot(kot.items, stations, config);
    expect(names(tickets.find((t) => t.printerId === 'grill')!.items)).toContain('Paneer Tikka');
    expect(names(tickets.find((t) => t.printerId === 'bar')!.items)).toEqual([
      'Paneer Tikka',
      'Butter Naan',
    ]);
  });

  it('sends what no mapped station takes to the KOT printer, unlabelled', () => {
    const config: DevicePrinterConfig = {
      ...EMPTY_PRINTER_CONFIG,
      printers: [GRILL, COUNTER],
      stationPrinters: { 's-bar': 'missing', 's-grill': 'grill' },
      kotPrinterId: 'counter',
    };
    const { tickets, unrouted } = routeKot(kot.items, stations, config);
    expect(unrouted).toEqual([]);
    const counter = tickets.find((t) => t.printerId === 'counter')!;
    expect(counter.stationNames).toEqual([]);
    expect(names(counter.items)).toEqual([
      'Butter Naan',
      'Fresh Lime Soda',
      'Gulab Jamun',
      'Old line',
    ]);
  });

  it('with only a KOT printer the whole order is one ticket', () => {
    const config = { ...EMPTY_PRINTER_CONFIG, printers: [COUNTER], kotPrinterId: 'counter' };
    const { tickets } = routeKot(kot.items, stations, config);
    expect(tickets).toHaveLength(1);
    expect(tickets[0]!.items).toHaveLength(6);
  });

  it('merges the fallback into a station printer’s ticket and drops the station label', () => {
    const config: DevicePrinterConfig = {
      ...EMPTY_PRINTER_CONFIG,
      printers: [GRILL],
      stationPrinters: { 's-grill': 'grill' },
      kotPrinterId: 'grill',
    };
    const { tickets } = routeKot(kot.items, stations, config);
    expect(tickets).toEqual([expect.objectContaining({ printerId: 'grill', stationNames: [] })]);
    expect(tickets[0]!.items).toHaveLength(6);
  });
});

describe('device printer config', () => {
  it('drops malformed printers and ids that point nowhere', () => {
    const cfg = parsePrinterConfig({
      printers: [
        GRILL,
        { id: 'x', name: 'Bad', target: { transport: 'lan', host: '999.1.1.1', port: 9100 } },
        { id: 'grill', name: 'Dup', target: { transport: 'sunmi' } },
        {
          id: 'u',
          name: '  USB  ',
          target: { transport: 'usb', vendorId: 0x0416, productId: 0x5011 },
          paperWidth: 58,
          mode: 'raster',
          codepageMapping: 'xprinter',
        },
      ],
      receiptPrinterId: 'gone',
      kotPrinterId: 'u',
      stationPrinters: { 's-grill': 'grill', 's-bar': 'gone' },
      cashDrawer: true,
    });
    expect(cfg.printers.map((p) => p.id)).toEqual(['grill', 'u']);
    expect(cfg.printers[1]).toMatchObject({
      name: 'USB',
      paperWidth: 58,
      mode: 'raster',
      codepageMapping: 'xprinter',
    });
    expect(cfg.receiptPrinterId).toBeNull();
    expect(cfg.kotPrinterId).toBe('u');
    expect(cfg.stationPrinters).toEqual({ 's-grill': 'grill' });
    expect(cfg.cashDrawer).toBe(true);
    expect(parsePrinterConfig('junk')).toEqual(EMPTY_PRINTER_CONFIG);
  });

  it('the first printer becomes receipt and KOT printer; removing one clears its roles', () => {
    let cfg = upsertPrinter(EMPTY_PRINTER_CONFIG, GRILL);
    cfg = upsertPrinter(cfg, BAR);
    expect(cfg).toMatchObject({ receiptPrinterId: 'grill', kotPrinterId: 'grill' });
    cfg = { ...cfg, stationPrinters: { 's-bar': 'bar', 's-grill': 'grill' } };
    cfg = removePrinter(cfg, 'grill');
    expect(cfg).toMatchObject({
      receiptPrinterId: null,
      kotPrinterId: null,
      stationPrinters: { 's-bar': 'bar' },
    });
    expect(
      findSamePrinter(cfg, { target: { transport: 'bluetooth', address: '66:22:b3:01:02:03' } })
        ?.id,
    ).toBe('bar');
  });

  it('parses LAN addresses', () => {
    expect(parseLanAddress('192.168.1.50')).toEqual({
      transport: 'lan',
      host: '192.168.1.50',
      port: 9100,
    });
    expect(parseLanAddress(' printer.local ', '9101')).toEqual({
      transport: 'lan',
      host: 'printer.local',
      port: 9101,
    });
    expect(parseLanAddress('192.168.1.256')).toBeNull();
    expect(parseLanAddress('10.0.0.1', '70000')).toBeNull();
    expect(parseLanAddress('')).toBeNull();
  });
});

const receipt = parseReceipt({
  receipt: {
    business: {
      name: 'Chai Point',
      gstin: '29ABCDE1234F1Z5',
      address: '12 MG Road, Bengaluru',
      phone: '080 1234',
    },
    order: {
      id: 'o1',
      orderNumber: 'ORD-1',
      dailyNumber: 7,
      invoiceNumber: 'INV/26-27/0042',
      orderType: 'takeaway',
      status: 'completed',
      paymentStatus: 'paid',
      tableNumber: null,
      staffName: 'Asha',
      currency: 'INR',
      createdAt: '2026-10-07T10:00:00.000Z',
    },
    lines: [
      {
        name: 'Masala dosa',
        quantity: 2,
        unitPrice: 160,
        totalPrice: 336,
        modifiers: ['Large'],
        removals: ['onion'],
      },
    ],
    discounts: [{ type: 'percentage', value: 10, amount: 33.6 }],
    pricing: {
      subtotal: 336,
      discountAmount: 33.6,
      pointsDiscount: 10,
      pointsRedeemed: 100,
      couponCode: null,
      serviceCharge: 15.12,
      deliveryFee: 0,
      taxAmount: 15.38,
      taxLines: [
        { name: 'CGST 2.5%', amount: 7.69 },
        { name: 'SGST 2.5%', amount: 7.69 },
      ],
      total: 322.9,
    },
    payments: [
      {
        id: 'p1',
        paymentNumber: 'P1',
        method: 'cash',
        status: 'completed',
        amount: 200,
        cashReceived: 500,
        change: 300,
        refundedAmount: 0,
        createdAt: '',
      },
      {
        id: 'p2',
        paymentNumber: 'P2',
        method: 'upi',
        status: 'completed',
        amount: 122.9,
        refundedAmount: 0,
        createdAt: '',
      },
      {
        id: 'p3',
        paymentNumber: 'P3',
        method: 'card',
        status: 'failed',
        amount: 122.9,
        refundedAmount: 0,
        createdAt: '',
      },
    ],
    totals: { paid: 322.9, refunded: 0, netPaid: 322.9, tips: 0, balanceDue: 0 },
  },
});

describe('receipt from the server receipt (never recomputed)', () => {
  it('passes every server figure through', () => {
    const d = receiptDataFromPosReceipt(receipt);
    expect(d).toMatchObject({
      businessName: 'Chai Point',
      gstin: '29ABCDE1234F1Z5',
      receiptNumber: 'INV/26-27/0042',
      callNumber: 7,
      captainName: 'Asha',
      subtotal: 336,
      charges: [{ label: 'Service charge', amount: 15.12 }],
      taxBreakdown: [
        { name: 'CGST 2.5%', amount: 7.69 },
        { name: 'SGST 2.5%', amount: 7.69 },
      ],
      discounts: [
        { label: 'Discount (10%)', amount: 33.6 },
        { label: 'Points (100)', amount: 10 },
      ],
      total: 322.9,
      // QA-F1 (RCP-2): printed words, each tender on its own line.
      paymentMethod: 'Cash + UPI',
      amountPaid: 322.9,
      tenders: [
        { label: 'Cash', amount: 200 },
        { label: 'UPI', amount: 122.9 },
      ],
      change: 300,
      fractionDigits: 2,
    });
    // Not a GST document unless the server says so.
    expect(d.documentTitle).toBeUndefined();
    expect(d.gstSummary).toBeUndefined();
    // The line total is the server's 336 (with options), not 2 × 160.
    expect(d.items[0]).toEqual({
      name: 'Masala dosa',
      quantity: 2,
      price: 160,
      lineTotal: 336,
      modifiers: 'Large, No onion',
    });
  });

  it('QA-F1 RCP-1: a tax invoice prints its title, each line’s HSN and rate and the GST by rate', () => {
    const raw = {
      ...receipt,
    };
    const taxInvoice = {
      ...raw,
      documentKind: 'tax_invoice' as const,
      lines: raw.lines.map((l) => ({ ...l, hsn: '996331', taxRate: 5 })),
      gstSummary: [
        {
          rate: 5,
          taxableValueMinor: 30752n,
          components: [
            { name: 'CGST', rate: 2.5, amountMinor: 769n },
            { name: 'SGST', rate: 2.5, amountMinor: 769n },
          ],
        },
      ],
    };
    const d = receiptDataFromPosReceipt(taxInvoice);
    expect(d.documentTitle).toBe('TAX INVOICE');
    expect(d.items[0]).toMatchObject({ hsn: '996331', taxRate: 5 });
    expect(d.gstSummary).toEqual([
      {
        rate: 5,
        taxableValue: 307.52,
        components: [
          { name: 'CGST', rate: 2.5, amount: 7.69 },
          { name: 'SGST', rate: 2.5, amount: 7.69 },
        ],
      },
    ]);
    // A split share is not the tax invoice.
    const share = receiptDataFromPosReceipt({
      ...taxInvoice,
      splitOf: { mode: 'equal', part: 1, parts: 2, billTotalMinor: 32290n },
    });
    expect(share.documentTitle).toBeUndefined();
    expect(share.gstSummary).toBeUndefined();
    expect(share.items[0]?.hsn).toBeUndefined();
  });

  it('CQ-6A: a slab-rated line carries why it has its rate; others and split shares do not', () => {
    const taxInvoice = {
      ...receipt,
      documentKind: 'tax_invoice' as const,
      lines: receipt.lines.map((l, i) =>
        i === 0
          ? { ...l, hsn: '620442', taxRate: 18, taxRule: 'in-apparel-62-gt' }
          : { ...l, hsn: '6109', taxRate: 5 },
      ),
    };
    const d = receiptDataFromPosReceipt(taxInvoice);
    expect(d.items[0]).toMatchObject({
      hsn: '620442',
      taxRate: 18,
      taxRateNote: 'price above ₹2,500',
    });
    expect(d.items.slice(1).every((i) => i.taxRateNote === undefined)).toBe(true);
    const low = receiptDataFromPosReceipt({
      ...taxInvoice,
      lines: [{ ...taxInvoice.lines[0]!, taxRate: 5, taxRule: 'in-apparel-62-lte' }],
    });
    expect(low.items[0]?.taxRateNote).toBe('price up to ₹2,500');
    const share = receiptDataFromPosReceipt({
      ...taxInvoice,
      splitOf: { mode: 'equal', part: 1, parts: 2, billTotalMinor: 32290n },
    });
    expect(share.items[0]?.taxRateNote).toBeUndefined();
  });

  it('QA-F1 RCP-2/3: an on-account bill prints "On account" and its due date; return credit by its word', () => {
    const onAccount = {
      ...receipt,
      dueDate: '2026-11-26',
      payments: [
        { ...receipt.payments[0]!, method: 'on_account', amountMinor: 32290n, changeMinor: null },
      ],
    };
    const d = receiptDataFromPosReceipt(onAccount);
    expect(d.tenders).toEqual([{ label: 'On account', amount: 322.9, onAccount: true }]);
    expect(d.dueDate).toBe('26/11/2026');
    expect(d.paymentMethod).toBe('On account');
    const credit = receiptDataFromPosReceipt({
      ...receipt,
      payments: [{ ...receipt.payments[0]!, method: 'return_credit', changeMinor: null }],
    });
    expect(credit.tenders?.[0]?.label).toBe('Return credit');
    expect(JSON.stringify(credit)).not.toContain('return_credit');
  });

  it('RX-24: a B2B invoice with an IRN prints the signed QR; a split share and no IRN print none', () => {
    expect(receipt.einvoice).toBeNull();
    expect(receiptDataFromPosReceipt(receipt).einvoice).toBeUndefined();
    const einvoice = {
      irn: 'a'.repeat(64),
      ackNo: '112610000000001',
      ackDate: '25-10-2026 15:18',
      signedQrCode: 'eyJhbGciOiJSUzI1NiJ9.e30.c2ln',
    };
    const parsed = parseReceipt({
      receipt: {
        business: { name: 'Kapda House' },
        order: {
          id: 'o2',
          orderNumber: 'ORD-2',
          dailyNumber: 1,
          invoiceNumber: 'INV2627/000001',
          orderType: 'counter',
          status: 'completed',
          paymentStatus: 'paid',
          currency: 'INR',
          createdAt: '2026-10-25T10:00:00.000Z',
        },
        lines: [],
        discounts: [],
        pricing: { subtotal: 0, discountAmount: 0, taxAmount: 0, taxLines: [], total: 0 },
        payments: [],
        totals: { paid: 0, refunded: 0, netPaid: 0, tips: 0, balanceDue: 0 },
        einvoice,
      },
    } as never);
    expect(parsed.einvoice).toEqual(einvoice);
    const b2b = { ...receipt, einvoice };
    expect(receiptDataFromPosReceipt(b2b).einvoice).toEqual(einvoice);
    const split = {
      ...b2b,
      splitOf: { mode: 'equal' as const, part: 1, parts: 2, billTotalMinor: 32290n },
    };
    expect(receiptDataFromPosReceipt(split).einvoice).toBeUndefined();
  });

  it('an app order prints the s.9(5) note instead of GST', () => {
    const app = { ...receipt, taxNote: 'Tax paid by Swiggy (9(5))', appOrder: 'Swiggy #4521' };
    const d = receiptDataFromPosReceipt(app);
    expect(d.taxBreakdown).toEqual([]);
    expect(d.taxNote).toBe('Tax paid by Swiggy (9(5))');
    expect(d.appOrder).toBe('SWIGGY #4521');
  });
});

function fakeTransport() {
  const writes: { target: PrinterTarget; bytes: Uint8Array }[] = [];
  const t: NativePrintTransport = {
    kind: 'capacitor',
    availability: async () => ({
      lan: true,
      bluetooth: true,
      bluetoothPermission: true,
      usb: true,
      sunmi: false,
      imin: false,
    }),
    discover: async () => [],
    requestAccess: async () => true,
    write: async (target, bytes) => {
      if (target.transport === 'bluetooth' && target.address === '00:00:00:00:00:00')
        throw new Error('offline');
      writes.push({ target, bytes });
      return { bytes: bytes.length, ms: 1 };
    },
    status: async () => ({ online: true, paperOut: false, coverOpen: false, message: null }),
  };
  return { t, writes };
}

describe('createTillPrinter', () => {
  const fmt = () => '14 Oct, 2:00 pm';

  it('splits a KOT to its station printers with each printer’s width', async () => {
    const { t, writes } = fakeTransport();
    const config: DevicePrinterConfig = {
      ...EMPTY_PRINTER_CONFIG,
      printers: [GRILL, BAR],
      stationPrinters: { 's-grill': 'grill', 's-bar': 'bar' },
    };
    const till = createTillPrinter({ transport: t, config: () => config, formatTimestamp: fmt });
    const out = await till.printKot(kot, { orderTypeLabel: 'Dine in', stations });
    expect(out).toMatchObject({ printed: 2, failures: [] });
    expect(names(out.unrouted)).toEqual(['Butter Naan', 'Gulab Jamun', 'Old line']);
    const grill = latin(writes.find((w) => w.target.transport === 'lan')!.bytes);
    expect(grill).toContain('GRILL');
    expect(grill).toContain('Order 31');
    expect(grill).toContain('Table PIN: 4821');
    expect(grill).toContain('2 x Paneer Tikka');
    expect(grill).not.toContain('Fresh Lime Soda');
    const bar = latin(writes.find((w) => w.target.transport === 'bluetooth')!.bytes);
    expect(bar).toContain('1 x Fresh Lime Soda');
    expect(bar).toContain('BAR');
    // The bar printer is 58 mm: 32-column rules (─ is 0xC4 in the default code page).
    expect(bar).toContain('\xc4'.repeat(32));
    expect(bar).not.toContain('\xc4'.repeat(33));
  });

  it('reports a printer that fails without losing the others', async () => {
    const { t, writes } = fakeTransport();
    const dead = printer('dead', { transport: 'bluetooth', address: '00:00:00:00:00:00' });
    const config: DevicePrinterConfig = {
      ...EMPTY_PRINTER_CONFIG,
      printers: [GRILL, dead],
      stationPrinters: { 's-grill': 'grill', 's-bar': 'dead' },
    };
    const till = createTillPrinter({ transport: t, config: () => config, formatTimestamp: fmt });
    const out = await till.printKot(kot, { orderTypeLabel: 'Dine in', stations });
    expect(out.printed).toBe(1);
    expect(out.failures.map((f) => f.printer)).toEqual(['dead']);
    expect(writes).toHaveLength(1);
  });

  it('prints the receipt and kicks the drawer on the receipt printer only', async () => {
    const { t, writes } = fakeTransport();
    let config: DevicePrinterConfig = {
      ...EMPTY_PRINTER_CONFIG,
      printers: [GRILL, COUNTER],
      receiptPrinterId: 'counter',
    };
    const till = createTillPrinter({ transport: t, config: () => config, formatTimestamp: fmt });
    expect(await till.printReceipt(receipt)).toMatchObject({ ms: 1 });
    expect(await till.kickDrawer()).toBe(true);
    expect(writes.map((w) => w.target.transport)).toEqual(['sunmi', 'sunmi']);
    const bill = latin(writes[0]!.bytes);
    expect(bill).toContain('INV/26-27/0042');
    expect(bill).toContain('322.90');
    expect(bill).toContain('Points (100)');
    expect(Buffer.from(writes[1]!.bytes).toString('hex')).toBe('1b700019fa');
    config = { ...config, receiptPrinterId: null };
    expect(await till.printReceipt(receipt)).toBeNull();
    expect(await till.kickDrawer()).toBe(false);
  });

  it('refuses a raster printer without a canvas', async () => {
    const { t } = fakeTransport();
    const raster = printer('r', { transport: 'sunmi' }, { mode: 'raster' });
    const till = createTillPrinter({
      transport: t,
      config: () => ({ ...EMPTY_PRINTER_CONFIG, printers: [raster] }),
      formatTimestamp: fmt,
    });
    await expect(till.testPrint(raster)).rejects.toMatchObject({
      code: 'PRINTER_RASTER_UNAVAILABLE',
    });
  });
});

describe('createPrinterBridge (list/print/openDrawer/status)', () => {
  it('resolves ids through the config', async () => {
    const { t, writes } = fakeTransport();
    const bridge = createPrinterBridge(t, () => [GRILL]);
    expect((await bridge.list()).map((p) => p.id)).toEqual(['grill']);
    await bridge.openDrawer('grill');
    expect(Buffer.from(writes[0]!.bytes).toString('hex')).toBe('1b700019fa');
    expect(await bridge.status('grill')).toMatchObject({ online: true });
    await expect(bridge.print('nope', new Uint8Array(1))).rejects.toMatchObject({
      code: 'PRINTER_NOT_CONFIGURED',
    });
  });
});
