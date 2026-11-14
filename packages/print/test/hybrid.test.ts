import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DocumentBuilder,
  KOT_LABELS_EN,
  documentNeedsRaster,
  encodeEscPos,
  encodeHybrid,
  encodeKot,
  encodeRaster,
  encodeReceipt,
  graphemes,
  kotDocument,
  needsRaster,
  receiptDocument,
  renderDocument,
  trimRight,
  type KotData,
  type KotLabels,
  type ReceiptData,
} from '../src';
import { fakeCanvas, withoutBands } from './fake-canvas';

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const latin = (b: Uint8Array) => Buffer.from(b).toString('latin1');
const pinned = () => '02 Jan, 4:00 pm';

const golden = JSON.parse(
  readFileSync(new URL('./receipt-golden.json', import.meta.url), 'utf8'),
) as Record<string, { data: ReceiptData & { timestamp: string }; hex: string }>;

/** Marathi KOT words as the catalogue has them (client-core builds these from @ocopus/i18n). */
const MR: KotLabels = {
  kot: 'KOT',
  reprint: 'KOT - पुन्हा प्रिंट',
  round: (n: number) => `KOT - फेरी ${n}`,
  void: '*** रद्द ***',
  voidStop: 'थांबा: बनवू नका',
  order: (n) => `ऑर्डर ${n}`,
  orderTable: (type, table) => `${type} - टेबल ${table}`,
  tablePin: (pin) => `टेबल PIN: ${pin}`,
  note: (note) => `नोंद: ${note}`,
};

const KOT: KotData = {
  stationNames: ['Grill'],
  callNumber: '27',
  orderNumber: 'ORD-20260102-0027',
  orderType: 'Dine-in',
  tableName: 'T4',
  staffName: 'Asha',
  timestamp: '2026-01-02T10:30:00Z',
  items: [
    { quantity: 2, name: 'Paneer Tikka', details: ['Large', 'No onion'], note: 'extra spicy' },
    { quantity: 1, name: 'Butter Naan' },
  ],
};

const MR_KOT: KotData = {
  ...KOT,
  orderType: 'डाइन-इन',
  items: [
    { quantity: 2, name: 'पनीर टिक्का', details: ['Large', 'onion नको'], note: 'extra spicy' },
    { quantity: 1, name: 'Butter Naan' },
  ],
};

describe('needsRaster', () => {
  it('flags Devanagari and other Indic scripts, not Latin, box rules or the rupee', () => {
    expect(needsRaster('ऑर्डर 27')).toBe(true);
    expect(needsRaster('மசாலா')).toBe(true);
    expect(needsRaster('Paneer Tikka x2 ─═ Rs.40 é')).toBe(false);
  });
});

