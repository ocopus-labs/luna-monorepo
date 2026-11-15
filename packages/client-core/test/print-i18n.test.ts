import { describe, expect, it } from 'vitest';
import { KOT_LABELS_EN, type CreateCanvas, type RasterContext } from '@ocopus/print';
import type { LunaLocale } from '@ocopus/i18n';
import {
  EMPTY_PRINTER_CONFIG,
  createTillPrinter,
  kotDataFromPosKot,
  kotLabels,
  parseKot,
  parsePrinterConfig,
  parseReceipt,
  receiptDataFromPosReceipt,
  type ConfiguredPrinter,
  type DevicePrinterConfig,
  type NativePrintTransport,
  type PrinterTarget,
} from '../src';

/**
 * i18n PR 3: KOTs in the printer's language, the bill's local line, and the
 * guarantee that everything English and statutory keeps its bytes.
 */

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const latin = (b: Uint8Array) => Buffer.from(b).toString('latin1');

/** Deterministic canvas (no fonts): one cell per grapheme, a bit pattern from its code points. */
function fakeCanvas(): CreateCanvas {
  const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const cells = (t: string) => Array.from(seg.segment(t), (s) => s.segment);
  return (width, height) => {
    const data = new Uint8ClampedArray(width * height * 4).fill(255);
    let fill = 0;
    const px = (f: string) => Number(/(\d+)px/.exec(f)?.[1] ?? 10);
    const set = (x: number, y: number) => {
      if (x < 0 || y < 0 || x >= width || y >= height) return;
      const i = (y * width + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = fill;
    };
    const ctx: RasterContext = {
      font: '10px monospace',
      textBaseline: 'top',
      get fillStyle() {
        return fill ? '#fff' : '#000';
      },
      set fillStyle(v: unknown) {
        fill = v === '#fff' ? 255 : 0;
      },
      fillRect: (x, y, w, h) => {
        for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) set(xx, yy);
      },
      fillText: (text, x, y) => {
        const size = px(ctx.font);
        const cell = Math.round(size * 0.6);
        cells(text).forEach((g, n) => {
          if (!g.trim()) return;
          const code = [...g].reduce((a, c) => (a * 31 + c.codePointAt(0)!) >>> 0, 7);
          for (let yy = 0; yy < Math.round(size * 0.8); yy++)
            for (let xx = 1; xx < cell - 1; xx++)
              if ((code >> ((xx + yy) % 24)) & 1)
                set(Math.round(x) + n * cell + xx, Math.round(y) + yy);
        });
      },
      measureText: (t) => ({ width: cells(t).length * Math.round(px(ctx.font) * 0.6) }),
      getImageData: (x, y, w, h) => {
        const out = new Uint8ClampedArray(w * h * 4);
        for (let yy = 0; yy < h; yy++)
          out.set(
            data.subarray(((y + yy) * width + x) * 4, ((y + yy) * width + x + w) * 4),
            yy * w * 4,
          );
        return { width: w, height: h, data: out };
      },
    };
    return { getContext: () => ctx };
  };
}

/** The bytes minus every `GS v 0` band, and how many there were. */
function withoutBands(bytes: Uint8Array): { text: Uint8Array; bands: number } {
  const out: number[] = [];
  let bands = 0;
  for (let i = 0; i < bytes.length;) {
    if (bytes[i] === 0x1d && bytes[i + 1] === 0x76 && bytes[i + 2] === 0x30) {
      i += 8 + (bytes[i + 4]! | (bytes[i + 5]! << 8)) * (bytes[i + 6]! | (bytes[i + 7]! << 8));
      bands += 1;
    } else out.push(bytes[i++]!);
  }
  return { text: Uint8Array.from(out), bands };
}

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
      writes.push({ target, bytes });
      return { bytes: bytes.length, ms: 1 };
    },
    status: async () => ({ online: true, paperOut: false, coverOpen: false, message: null }),
  };
  return { t, writes };
}

const lan = (host: string): PrinterTarget => ({ transport: 'lan', host, port: 9100 });
const printer = (id: string, extra: Partial<ConfiguredPrinter> = {}): ConfiguredPrinter => ({
  id,
  name: id,
  target: lan(`10.0.0.${id.length}`),
  paperWidth: 80,
  mode: 'text',
  ...extra,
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
        categoryId: 'c1',
        modifiers: {
          size: { name: 'Large' },
          removals: ['onion'],
          specialInstructions: 'extra spicy',
        },
      },
      {
        id: '2',
        menuItemId: 'm2',
        name: 'Butter Naan',
        quantity: 4,
        status: 'pending',
        categoryId: 'c1',
        // PR 4's multilingual menu name, when the server sends it.
        translations: { hi: { name: 'बटर नान' }, mr: { name: 'बटर नान' } },
      } as never,
    ],
  },
});

