import { describe, expect, it } from 'vitest';
import { DEFAULT_LABEL_SETTINGS, type LabelSettings } from '@ocopus/domain/browser';
import {
  EMPTY_PRINTER_CONFIG,
  createTillPrinter,
  parseCatalogItem,
  parsePrinterConfig,
  priceTagContent,
  priceTagRows,
  priceTagRowsForLines,
  removePrinter,
  tagAmount,
  upsertPrinter,
  type ConfiguredPrinter,
  type DevicePrinterConfig,
  type NativePrintTransport,
  type PrinterTarget,
  type PriceTagBusiness,
} from '../src';

/** RX-14: price tags from the catalog, the label printer role and the label job. */

const shirt = parseCatalogItem({
  id: 'item-ox',
  name: 'Oxford Shirt',
  price: '1299.00',
  mrp: '1299.00',
  categoryId: 'c1',
  translations: { hi: { name: 'ऑक्सफ़र्ड शर्ट' } },
  variantAxes: [
    { key: 'colour', label: 'Colour' },
    { key: 'size', label: 'Size' },
  ],
  variants: [
    {
      id: 'v-navy-l',
      values: { colour: 'Navy', size: 'L' },
      sku: 'OX1-NAVY-L',
      barcode: '2000000000022',
      barcodeFormat: 'EAN13',
      price: null,
      mrp: null,
      isAvailable: true,
      sortOrder: 2,
    },
    {
      id: 'v-navy-m',
      values: { colour: 'Navy', size: 'M' },
      sku: 'OX1-NAVY-M',
      barcode: '2000000000015',
      barcodeFormat: 'EAN13',
      price: '999.00',
      mrp: null,
      isAvailable: true,
      sortOrder: 1,
    },
  ],
});

const business: PriceTagBusiness = {
  name: 'Trendz',
  address: '12 MG Road, Pune 411001',
  email: 'hello@trendz.in',
  phone: '020 4000 1000',
  currency: 'INR',
};

const settings = (over: Partial<LabelSettings> = {}): LabelSettings => ({
  ...DEFAULT_LABEL_SETTINGS,
  ...over,
});

describe('price tag rows', () => {
  it('one per variant in grid order, with the inherited price and MRP', () => {
    const rows = priceTagRows(shirt, 3);
    expect(rows.map((r) => r.key)).toEqual(['v-navy-m', 'v-navy-l']);
    expect(rows[0]).toMatchObject({
      variant: 'Navy / M',
      size: 'M',
      sku: 'OX1-NAVY-M',
      price: '999.00',
      mrp: '1299.00',
      qty: 3,
    });
    expect(rows[1]!.price).toBe('1299.00');
  });

  it('a variant MRP of 0 means the item’s (RX-13)', () => {
    const zero = parseCatalogItem({
      id: 'z',
      name: 'Z',
      price: '100',
      mrp: '150',
      categoryId: 'c',
      variantAxes: [{ key: 'size', label: 'Size' }],
      variants: [
        {
          id: 'v',
          values: { size: 'S' },
          sku: null,
          barcode: null,
          barcodeFormat: null,
          price: null,
          mrp: '0',
          isAvailable: true,
          sortOrder: 1,
        },
      ],
    });
    expect(priceTagRows(zero)[0]!.mrp).toBe('150.00');
  });

  it('a plain item is one row', () => {
    const tee = parseCatalogItem({
      id: 'i2',
      name: 'Tee',
      price: '499',
      categoryId: 'c',
      sku: 'TEE',
      barcode: null,
    });
    expect(priceTagRows(tee)).toMatchObject([{ key: 'i2', variantId: null, sku: 'TEE', qty: 1 }]);
  });

  it('received lines: received less damaged, same SKU added, unknown lines counted', () => {
    const out = priceTagRowsForLines(
      [
        { catalogItemId: 'item-ox', variantId: 'v-navy-m', qty: 4 },
        { catalogItemId: 'item-ox', variantId: 'v-navy-m', qty: 2.6 },
        { catalogItemId: 'item-ox', variantId: 'v-gone', qty: 1 },
        // An item with variants needs the variant.
        { catalogItemId: 'item-ox', variantId: null, qty: 1 },
        { catalogItemId: null, variantId: null, qty: 5 },
        { catalogItemId: 'item-ox', variantId: 'v-navy-l', qty: 0 },
      ],
      [shirt],
    );
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]).toMatchObject({ key: 'v-navy-m', qty: 6 });
    expect(out.unmatched).toBe(3);
  });
});