describe('encodeHybrid', () => {
  it('is encodeEscPos byte for byte when nothing needs an image (en KOT, both widths)', () => {
    for (const paperWidth of [58, 80] as const) {
      const doc = kotDocument(KOT, { formatTimestamp: pinned, paperWidth });
      expect(documentNeedsRaster(doc)).toBe(false);
      expect(hex(encodeHybrid(doc, fakeCanvas(), { paperWidth }))).toBe(
        hex(encodeKot(KOT, { formatTimestamp: pinned, paperWidth })),
      );
    }
  });

  it('English labels are exactly the ticket the KOT always printed', () => {
    const a = kotDocument(KOT, { formatTimestamp: pinned });
    const b = kotDocument(KOT, { formatTimestamp: pinned, labels: KOT_LABELS_EN });
    expect(b).toEqual(a);
  });

  it('a Marathi KOT: Devanagari lines become bands, Latin lines keep their text bytes', () => {
    const doc = kotDocument(MR_KOT, { formatTimestamp: pinned, labels: MR });
    const bytes = encodeHybrid(doc, fakeCanvas(), { paperWidth: 80 });
    const { text, bands } = withoutBands(bytes);
    // ऑर्डर 27, डाइन-इन - टेबल T4, 2 x पनीर टिक्का, - onion नको.
    expect(bands).toBe(4);
    const out = latin(text);
    for (const kept of [
      'KOT',
      'GRILL',
      'ORD-20260102-0027',
      '02 Jan, 4:00 pm - Asha',
      '   - Large',
      '   >> extra spicy',
      '1 x Butter Naan',
    ])
      expect(out).toContain(kept);
    // No Devanagari reached the text stream (the encoder would print "?").
    expect(out).not.toMatch(/\?{2,}/);
    expect(out).not.toContain('@@R');
    expect(out.startsWith('\x1b@')).toBe(true);
    expect(out).toContain('\x1dV'); // still cut
    // An image advances the paper itself: no line feed after a band (only the
    // encoder's style resets for the line it replaced).
    for (let i = 0; i < bytes.length - 7; i++) {
      if (bytes[i] !== 0x1d || bytes[i + 1] !== 0x76 || bytes[i + 2] !== 0x30) continue;
      let j =
        i + 8 + (bytes[i + 4]! | (bytes[i + 5]! << 8)) * (bytes[i + 6]! | (bytes[i + 7]! << 8));
      while (
        (bytes[j] === 0x1b && bytes[j + 1] === 0x45) ||
        (bytes[j] === 0x1d && bytes[j + 1] === 0x21)
      )
        j += 3;
      expect(bytes[j]).not.toBe(0x0a);
      i = j - 1;
    }
  });

  it('bands are deterministic and sized to the roll (golden, 80 and 58 mm)', () => {
    for (const paperWidth of [80, 58] as const) {
      const doc = kotDocument(MR_KOT, { formatTimestamp: pinned, labels: MR, paperWidth });
      const a = encodeHybrid(doc, fakeCanvas(), { paperWidth });
      expect(hex(encodeHybrid(doc, fakeCanvas(), { paperWidth }))).toBe(hex(a));
      expect(hex(a)).toMatchSnapshot(`mr KOT hybrid ${paperWidth} mm`);
      // Every band fits the printable dots (576 / 384 = 72 / 48 bytes a row).
      for (let i = 0; i < a.length - 7; i++)
        if (a[i] === 0x1d && a[i + 1] === 0x76 && a[i + 2] === 0x30)
          expect(a[i + 4]! | (a[i + 5]! << 8)).toBeLessThanOrEqual(paperWidth === 80 ? 72 : 48);
    }
  });

  it('is far smaller than the full raster of the same ticket', () => {
    const doc = kotDocument(MR_KOT, { formatTimestamp: pinned, labels: MR });
    const hybrid = encodeHybrid(doc, fakeCanvas(), { paperWidth: 80 }).length;
    const full = encodeRaster(doc, fakeCanvas(), { paperWidth: 80 }).length;
    expect(hybrid).toBeLessThan(full * 0.5);
  });

  it('a double-size Devanagari line is drawn at twice the height', () => {
    const doc = kotDocument(MR_KOT, { formatTimestamp: pinned, labels: MR });
    const bytes = encodeHybrid(doc, fakeCanvas(), { paperWidth: 80 });
    const rows: number[] = [];
    for (let i = 0; i < bytes.length - 7; i++)
      if (bytes[i] === 0x1d && bytes[i + 1] === 0x76 && bytes[i + 2] === 0x30) {
        rows.push(bytes[i + 6]! | (bytes[i + 7]! << 8));
        i += 7 + (bytes[i + 4]! | (bytes[i + 5]! << 8)) * rows.at(-1)!;
      }
    // 80 mm: 22 px font. Devanagari lines are 1.5 em: 33 rows, 66 at size 2.
    expect(rows[0]).toBe(66);
    expect(rows.slice(1)).toEqual([33, 33, 33]);
  });
});

