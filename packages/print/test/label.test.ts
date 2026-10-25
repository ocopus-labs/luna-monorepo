import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  LABEL_PRESETS,
  ean13CheckDigit,
  ean13Modules,
  encodeLabels,
  encodeTspl,
  encodeZpl,
  isEan13,
  labelBarcodeFor,
  labelNeedsRaster,
  labelPreviewSvg,
  labelSheetSvg,
  labelsNeedRaster,
  layoutLabel,
  sheetCapacity,
  type LabelContent,
  type LabelDoc,
  type LabelDpi,
  type LabelField,
  type LabelLanguage,
  type LabelPresetId,
} from '../src';
import { fakeCanvas } from './fake-canvas';

/**
 * RX-14 goldens: the exact bytes per printer language × roll preset (and a
 * 300 dpi and a Devanagari case). Regenerate with `UPDATE_LABEL_GOLDEN=1`
 * after a deliberate layout change, and check the diff by eye.
 */
const GOLDEN_URL = new URL('./label-golden.json', import.meta.url);
const golden = JSON.parse(readFileSync(GOLDEN_URL, 'utf8')) as Record<string, string>;
const update = process.env.UPDATE_LABEL_GOLDEN === '1';
const fresh: Record<string, string> = {};

const shirt: LabelContent = {
  name: 'Oxford Shirt',
  detail: 'M / Navy · OX1-NAVY-M',
  barcode: { format: 'ean13', data: '2000000000015' },
  mrp: 'MRP Rs. 1,299.00',
  mrpNote: '(Incl. of all taxes)',
  price: 'Our price Rs. 999.00',
  notes: [
    'Size: Chest 102 cm',
    'Mktd by: Trendz Retail, Pune 411001',
    'Care: care@trendz.in, 020 4000 1000',
  ],
};

const docFor = (
  preset: LabelPresetId,
  dpi: LabelDpi = 203,
  content: LabelContent = shirt,
): LabelDoc => ({
  stock: LABEL_PRESETS[preset],
  dpi,
  content,
  copies: 2,
});

const text = (b: Uint8Array) => Buffer.from(b).toString('latin1');
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

function expectGolden(key: string, bytes: Uint8Array) {
  fresh[key] = hex(bytes);
  if (update) return;
  expect(golden[key], `missing golden ${key}; run with UPDATE_LABEL_GOLDEN=1`).toBeDefined();
  expect(hex(bytes)).toBe(golden[key]);
}

describe('EAN-13', () => {
  it('computes the GS1 check digit (worked examples)', () => {
    expect(ean13CheckDigit('400638133393')).toBe(1); // 4006381333931
    expect(isEan13('4006381333931')).toBe(true);
    expect(isEan13('4006381333932')).toBe(false);
    expect(isEan13('2000000000015')).toBe(true);
    expect(() => ean13CheckDigit('12')).toThrow(RangeError);
  });

  it('draws 95 modules with guards in place', () => {
    const m = ean13Modules('4006381333931');
    expect(m).toHaveLength(95);
    expect(m.slice(0, 3)).toBe('101');
    expect(m.slice(45, 50)).toBe('01010');
    expect(m.slice(92)).toBe('101');
    // First digit 4 → left parity LGLLGG; digit 0 in L is 0001101.
    expect(m.slice(3, 10)).toBe('0001101');
    expect(() => ean13Modules('4006381333932')).toThrow(RangeError);
  });

  it('picks EAN-13 for a valid code, else Code 128, else nothing', () => {
    expect(labelBarcodeFor('2000000000015')).toEqual({ format: 'ean13', data: '2000000000015' });
    expect(labelBarcodeFor('2000000000016')).toEqual({ format: 'code128', data: '2000000000016' });
    expect(labelBarcodeFor('OX1-NAVY-M')).toEqual({ format: 'code128', data: 'OX1-NAVY-M' });
    expect(labelBarcodeFor('शर्ट')).toBeNull();
    expect(labelBarcodeFor('  ')).toBeNull();
    expect(labelBarcodeFor(null)).toBeNull();
  });
});

