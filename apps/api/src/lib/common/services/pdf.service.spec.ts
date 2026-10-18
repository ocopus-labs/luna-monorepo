import { InternalServerErrorException } from '@nestjs/common';
import { inflateSync } from 'node:zlib';
import { DEVANAGARI_FONT, PdfService, pdfText } from './pdf.service';

/** Every inflated stream of a PDF, as latin1 text. */
function streams(pdf: Buffer): string[] {
  const raw = pdf.toString('latin1');
  const out: string[] = [];
  for (const m of raw.matchAll(/stream\r?\n/g)) {
    const start = m.index + m[0].length;
    const end = raw.indexOf('endstream', start);
    try {
      out.push(inflateSync(pdf.subarray(start, end)).toString('latin1'));
    } catch {
      // Not deflated (or a font program): skip.
    }
  }
  return out;
}

/**
 * The pdfmake crash (finance phase C): the documents use Helvetica, which
 * pdfmake rejected as "not defined", and the rejection was unhandled because
 * pdfmake 0.3's `getBuffer()` returns a promise and ignores callbacks. Fonts
 * are defined now, and any render error is a 500 for that request only.
 */
describe('PdfService', () => {
  const service = new PdfService();

  it('renders an invoice with the Helvetica fonts', async () => {
    const pdf = await service.generateInvoice({
      businessName: 'Masala Junction',
      invoiceNumber: 'INV/2026-27/0001',
      date: new Date('2026-10-05T06:00:00Z'),
      items: [{ name: 'Veg thali', quantity: 2, rate: 280, amount: 560 }],
      subtotal: 560,
      taxBreakdown: [
        { name: 'CGST', rate: '2.5%', amount: 14 },
        { name: 'SGST', rate: '2.5%', amount: 14 },
      ],
      total: 588,
      paymentMethod: 'upi',
      amountPaid: 588,
    });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(1000);
  }, 30_000);

  it('renders a report', async () => {
    const pdf = await service.generateReport({
      title: 'GST summary',
      businessName: 'Masala Junction',
      period: 'October 2026',
      generatedAt: new Date('2026-11-01T06:00:00Z'),
      sections: [
        {
          heading: 'Invoices',
          table: { headers: ['Count', 'Tax'], rows: [['3', '₹99.00']] },
        },
      ],
    });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  }, 30_000);

  it('a render error is a typed 500, not an unhandled rejection', async () => {
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const err = await service
        .render({ content: ['x'], defaultStyle: { font: 'NoSuchFont' } })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(InternalServerErrorException);
      expect((err as InternalServerErrorException).getResponse()).toMatchObject(
        {
          code: 'PDF_RENDER_FAILED',
        },
      );
      await new Promise((r) => setTimeout(r, 50));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  }, 30_000);
});

/**
 * i18n PR 3: Helvetica has no Devanagari, so a Hindi or Marathi name printed
 * as Latin-1 garbage. Devanagari runs are now set in the embedded Noto Sans
 * Devanagari; everything else (and every Latin-only document) is unchanged.
 * The documents' own words stay English (i18n-plan R6).
 */