const receipt = parseReceipt({
  receipt: {
    business: {
      name: 'Chai Point',
      gstin: '29ABCDE1234F1Z5',
      address: '12 MG Road',
      phone: '080 1234',
    },
    order: {
      id: 'o1',
      orderNumber: 'ORD-1',
      dailyNumber: 7,
      invoiceNumber: 'INV2627/000042',
      invoicedAt: '2026-10-07T10:05:00.000Z',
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
        translations: { hi: { name: 'मसाला डोसा' }, mr: { name: 'मसाला डोसा' } },
      } as never,
      {
        name: 'Filter coffee',
        quantity: 1,
        unitPrice: 40,
        totalPrice: 40,
        modifiers: [],
        removals: [],
      },
    ],
    discounts: [],
    pricing: {
      subtotal: 376,
      discountAmount: 0,
      pointsDiscount: 0,
      pointsRedeemed: 0,
      couponCode: null,
      serviceCharge: 0,
      deliveryFee: 0,
      taxAmount: 18.8,
      taxLines: [
        { name: 'CGST 2.5%', amount: 9.4 },
        { name: 'SGST 2.5%', amount: 9.4 },
      ],
      total: 394.8,
    },
    payments: [
      {
        id: 'p1',
        paymentNumber: 'P1',
        method: 'cash',
        status: 'completed',
        amount: 394.8,
        cashReceived: 400,
        change: 5.2,
        refundedAmount: 0,
        createdAt: '',
      },
    ],
    totals: { paid: 394.8, refunded: 0, netPaid: 394.8, tips: 0, balanceDue: 0 },
  },
});

/** `14 Oct 2026, 14:00` in en, Hindi/Marathi month names otherwise (pinned, Western digits). */
const stamp = (_at: Date, locale: LunaLocale) =>
  ({ en: '14 Oct 2026, 14:00', hi: '14 अक्टू॰ 2026, 14:00', mr: '14 ऑक्टो, 2026, 14:00' })[locale];

function till(config: DevicePrinterConfig, extra: { locale?: LunaLocale; canvas?: boolean } = {}) {
  const { t, writes } = fakeTransport();
  const stamps: LunaLocale[] = [];
  const printer = createTillPrinter({
    transport: t,
    config: () => config,
    formatTimestamp: (at, locale) => {
      stamps.push(locale);
      return stamp(at, locale);
    },
    ...(extra.canvas !== false && { createCanvas: fakeCanvas() }),
    ...(extra.locale && { locale: () => extra.locale! }),
  });
  return { printer, writes, stamps };
}

describe('printed words', () => {
  it('English labels are exactly the ones the KOT has always printed', () => {
    const en = kotLabels('en');
    expect([en.kot, en.reprint, en.void, en.voidStop]).toEqual([
      KOT_LABELS_EN.kot,
      KOT_LABELS_EN.reprint,
      KOT_LABELS_EN.void,
      KOT_LABELS_EN.voidStop,
    ]);
    expect(en.order('27')).toBe(KOT_LABELS_EN.order('27'));
    expect(en.orderTable('Dine-in', 'T4')).toBe(KOT_LABELS_EN.orderTable('Dine-in', 'T4'));
    expect(en.tablePin('4821')).toBe(KOT_LABELS_EN.tablePin('4821'));
    expect(en.note('x')).toBe(KOT_LABELS_EN.note('x'));
    expect([en.food!(true), en.food!(false)]).toEqual([
      KOT_LABELS_EN.food!(true),
      KOT_LABELS_EN.food!(false),
    ]);
  });

  it('CQ-20: a KOT line keeps its veg mark; the hi tag is in Hindi', () => {
    const marked = { ...kot, items: kot.items.map((i, n) => ({ ...i, veg: n === 0 })) };
    const data = kotDataFromPosKot(marked, { orderTypeLabel: 'Dine-in' });
    expect(data.items.map((i) => i.veg)).toEqual(marked.items.map((_, n) => n === 0));
    expect(kotLabels('hi').food!(false)).toBe('(मांसाहारी)');
  });

  it('hi and mr words keep the numbers as given (Western digits)', () => {
    expect(kotLabels('hi').order('27')).toBe('ऑर्डर 27');
    expect(kotLabels('mr').orderTable('डाइन-इन', 'T4')).toBe('डाइन-इन - टेबल T4');
    expect(kotLabels('mr').tablePin('4821')).toBe('टेबल PIN: 4821');
  });

  it('a KOT in hi/mr words the order type and removals, and uses the menu’s name when it has one', () => {
    const mr = kotDataFromPosKot(kot, { orderTypeLabel: 'Dine-in', locale: 'mr' });
    expect(mr.orderType).toBe('डाइन-इन');
    expect(mr.items[0]).toMatchObject({ name: 'Paneer Tikka', details: ['Large', 'onion नको'] });
    expect(mr.items[1]!.name).toBe('बटर नान');
    const hi = kotDataFromPosKot(kot, { orderTypeLabel: 'Dine-in', locale: 'hi' });
    expect(hi.items[0]!.details).toEqual(['Large', 'बिना onion']);
    // English: as before (the caller's label, the line's own details).
    const en = kotDataFromPosKot(kot, { orderTypeLabel: 'Dine-in', locale: 'en' });
    expect(en).toEqual(kotDataFromPosKot(kot, { orderTypeLabel: 'Dine-in' }));
    expect(en.items[0]!.details).toEqual(['Large', 'No onion']);
  });
});