describe('label layout', () => {
  it('keeps the name, MRP and tax note first and grows the barcode into the space left', () => {
    const l = layoutLabel(docFor('50x25'));
    expect(l.widthDots).toBe(400);
    expect(l.heightDots).toBe(200);
    const fields = l.rows.map((r) => r.field);
    expect(fields).toEqual(expect.arrayContaining(['name', 'barcode', 'mrp', 'mrpNote']));
    // Top-to-bottom order is fixed whatever survives.
    const order: LabelField[] = ['name', 'detail', 'barcode', 'mrp', 'mrpNote', 'price'];
    const kept = fields.filter((f) => order.includes(f));
    expect(kept).toEqual(order.filter((f) => kept.includes(f)));
    // Everything inside the label.
    for (const r of l.rows) {
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.y + r.h).toBeLessThanOrEqual(l.heightDots);
    }
    // The notes don't fit on a 25 mm roll; the 50×38 keeps more of them.
    expect(l.dropped).toContain('note2');
    const tall = layoutLabel(docFor('50x38'));
    expect(tall.dropped.length).toBeLessThan(l.dropped.length);
  });

  it('centres the barcode and fits a whole module count with quiet zones', () => {
    for (const preset of ['50x25', '38x25'] as const) {
      const l = layoutLabel(docFor(preset));
      const bc = l.rows.find((r) => r.kind === 'barcode');
      if (bc?.kind !== 'barcode') throw new Error('no barcode');
      expect(bc.module).toBeGreaterThanOrEqual(1);
      expect(bc.width).toBe(95 * bc.module);
      expect(bc.x - 11 * bc.module).toBeGreaterThanOrEqual(0);
      expect(bc.x + bc.width + 11 * bc.module).toBeLessThanOrEqual(l.widthDots);
    }
  });

  it('drops a Code 128 too long for the label rather than printing it unscannable', () => {
    const long = { ...shirt, barcode: { format: 'code128' as const, data: 'X'.repeat(40) } };
    const l = layoutLabel(docFor('38x25', 203, long));
    expect(l.rows.some((r) => r.kind === 'barcode')).toBe(false);
    expect(l.dropped[0]).toBe('barcode');
  });

  it('wraps a long legal note onto up to three lines, kept or dropped whole', () => {
    const maker = 'Mktd by: Trendz Retail Pvt Ltd, 4th Floor, Phoenix Market City, Viman Nagar, Pune 411014';
    const l = layoutLabel(docFor('50x38', 203, { ...shirt, price: null, notes: [maker] }));
    const lines = l.rows.filter((r) => r.field === 'note0');
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.length).toBeLessThanOrEqual(3);
    for (const r of lines) if (r.kind === 'text') expect(r.text.length).toBeLessThanOrEqual(r.maxChars);
    expect(lines.map((r) => (r.kind === 'text' ? r.text : '')).join(' ')).toBe(maker);
  });

  it('clips a long name to the font cells across', () => {
    const l = layoutLabel(
      docFor('38x25', 203, { ...shirt, name: 'A very long product name that never fits' }),
    );
    const name = l.rows.find((r) => r.field === 'name');
    if (name?.kind !== 'text') throw new Error('no name');
    expect(name.text.length).toBe(name.maxChars);
  });

  it('marks Devanagari for a bitmap, and ₹ prints as Rs.', () => {
    expect(labelNeedsRaster('शर्ट')).toBe(true);
    expect(labelNeedsRaster('MRP ₹ 10')).toBe(false);
    const l = layoutLabel(docFor('50x25', 203, { ...shirt, mrp: 'MRP ₹ 1,299.00' }));
    const mrp = l.rows.find((r) => r.field === 'mrp');
    expect(mrp?.kind === 'text' && mrp.text).toBe('MRP Rs.1,299.00');
  });
});

describe('TSPL', () => {
  it('writes the size, gap, fields, barcode and copies', () => {
    const t = text(encodeTspl(docFor('50x25')));
    expect(
      t.startsWith('SIZE 50 mm,25 mm\r\nGAP 2 mm,0 mm\r\nDIRECTION 1\r\nREFERENCE 0,0\r\nCLS\r\n'),
    ).toBe(true);
    expect(t).toContain('"Oxford Shirt"');
    expect(t).toMatch(/BARCODE \d+,\d+,"EAN13",\d+,1,0,\d,\d,"200000000001"\r\n/);
    expect(t).toContain('"MRP Rs. 1,299.00"');
    expect(t).toContain('"(Incl. of all taxes)"');
    expect(t.endsWith('PRINT 2,1\r\n')).toBe(true);
  });

  it('escapes quotes and replaces what the fonts lack', () => {
    const t = text(
      encodeTspl(docFor('50x25', 203, { ...shirt, name: '12" Ruler', detail: 'Café' })),
    );
    expect(t).toContain('"12\\["] Ruler"');
    expect(t).toContain('Caf?');
  });

  it('draws Devanagari as an inverted BITMAP with a canvas', () => {
    const doc = docFor('50x25', 203, { ...shirt, name: 'सूती शर्ट' });
    expect(labelsNeedRaster([doc])).toBe(true);
    const bytes = encodeTspl(doc, { createCanvas: fakeCanvas() });
    const t = text(bytes);
    expect(t).toMatch(/BITMAP \d+,\d+,\d+,\d+,0,/);
    expect(t).not.toContain('सूती');
    expectGolden('tspl-50x25-203-hi', bytes);
  });
});

