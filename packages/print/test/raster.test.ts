import { describe, expect, it } from 'vitest';
import {
  bytesToBase64,
  encodeRaster,
  kotDocument,
  packRaster,
  renderDocument,
  type RasterCanvas,
  type RasterContext,
} from '../src';

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

function image(width: number, height: number, black: (x: number, y: number) => boolean) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const v = black(x, y) ? 0 : 255;
      data.set([v, v, v, 255], i);
    }
  return { width, height, data };
}

/** A canvas that measures every character as 10 px and records what was drawn. */
function fakeCanvas(calls: { text: string; x: number; y: number; font: string }[]) {
  return (width: number, height: number): RasterCanvas => ({
    getContext: () => {
      const ctx: RasterContext = {
        font: '',
        fillStyle: '',
        textBaseline: '',
        fillRect: () => {},
        fillText: (text, x, y) => calls.push({ text, x, y, font: ctx.font }),
        measureText: (t) => ({ width: [...t].length * 10 }),
        getImageData: (_x, _y, w, h) => image(w, h, () => false),
      };
      void width;
      void height;
      return ctx;
    },
  });
}

describe('packRaster (GS v 0)', () => {
  it('packs 1 bit per dot, MSB left, with the band header', () => {
    // 10 x 2: row 0 = first and last dot black, row 1 = all white.
    const bytes = packRaster(image(10, 2, (x, y) => y === 0 && (x === 0 || x === 9)));
    expect(hex(bytes)).toBe('1d7630000200' + '0200' + '8040' + '0000');
  });

  it('splits tall images into 128-row bands', () => {
    const bytes = packRaster(image(8, 130, () => true));
    expect(hex(bytes.slice(0, 8))).toBe('1d76300001008000');
    const second = 8 + 128;
    expect(hex(bytes.slice(second, second + 8))).toBe('1d76300001000200');
    expect(bytes.length).toBe(8 + 128 + 8 + 2);
  });

  it('ignores transparent pixels', () => {
    const img = image(8, 1, () => true);
    img.data[3] = 0;
    expect(hex(packRaster(img))).toBe('1d76300001000100' + '7f');
  });
});

describe('renderDocument', () => {
  it('draws the same document the text path encodes, pairs right-aligned', () => {
    const calls: { text: string; x: number; y: number; font: string }[] = [];
    const doc = kotDocument(
      {
        callNumber: '7',
        orderType: 'Takeaway',
        timestamp: '2026-01-02T10:30:00Z',
        items: [{ quantity: 1, name: 'मसाला डोसा' }],
      },
      { formatTimestamp: () => 'now' },
    );
    const img = renderDocument(doc, fakeCanvas(calls), { paperWidth: 58 });
    expect(img.width).toBe(384);
    expect(calls.map((c) => c.text)).toContain('1 x मसाला डोसा');
    // The call number is drawn at double size.
    const big = calls.find((c) => c.text === 'Order 7')!;
    expect(big.font).toMatch(/^bold \d+px/);
    const px = (f: string) => Number(/(\d+)px/.exec(f)![1]);
    const normal = calls.find((c) => c.text === 'Takeaway')!;
    expect(px(big.font)).toBe(px(normal.font) * 2);
  });

  it('wraps a job with init, feed and cut', () => {
    const doc = kotDocument(
      { callNumber: '7', orderType: 'Takeaway', timestamp: '2026-01-02T10:30:00Z', items: [] },
      { formatTimestamp: () => 'now' },
    );
    const bytes = encodeRaster(doc, fakeCanvas([]));
    expect(hex(bytes.slice(0, 5))).toBe('1b401d7630');
    expect(hex(bytes.slice(-3))).toBe('1d5600');
  });
});

describe('bytesToBase64', () => {
  it('matches Buffer for every remainder', () => {
    for (const n of [0, 1, 2, 3, 4, 5, 255, 256]) {
      const b = Uint8Array.from({ length: n }, (_, i) => (i * 37) & 0xff);
      expect(bytesToBase64(b)).toBe(Buffer.from(b).toString('base64'));
    }
  });
});