describe('price tag content (legal metrology)', () => {
  it('MRP incl. of all taxes, the lower selling price, size in cm, maker and care', () => {
    const [m] = priceTagRows(shirt);
    const c = priceTagContent(m!, settings({ sizeChart: { m: 'Chest 102 cm' } }), business);
    expect(c).toEqual({
      name: 'Oxford Shirt',
      detail: 'Navy / M · OX1-NAVY-M',
      barcode: { format: 'ean13', data: '2000000000015' },
      mrp: 'MRP Rs. 1,299.00',
      mrpNote: '(Incl. of all taxes)',
      price: 'Our price Rs. 999.00',
      notes: [
        'Size: M (Chest 102 cm)',
        'Mktd by: Trendz, 12 MG Road, Pune 411001',
        'Customer care: hello@trendz.in, 020 4000 1000',
      ],
    });
  });

  it('settings override the business identity; hang tags carry maker and care', () => {
    const [m] = priceTagRows(shirt);
    const own = priceTagContent(
      m!,
      settings({
        makerRole: 'importer',
        makerName: 'Trendz Imports',
        makerAddress: 'Mumbai 400001',
        careEmail: 'care@trendz.in',
        carePhone: null,
        countryOfOrigin: 'Bangladesh',
        showPrice: false,
      }),
      business,
    );
    expect(own.notes).toEqual([
      'Imported by: Trendz Imports, Mumbai 400001',
      'Customer care: care@trendz.in, 020 4000 1000',
      'Country of origin: Bangladesh',
    ]);
    expect(own.price).toBeNull();
    const hang = priceTagContent(m!, settings({ printMaker: false }), business);
    expect(hang.notes).toEqual([]);
  });

  it('pre-packed goods add net quantity and the month and year of manufacture', () => {
    const [m] = priceTagRows(shirt);
    const c = priceTagContent(m!, settings({ packaged: true, printMaker: false }), business, {
      manufactured: '2026-09',
    });
    expect(c.notes).toEqual(['Net qty: 1 N', 'Mfd: 09/2026']);
    expect(
      priceTagContent(m!, settings({ packaged: true, printMaker: false }), business, {
        manufactured: '2026-13',
      }).notes,
    ).toEqual(['Net qty: 1 N']);
  });

  it('no MRP: the price, no tax note; SKU as Code 128 when there is no barcode; the hi name', () => {
    const tee = parseCatalogItem({
      id: 'i2',
      name: 'Tee',
      price: '499',
      categoryId: 'c',
      sku: 'TEE-1',
    });
    const c = priceTagContent(priceTagRows(tee)[0]!, settings({ printMaker: false }), business);
    expect(c).toMatchObject({ mrp: 'Price Rs. 499.00', mrpNote: null, price: null });
    expect(c.barcode).toEqual({ format: 'code128', data: 'TEE-1' });
    const hi = priceTagContent(priceTagRows(shirt)[0]!, settings(), business, { locale: 'hi' });
    expect(hi.name).toBe('ऑक्सफ़र्ड शर्ट');
  });

  it('formats amounts in Indian grouping, Rs. for rupees', () => {
    expect(tagAmount('129999', 'INR')).toBe('Rs. 1,29,999.00');
    expect(tagAmount(12, 'USD')).toBe('USD 12.00');
  });
});

const latin = (b: Uint8Array) => Buffer.from(b).toString('latin1');
const lan = (host: string): PrinterTarget => ({ transport: 'lan', host, port: 9100 });
const RECEIPT: ConfiguredPrinter = {
  id: 'r',
  name: 'Counter',
  target: lan('10.0.0.2'),
  paperWidth: 80,
  mode: 'text',
};
const TSC: ConfiguredPrinter = {
  id: 'tsc',
  name: 'TSC TE244',
  target: lan('10.0.0.3'),
  paperWidth: 80,
  mode: 'text',
  protocol: 'tspl',
  label: { preset: '50x25', dpi: 203 },
};