describe('ZPL', () => {
  it('writes width, length, fields, barcodes and copies', () => {
    const z = text(encodeZpl(docFor('38x25')));
    expect(z.startsWith('^XA\n^CI28\n^PW304\n^LL200\n^LH0,0\n')).toBe(true);
    expect(z).toMatch(/\^BEN,\d+,Y,N\^FH_\^FD200000000001\^FS/);
    expect(z).toContain('^FDMRP Rs. 1,299.00^FS');
    expect(z.endsWith('^PQ2\n^XZ\n')).toBe(true);
  });

  it('Code 128 starts in set B and escapes > ^ ~ _', () => {
    const z = text(
      encodeZpl(
        docFor('50x25', 203, {
          ...shirt,
          barcode: { format: 'code128', data: 'A>B_1' },
          name: 'X^Y~Z',
        }),
      ),
    );
    expect(z).toContain('^FD>:A><B_5F1^FS');
    expect(z).toContain('^FDX_5EY_7EZ^FS');
  });

  it('draws Devanagari as ^GFA hex with a canvas, ? without', () => {
    const doc = docFor('50x25', 203, { ...shirt, name: 'सूती शर्ट' });
    const withCanvas = text(encodeZpl(doc, { createCanvas: fakeCanvas() }));
    expect(withCanvas).toMatch(/\^GFA,(\d+),\1,\d+,[0-9A-F]+\^FS/);
    const without = text(encodeZpl(doc));
    expect(without).toMatch(/\^FD\?+/);
    expectGolden('zpl-50x25-203-hi', encodeZpl(doc, { createCanvas: fakeCanvas() }));
  });
});

describe('golden bytes per language and preset', () => {
  const languages: LabelLanguage[] = ['tspl', 'zpl'];
  const cases: [LabelPresetId, LabelDpi][] = [
    ['50x25', 203],
    ['38x25', 203],
    ['50x38', 203],
    ['50x25', 300],
  ];
  for (const language of languages)
    for (const [preset, dpi] of cases)
      it(`${language} ${preset} ${dpi} dpi`, () => {
        expectGolden(`${language}-${preset}-${dpi}`, encodeLabels([docFor(preset, dpi)], language));
      });

  it('a Code 128 SKU label without MRP note or price', () => {
    const sku: LabelContent = {
      name: 'Socks',
      barcode: labelBarcodeFor('SK-01'),
      mrp: 'MRP Rs. 199.00',
      mrpNote: '(Incl. of all taxes)',
    };
    expectGolden('tspl-38x25-203-code128', encodeTspl(docFor('38x25', 203, sku)));
    expectGolden('zpl-38x25-203-code128', encodeZpl(docFor('38x25', 203, sku)));
  });

  it('a job is the labels one after another', () => {
    const a = encodeLabels([docFor('50x25'), docFor('38x25')], 'tspl');
    expect(text(a).match(/PRINT /g)).toHaveLength(2);
  });
});

describe('A4 sheet', () => {
  it('fills sheets from the start position, one page per sheet', () => {
    const out = labelSheetSvg([{ content: shirt, copies: 70 }], 'a4-65', { skip: 3 });
    expect(sheetCapacity('a4-65')).toBe(65);
    expect(out.count).toBe(70);
    expect(out.pages).toHaveLength(2);
    // 62 on the first sheet after 3 used, 8 on the second.
    expect(out.pages[0]!.match(/<svg x=/g)).toHaveLength(62);
    expect(out.pages[1]!.match(/<svg x=/g)).toHaveLength(8);
    expect(out.pages[0]).toContain('width="210mm" height="297mm"');
  });

  it('draws EAN-13 and Code 128 bars and escapes text', () => {
    const out = labelSheetSvg(
      [
        { content: { ...shirt, name: 'Tee <b> & "co"' }, copies: 1 },
        {
          content: { name: 'Socks', barcode: labelBarcodeFor('SK-01'), mrp: 'MRP Rs. 199.00' },
          copies: 1,
        },
        { content: { name: 'सूती शर्ट', mrp: 'MRP Rs. 1.00' }, copies: 0 },
      ],
      'a4-24',
    );
    const svg = out.pages[0]!;
    expect(out.count).toBe(2);
    expect(svg).toContain('data-format="ean13" data-value="2000000000015"');
    expect(svg).toContain('data-format="code128" data-value="SK-01"');
    expect(svg).toContain('Tee &lt;b&gt; &amp; &quot;co&quot;');
    expect(svg).not.toContain('<b>');
    // 30 bars in an EAN-13 (3 + 12 digits × 2 + 5 centre/2 … counted as runs).
    const ean = /data-format="ean13"[^>]*>(.*?)<text/.exec(svg)![1]!;
    expect(ean.match(/<rect/g)!.length).toBe(30);
  });

  it('previews one label in mm with a white ground', () => {
    const svg = labelPreviewSvg(shirt, { widthMm: 50, heightMm: 25 });
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="50mm" height="25mm" viewBox="0 0 400 200">/);
    expect(svg).toContain('MRP Rs. 1,299.00');
  });

  it('snapshot of one 40-up page (layout regression)', () => {
    const svg = labelSheetSvg([{ content: shirt, copies: 2 }], 'a4-40').pages[0]!;
    expect(createHash('sha256').update(svg).digest('hex')).toMatchSnapshot();
    expect(svg.slice(0, 400)).toMatchSnapshot();
  });
});

// Written last so a run with UPDATE_LABEL_GOLDEN=1 refreshes the whole file.
describe('golden file', () => {
  it('is up to date', () => {
    if (update) writeFileSync(GOLDEN_URL, `${JSON.stringify(fresh, null, 2)}\n`);
    else expect(Object.keys(golden).sort()).toEqual(Object.keys(fresh).sort());
  });
});