describe('receipt: English body + local line (decision D1)', () => {
  const base = golden.full!.data;
  const local: ReceiptData = {
    ...base,
    items: base.items.map((i, n) => (n === 0 ? { ...i, localName: 'पनीर टिक्का' } : i)),
    localThanks: 'धन्यवाद! पुन्हा भेट द्या.',
  };

  it('without local lines the receipt is the pre-move golden, byte for byte', () => {
    const doc = receiptDocument(base, { formatTimestamp: () => '1/2/2026 4:00:00 PM' });
    expect(hex(encodeHybrid(doc, fakeCanvas(), { paperWidth: 80 }))).toBe(golden.full!.hex);
  });

  it('with them, the text stream is still the golden: only bands are added', () => {
    const doc = receiptDocument(local, { formatTimestamp: () => '1/2/2026 4:00:00 PM' });
    const bytes = encodeHybrid(doc, fakeCanvas(), { paperWidth: 80 });
    const { text, bands } = withoutBands(bytes);
    expect(bands).toBe(2);
    expect(hex(text)).toBe(golden.full!.hex);
    expect(hex(bytes)).toMatchSnapshot('mr receipt hybrid 80 mm');
  });

  it('GSTIN, bill number, tax lines and amounts stay Latin text with Western digits', () => {
    const doc = receiptDocument(local, { formatTimestamp: () => '1/2/2026 4:00:00 PM' });
    const raster = doc.ops.flatMap((o) =>
      (o.op === 'line' && needsRaster(o.text)) || (o.op === 'pair' && needsRaster(o.left + o.right))
        ? [o]
        : [],
    );
    expect(raster).toEqual([
      { op: 'line', text: '   पनीर टिक्का' },
      { op: 'line', text: 'धन्यवाद! पुन्हा भेट द्या.' },
    ]);
    const out = latin(encodeHybrid(doc, fakeCanvas(), { paperWidth: 80 }));
    if (base.gstin) expect(out).toContain(`GSTIN: ${base.gstin}`);
    expect(out).toContain(`Bill #: ${base.receiptNumber}`);
    expect(out).toContain(base.total.toFixed(2));
    for (const t of base.taxBreakdown ?? []) expect(out).toContain(t.amount.toFixed(2));
  });

  it('a local name equal to the English one is not printed twice', () => {
    const same = { ...base, items: base.items.map((i) => ({ ...i, localName: i.name })) };
    expect(hex(encodeReceipt(same, { formatTimestamp: () => '1/2/2026 4:00:00 PM' }))).toBe(
      golden.full!.hex,
    );
  });

  it('a Devanagari item, charge or discount label never takes its amount into the image', () => {
    const data: ReceiptData = {
      ...base,
      items: [{ name: 'पनीर टिक्का', quantity: 2, price: 280, lineTotal: 560 }],
      charges: [{ label: 'सेवा शुल्क', amount: 28 }],
      discounts: [{ label: 'दिवाळी ऑफर', amount: 50 }],
    };
    const doc = receiptDocument(data, { formatTimestamp: () => '1/2/2026 4:00:00 PM' });
    const { text, bands } = withoutBands(encodeHybrid(doc, fakeCanvas(), { paperWidth: 80 }));
    expect(bands).toBe(3);
    const out = latin(text);
    // Each amount is text, right-aligned on the line under its label's image.
    for (const amount of ['560.00', '28.00', '-50.00'])
      expect(out).toContain(`${' '.repeat(42 - amount.length)}${amount}\n\r`);
  });

  it('tenant text that looks like a band marker stays text', () => {
    const doc = new DocumentBuilder(42).line('@@R0@@ table note').line('नोंद').build();
    const { text, bands } = withoutBands(encodeHybrid(doc, fakeCanvas(), { paperWidth: 80 }));
    expect(bands).toBe(1);
    expect(latin(text)).toContain('@@R0@@ table note');
  });
});

describe('Devanagari layout on the canvas', () => {
  it('grapheme clusters keep matras, virama and conjuncts with their consonant', () => {
    // Unicode 15.1 (GB9c): a conjunct (consonant + virama + consonant) is one cluster.
    expect(graphemes('क्षत्रिय')).toEqual(['क्ष', 'त्रि', 'य']);
    expect(graphemes('कांदा')).toEqual(['कां', 'दा']);
  });

  it('a word wider than the line breaks between clusters, never before a matra', () => {
    const calls: string[] = [];
    const canvas = fakeCanvas();
    const spy: typeof canvas = (w, h) => {
      const c = canvas(w, h);
      const ctx = c.getContext('2d')!;
      const fill = ctx.fillText.bind(ctx);
      ctx.fillText = (t, x, y) => {
        calls.push(t);
        fill(t, x, y);
      };
      return c;
    };
    const word = 'स्पेशलपनीरटिक्कामसालाकिंगसाइजविथएक्स्ट्राबटरऔरचीज़'.repeat(2);
    const doc = new DocumentBuilder(32).line(word).build();
    renderDocument(doc, spy, { paperWidth: 58 });
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.join('')).toBe(word);
    for (const line of calls) expect(line).not.toMatch(/^\p{M}/u);
  });

  it('trims a band to its last black column', () => {
    const doc = new DocumentBuilder(42).line('नोंद').build();
    const full = renderDocument(doc, fakeCanvas(), { paperWidth: 80 });
    const trimmed = trimRight(full);
    expect(full.width).toBe(576);
    expect(trimmed.width % 8).toBe(0);
    expect(trimmed.width).toBeLessThan(80);
    expect(trimmed.height).toBe(full.height);
  });

  it('text mode never sees an image op: encodeEscPos output is unchanged by Devanagari support', () => {
    // A Devanagari line through plain text mode still goes to the encoder as
    // before (the API's PrintService has no canvas and stays English).
    const doc = new DocumentBuilder(42).line('Rs.40').build();
    expect(hex(encodeEscPos(doc))).toBe(hex(encodeHybrid(doc, fakeCanvas())));
  });
});