describe('KOT golden bytes (en, hi, mr; 80 and 58 mm)', () => {
  for (const locale of ['en', 'hi', 'mr'] as const)
    for (const paperWidth of [80, 58] as const) {
      it(`${locale} ${paperWidth} mm`, async () => {
        const kitchen = printer('kitchen', { paperWidth, language: locale });
        const {
          printer: p,
          writes,
          stamps,
        } = till({
          ...EMPTY_PRINTER_CONFIG,
          printers: [kitchen],
          kotPrinterId: 'kitchen',
        });
        const out = await p.printKot(kot, { orderTypeLabel: 'Dine-in', stations: [] });
        expect(out).toMatchObject({ printed: 1, failures: [] });
        expect(stamps).toEqual([locale]);
        const bytes = writes[0]!.bytes;
        const { text, bands } = withoutBands(bytes);
        const t = latin(text);
        // Latin lines keep their text bytes in every language.
        for (const kept of [
          'KOT',
          'ORD-20261014-0031',
          '2 x Paneer Tikka',
          '   - Large',
          '   >> extra spicy',
        ])
          expect(t).toContain(kept);
        expect(t).not.toMatch(/\?{2,}/);
        if (locale === 'en') {
          expect(bands).toBe(0);
          expect(t).toContain('14 Oct 2026, 14:00 - Asha');
          expect(t).toContain('Order 31');
          expect(t).toContain('Dine-in - Table T4');
          expect(t).toContain('Table PIN: 4821');
          expect(t).toContain('   - No onion');
          expect(t).toContain('4 x Butter Naan');
        } else {
          // ऑर्डर 31, the type/table line, the PIN, the date (local month), the removal, बटर नान.
          expect(bands).toBe(6);
          expect(t).not.toContain('Order 31');
        }
        expect(hex(bytes)).toMatchSnapshot();
      });
    }

  it('an English KOT is the text-mode ticket, byte for byte, with or without a canvas', async () => {
    const cfg = { ...EMPTY_PRINTER_CONFIG, printers: [printer('k')], kotPrinterId: 'k' };
    const a = till(cfg);
    const b = till(cfg, { canvas: false });
    await a.printer.printKot(kot, { orderTypeLabel: 'Dine-in', stations: [] });
    await b.printer.printKot(kot, { orderTypeLabel: 'Dine-in', stations: [] });
    expect(hex(a.writes[0]!.bytes)).toBe(hex(b.writes[0]!.bytes));
  });

  it('a printer with no language follows the device; with no canvas it prints English', async () => {
    const cfg = { ...EMPTY_PRINTER_CONFIG, printers: [printer('k')], kotPrinterId: 'k' };
    const hi = till(cfg, { locale: 'hi' });
    await hi.printer.printKot(kot, { orderTypeLabel: 'Dine-in', stations: [] });
    expect(hi.stamps).toEqual(['hi']);
    expect(withoutBands(hi.writes[0]!.bytes).bands).toBeGreaterThan(0);
    const blind = till(cfg, { locale: 'hi', canvas: false });
    await blind.printer.printKot(kot, { orderTypeLabel: 'Dine-in', stations: [] });
    expect(blind.stamps).toEqual(['en']);
    expect(latin(blind.writes[0]!.bytes)).toContain('Order 31');
    // A printer's own language beats the device's.
    const mr = till({ ...cfg, printers: [printer('k', { language: 'en' })] }, { locale: 'mr' });
    await mr.printer.printKot(kot, { orderTypeLabel: 'Dine-in', stations: [] });
    expect(withoutBands(mr.writes[0]!.bytes).bands).toBe(0);
  });
});