describe('PdfService: Devanagari names (i18n PR 3)', () => {
  const service = new PdfService();
  const invoice = (
    itemName: string,
    businessName = 'Masala Junction',
    currency = 'INR',
  ) =>
    service.generateInvoice({
      businessName,
      currency,
      gstin: '27ABCDE1234F1Z5',
      invoiceNumber: 'INV2627/000001',
      date: new Date('2026-10-05T06:00:00Z'),
      items: [
        { name: itemName, quantity: 2, rate: 280, amount: 560 },
        { name: 'Masala chai', quantity: 1, rate: 40, amount: 40 },
      ],
      subtotal: 600,
      taxBreakdown: [
        { name: 'CGST', rate: '2.5%', amount: 15 },
        { name: 'SGST', rate: '2.5%', amount: 15 },
      ],
      total: 630,
      paymentMethod: 'upi',
      amountPaid: 630,
    });

  it('pdfText leaves Latin text alone and splits out Devanagari runs', () => {
    expect(pdfText('Veg thali')).toBe('Veg thali');
    expect(pdfText('')).toBe('');
    expect(pdfText('Paneer Tikka (पनीर टिक्का) x2')).toEqual([
      { text: 'Paneer Tikka (' },
      { text: 'पनीर टिक्का', font: DEVANAGARI_FONT },
      { text: ') x2' },
    ]);
    expect(pdfText('मिसळ पाव')).toEqual([
      { text: 'मिसळ पाव', font: DEVANAGARI_FONT },
    ]);
  });

  it('a document with neither Devanagari nor ₹ embeds no extra font', async () => {
    const raw = (await invoice('Veg thali', 'Masala Junction', 'USD')).toString(
      'latin1',
    );
    expect(raw).not.toMatch(/NotoSansDevanagari/);
    expect(raw).toMatch(/\/BaseFont \/Helvetica/);
  }, 30_000);

  it('₹ amounts print the rupee sign from Noto, not Latin-1 garbage', async () => {
    const pdf = await invoice('Veg thali');
    const all = streams(pdf);
    // Before: Helvetica got the UTF-16 bytes of ₹ (20 B9), printing " ¹".
    const content = all.filter((s) => !s.includes('begincmap')).join('\n');
    expect(content).toContain(' TJ');
    expect(content).not.toMatch(/<20b9/);
    const cmap = all.filter((s) => s.includes('begincmap')).join('\n');
    expect(cmap.toLowerCase()).toContain('20b9');
    // The digits stay Helvetica text: "630.00".
    expect(all.join('\n')).toContain('<3633302e3030');
  }, 30_000);

  it('a Devanagari item and business name use the embedded Noto, never Helvetica', async () => {
    const pdf = await invoice('पनीर टिक्का', 'कोल्हापुरी कट्टा');
    const raw = pdf.toString('latin1');
    expect(raw).toMatch(/\/BaseFont \/[A-Z]{6}\+NotoSansDevanagari/);
    const all = streams(pdf);
    // The ToUnicode map carries the Devanagari code points (copy, search).
    const cmap = all.filter((s) => s.includes('begincmap')).join(' ');
    for (const cp of [
      '092a',
      '0928',
      '0940',
      '0930',
      '091f',
      '093f',
      '0915',
      '094d',
    ])
      expect(cmap.toLowerCase()).toContain(cp);
    // Which resource name is which font.
    const baseFont = new Map<string, string>();
    for (const m of raw.matchAll(
      /(\d+) 0 obj(?:(?!endobj)[^])*?\/BaseFont \/([^\s/>]+)/g,
    ))
      baseFont.set(m[1], m[2]);
    const fontOf = new Map<string, string>();
    for (const m of raw.matchAll(/\/(F\d+) (\d+) 0 R/g))
      fontOf.set(m[1], baseFont.get(m[2]) ?? '');
    const runs = all.flatMap((s) => [
      ...s.matchAll(/\/(F\d+) [\d.]+ Tf\s+\[([^\]]*)\] TJ/g),
    ]);
    const noto = runs.filter((r) =>
      fontOf.get(r[1])?.includes('NotoSansDevanagari'),
    );
    // The business name and the item name.
    expect(noto.length).toBeGreaterThanOrEqual(2);
    // Helvetica runs carry only printable ASCII (and the WinAnsi middle dot):
    // no Devanagari smuggled into a standard font as Latin-1 garbage.
    const odd: string[] = [];
    for (const r of runs.filter((x) =>
      fontOf.get(x[1])?.startsWith('Helvetica'),
    ))
      for (const hex of r[2].matchAll(/<([0-9a-f]+)>/g))
        for (const byte of hex[1].match(/../g) ?? []) {
          const v = parseInt(byte, 16);
          if (!(v === 0xb7 || (v >= 0x20 && v < 0x7f))) odd.push(r[0]);
        }
    expect(odd).toEqual([]);
    // The English words and amounts are still there.
    const text = all.join('\n');
    expect(text).toContain('<4d6173616c61');
  }, 30_000);
});

describe('PdfService: embedded font size (i18n PR 3)', () => {
  it('a subset of the static Noto cuts, a few KB, not the whole font', async () => {
    const pdf = await new PdfService().generateInvoice({
      businessName: 'कोल्हापुरी कट्टा',
      invoiceNumber: 'INV2627/000001',
      date: new Date('2026-10-05T06:00:00Z'),
      items: [{ name: 'पनीर टिक्का', quantity: 1, rate: 280, amount: 280 }],
      subtotal: 280,
      total: 280,
      paymentMethod: 'cash',
      amountPaid: 280,
    });
    expect(pdf.length).toBeLessThan(20_000);
  }, 30_000);
});