describe('label printer role', () => {
  it('a label printer never takes receipts, KOTs or stations; the first becomes the label printer', () => {
    let cfg = upsertPrinter(EMPTY_PRINTER_CONFIG, TSC);
    expect(cfg).toMatchObject({
      receiptPrinterId: null,
      kotPrinterId: null,
      labelPrinterId: 'tsc',
    });
    cfg = upsertPrinter(cfg, RECEIPT);
    expect(cfg).toMatchObject({ receiptPrinterId: 'r', kotPrinterId: 'r', labelPrinterId: 'tsc' });
    const forged = parsePrinterConfig({
      ...cfg,
      receiptPrinterId: 'tsc',
      kotPrinterId: 'tsc',
      stationPrinters: { s1: 'tsc' },
      labelPrinterId: 'r',
    });
    expect(forged).toMatchObject({
      receiptPrinterId: null,
      kotPrinterId: null,
      stationPrinters: {},
      labelPrinterId: null,
    });
    expect(removePrinter(cfg, 'tsc').labelPrinterId).toBeNull();
  });

  it('reads protocol and roll leniently; an unknown roll falls back to 50×25 at 203 dpi', () => {
    const cfg = parsePrinterConfig({
      printers: [
        { ...TSC, protocol: 'zpl', label: { preset: '99x99', dpi: 600 } },
        { ...RECEIPT, protocol: 'ipp' },
      ],
      labelPrinterId: 'tsc',
    });
    expect(cfg.printers[0]).toMatchObject({
      protocol: 'zpl',
      label: { preset: '50x25', dpi: 203 },
    });
    expect(cfg.printers[1]!.protocol).toBeUndefined();
    expect(cfg.printers[1]!.label).toBeUndefined();
  });

  it('a printer edited from receipt to label loses its receipt roles', () => {
    const cfg = upsertPrinter(upsertPrinter(EMPTY_PRINTER_CONFIG, RECEIPT), {
      ...RECEIPT,
      protocol: 'tspl',
      label: { preset: '38x25', dpi: 203 },
    });
    expect(cfg).toMatchObject({ receiptPrinterId: null, kotPrinterId: null });
  });
});

describe('createTillPrinter labels', () => {
  const writes: { target: PrinterTarget; bytes: Uint8Array }[] = [];
  const t: NativePrintTransport = {
    kind: 'capacitor',
    availability: async () => ({
      lan: true,
      bluetooth: false,
      bluetoothPermission: false,
      usb: false,
      sunmi: false,
      imin: false,
    }),
    discover: async () => [],
    requestAccess: async () => true,
    write: async (target, bytes) => {
      writes.push({ target, bytes });
      return { bytes: bytes.length, ms: 1 };
    },
    status: async () => ({ online: true, paperOut: false, coverOpen: false, message: null }),
  };
  const till = (config: DevicePrinterConfig) =>
    createTillPrinter({ transport: t, config: () => config, formatTimestamp: () => 'now' });

  it('sends one TSPL job with each row’s copies to the label printer', async () => {
    writes.length = 0;
    const cfg = upsertPrinter(upsertPrinter(EMPTY_PRINTER_CONFIG, RECEIPT), TSC);
    const p = till(cfg);
    expect(p.labelPrinter()?.id).toBe('tsc');
    const out = await p.printLabels(priceTagRows(shirt, 2), {
      settings: settings({ printMaker: false }),
      business,
    });
    expect(out?.bytes).toBeGreaterThan(0);
    expect(writes).toHaveLength(1);
    expect(writes[0]!.target).toEqual(TSC.target);
    const job = latin(writes[0]!.bytes);
    expect(job.match(/SIZE 50 mm,25 mm/g)).toHaveLength(2);
    expect(job.match(/PRINT 2,1/g)).toHaveLength(2);
    expect(job).toContain('"MRP Rs. 1,299.00"');
    expect(job).toContain('"EAN13"');
  });

  it('ZPL for a Zebra; nothing without a label printer', async () => {
    writes.length = 0;
    const zebra = { ...TSC, protocol: 'zpl' as const };
    await till(upsertPrinter(EMPTY_PRINTER_CONFIG, zebra)).printLabels(priceTagRows(shirt), {
      settings: settings(),
      business,
    });
    expect(latin(writes[0]!.bytes)).toMatch(/^\^XA/);
    expect(
      await till(upsertPrinter(EMPTY_PRINTER_CONFIG, RECEIPT)).printLabels(priceTagRows(shirt), {
        settings: settings(),
        business,
      }),
    ).toBeNull();
  });

  it('a test print on a label printer is a sample tag', async () => {
    writes.length = 0;
    await till(upsertPrinter(EMPTY_PRINTER_CONFIG, TSC)).testPrint(TSC, 'Till 1');
    const job = latin(writes[0]!.bytes);
    expect(job).toContain('"Printer test"');
    expect(job).toContain('PRINT 1,1');
  });
});