describe('bill: English body + local line (decision D1)', () => {
  const english = async () => {
    const { printer: p, writes } = till({
      ...EMPTY_PRINTER_CONFIG,
      printers: [printer('counter', { language: 'en' })],
      receiptPrinterId: 'counter',
    });
    await p.printReceipt(receipt);
    return writes[0]!.bytes;
  };

  for (const locale of ['hi', 'mr'] as const)
    for (const paperWidth of [80, 58] as const) {
      it(`${locale} ${paperWidth} mm: the English bill plus local lines, nothing else changed`, async () => {
        const counter = printer('counter', { language: locale, paperWidth });
        const {
          printer: p,
          writes,
          stamps,
        } = till({
          ...EMPTY_PRINTER_CONFIG,
          printers: [counter],
          receiptPrinterId: 'counter',
        });
        await p.printReceipt(receipt);
        // Bills are dated in English whatever the language.
        expect(stamps).toEqual(['en']);
        const bytes = writes[0]!.bytes;
        const { text, bands } = withoutBands(bytes);
        // मसाला डोसा under the dosa line, the thank-you under the English one.
        expect(bands).toBe(2);
        const plain = till({
          ...EMPTY_PRINTER_CONFIG,
          printers: [printer('counter', { language: 'en', paperWidth })],
          receiptPrinterId: 'counter',
        });
        await plain.printer.printReceipt(receipt);
        expect(hex(text)).toBe(hex(plain.writes[0]!.bytes));
        const t = latin(text);
        for (const statutory of [
          'GSTIN: 29ABCDE1234F1Z5',
          'Bill #: INV2627/000042',
          'Invoice date: 07/10/2026',
          'CGST 2.5%',
          '9.40',
          '394.80',
        ])
          expect(t).toContain(statutory);
        expect(hex(bytes)).toMatchSnapshot();
      });
    }

  it('the setting off, or an English receipt printer, prints the English bill unchanged', async () => {
    const off = till({
      ...EMPTY_PRINTER_CONFIG,
      printers: [printer('counter', { language: 'mr' })],
      receiptPrinterId: 'counter',
      billLocalLine: false,
    });
    await off.printer.printReceipt(receipt);
    expect(hex(off.writes[0]!.bytes)).toBe(hex(await english()));
  });

  it('a provisional bill (offline) gets the local thank-you too', async () => {
    const { printer: p, writes } = till({
      ...EMPTY_PRINTER_CONFIG,
      printers: [printer('counter', { language: 'hi' })],
      receiptPrinterId: 'counter',
    });
    const data = receiptDataFromPosReceipt(receipt);
    await p.printBill({ ...data, provisional: { reference: 'A1-0042' } });
    const { text, bands } = withoutBands(writes[0]!.bytes);
    expect(bands).toBe(1);
    expect(latin(text)).toContain('BILL - NOT A TAX INVOICE');
  });

  it('receipt data: the local line only where the menu has a different name', () => {
    const d = receiptDataFromPosReceipt(receipt, { localLocale: 'mr' });
    expect(d.items.map((i) => i.localName)).toEqual(['मसाला डोसा', undefined]);
    expect(d.localThanks).toBe('धन्यवाद! पुन्हा भेट द्या.');
    // Money untouched.
    const en = receiptDataFromPosReceipt(receipt);
    expect({
      ...d,
      items: d.items.map(({ localName: _, ...i }) => i),
      localThanks: undefined,
    }).toEqual({
      ...en,
      localThanks: undefined,
    });
    expect(receiptDataFromPosReceipt(receipt, { localLocale: 'en' })).toEqual(en);
  });
});

describe('printer config', () => {
  it('keeps a valid ticket language, drops anything else; the bill line defaults on', () => {
    const cfg = parsePrinterConfig({
      printers: [
        {
          id: 'a',
          name: 'A',
          target: lan('10.0.0.1'),
          paperWidth: 80,
          mode: 'text',
          language: 'mr',
        },
        {
          id: 'b',
          name: 'B',
          target: lan('10.0.0.2'),
          paperWidth: 58,
          mode: 'text',
          language: 'ta',
        },
      ],
    });
    expect(cfg.printers.map((p) => p.language)).toEqual(['mr', undefined]);
    expect(cfg.billLocalLine).toBe(true);
    expect(parsePrinterConfig({ billLocalLine: false }).billLocalLine).toBe(false);
  });
});
