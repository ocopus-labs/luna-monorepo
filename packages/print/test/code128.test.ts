import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CODE128_PATTERNS,
  CODE128_STOP,
  barcodeFits,
  code128ModuleCount,
  code128Symbols,
  code128Widths,
  encodeReceipt,
  isCode128B,
  receiptDocument,
  renderDocument,
  type ReceiptData,
} from '../src';
import { fakeCanvas } from './fake-canvas';

const golden = JSON.parse(
  readFileSync(new URL('./receipt-golden.json', import.meta.url), 'utf8'),
) as Record<string, { data: ReceiptData & { timestamp: string }; hex: string }>;
const pinned = () => '1/2/2026 4:00:00 PM';
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

describe('Code 128 B (RX-19)', () => {
  it('every symbol pattern is 11 modules, starts with a bar, and they are all distinct', () => {
    expect(CODE128_PATTERNS).toHaveLength(106);
    for (const p of CODE128_PATTERNS) {
      expect(p).toMatch(/^[1-4]{6}$/);
      expect([...p].reduce((a, c) => a + Number(c), 0)).toBe(11);
    }
    expect(new Set(CODE128_PATTERNS).size).toBe(106);
    expect([...CODE128_STOP].reduce((a, c) => a + Number(c), 0)).toBe(13);
  });

  it('start B, the data and the mod-103 check (worked example "PJJ123C")', () => {
    // Start B 104; P=48 J=42 J=42 1=17 2=18 3=19 C=35.
    // 104 + 48·1 + 42·2 + 42·3 + 17·4 + 18·5 + 19·6 + 35·7 = 879; 879 mod 103 = 55.
    expect(code128Symbols('PJJ123C')).toEqual([104, 48, 42, 42, 17, 18, 19, 35, 55]);
  });

  it('widths alternate bar/space and add up to 11 per symbol + 13 for the stop', () => {
    const value = 'INV2627/000123';
    const widths = code128Widths(value);
    expect(widths).toHaveLength((value.length + 2) * 6 + 7);
    expect(code128ModuleCount(value)).toBe((value.length + 2) * 11 + 13);
  });

  it('refuses what code set B cannot carry', () => {
    expect(isCode128B('INV2627/000123')).toBe(true);
    expect(isCode128B('')).toBe(false);
    expect(isCode128B('बिल')).toBe(false);
    expect(() => code128Symbols('₹1')).toThrow(RangeError);
  });

  it('fits 80 mm at 2-dot modules; a long number is left out on 58 mm', () => {
    expect(barcodeFits('INV2627/000123', 42)).toBe(true);
    expect(barcodeFits('INV2627/000123', 32)).toBe(false);
    expect(barcodeFits('INV/0001', 32)).toBe(true);
  });
});

describe('receipt invoice barcode (RX-19)', () => {
  const base = golden.full!.data;

  it('without invoiceBarcode the receipt is unchanged, byte for byte', () => {
    for (const [, { data, hex: expected }] of Object.entries(golden)) {
      expect(hex(encodeReceipt(data, { formatTimestamp: pinned }))).toBe(expected);
    }
  });

  it('prints the invoice number as GS k Code 128 B at the foot, with its text', () => {
    const data = { ...base, invoiceBarcode: 'INV2627/000123' };
    const ops = receiptDocument(data, { formatTimestamp: pinned }).ops;
    expect(ops).toContainEqual({ op: 'barcode', value: 'INV2627/000123' });
    const bytes = encodeReceipt(data, { formatTimestamp: pinned });
    // GS k m=73 (Code 128) n, then "{B" + the value.
    const payload = Buffer.from('{BINV2627/000123', 'latin1');
    const at = Buffer.from(bytes).indexOf(Buffer.concat([Buffer.from([0x1d, 0x6b, 73, payload.length]), payload]));
    expect(at).toBeGreaterThan(0);
    // Module width 2, height 64, no human-readable text (GS w 2, GS h 64, GS H 0).
    const head = Buffer.from(bytes).subarray(0, at);
    expect(head.includes(Buffer.from([0x1d, 0x77, 2]))).toBe(true);
    expect(head.includes(Buffer.from([0x1d, 0x68, 64]))).toBe(true);
  });

  it('never on a provisional bill', () => {
    const data = { ...base, invoiceBarcode: 'INV2627/000123', provisional: { reference: 'A-1' } };
    const ops = receiptDocument(data, { formatTimestamp: pinned }).ops;
    expect(ops.some((o) => o.op === 'barcode')).toBe(false);
  });

  it('on 58 mm a number too long to scan is left out of the bytes, the text stays', () => {
    const data = { ...base, invoiceBarcode: 'INV2627/000123' };
    const bytes = Buffer.from(encodeReceipt(data, { formatTimestamp: pinned, paperWidth: 58 }));
    expect(bytes.includes(Buffer.from([0x1d, 0x6b, 73]))).toBe(false);
    expect(bytes.includes(Buffer.from('INV2627/000123', 'latin1'))).toBe(true);
  });

  it('the raster path draws the same bars, centred', () => {
    const doc = receiptDocument({ ...base, invoiceBarcode: 'INV2627/000123' }, { formatTimestamp: pinned });
    const withBars = renderDocument(doc, fakeCanvas(), { paperWidth: 80 });
    const without = renderDocument(receiptDocument(base, { formatTimestamp: pinned }), fakeCanvas(), {
      paperWidth: 80,
    });
    // The barcode line (72 dots) and the value line are added.
    expect(withBars.height).toBeGreaterThan(without.height + 72);
    // Find the barcode row: the run lengths of black along one row are the widths × 2.
    const widths = code128Widths('INV2627/000123');
    const runs = (y: number) => {
      const out: number[] = [];
      let prev = false;
      let n = 0;
      for (let x = 0; x < withBars.width; x++) {
        const black = withBars.data[(y * withBars.width + x) * 4]! < 128;
        if (black === prev) n++;
        else {
          if (n && (prev || out.length)) out.push(n);
          prev = black;
          n = 1;
        }
      }
      if (prev) out.push(n);
      return out;
    };
    const expected = widths.map((w) => w * 2);
    let found = false;
    for (let y = 0; y < withBars.height && !found; y++) {
      const r = runs(y);
      if (r.length === expected.length && r.every((v, i) => v === expected[i])) found = true;
    }
    expect(found).toBe(true);
  });
});
