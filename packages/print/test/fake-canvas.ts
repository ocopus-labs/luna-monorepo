import type { CreateCanvas, PixelImage, RasterContext } from '../src';

/**
 * A deterministic stand-in for a browser canvas: no fonts, no anti-aliasing,
 * the same pixels on every machine, so raster bytes can be golden.
 *
 * Every grapheme is one cell, `0.6 em` wide (a Devanagari cluster too), and
 * `fillText` paints each cell with a bit pattern from its code points, at
 * the font size in force, so a different text, size, weight or position
 * gives different bytes. It proves the pipeline (what is drawn where, band
 * headers, splicing), not the shaping: the real glyphs are checked in the
 * Chromium previews (`apps/web/scripts/print-preview.mjs`).
 */
export function fakeCanvas(): CreateCanvas {
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const cells = (t: string) => Array.from(segmenter.segment(t), (s) => s.segment);
  return (width, height) => {
    const data = new Uint8ClampedArray(width * height * 4).fill(255);
    let fill = 0;
    const px = (font: string) => Number(/(\d+)px/.exec(font)?.[1] ?? 10);
    const set = (x: number, y: number) => {
      if (x < 0 || y < 0 || x >= width || y >= height) return;
      const i = (y * width + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = fill;
      data[i + 3] = 255;
    };
    const ctx: RasterContext = {
      font: '10px monospace',
      textBaseline: 'top',
      get fillStyle() {
        return fill === 0 ? '#000' : '#fff';
      },
      set fillStyle(v: unknown) {
        fill = v === '#fff' ? 255 : 0;
      },
      fillRect(x, y, w, h) {
        for (let yy = Math.floor(y); yy < y + h; yy++)
          for (let xx = Math.floor(x); xx < x + w; xx++) set(xx, yy);
      },
      fillText(text, x, y) {
        const size = px(ctx.font);
        const bold = ctx.font.startsWith('bold');
        const cell = Math.round(size * 0.6);
        cells(text).forEach((g, n) => {
          if (!g.trim()) return;
          const code = [...g].reduce((a, c) => (a * 31 + c.codePointAt(0)!) >>> 0, 7);
          const x0 = Math.round(x) + n * cell;
          for (let yy = 0; yy < Math.round(size * 0.8); yy++)
            for (let xx = 1; xx < cell - 1; xx++)
              if (bold || (code >> ((xx + yy) % 24)) & 1) set(x0 + xx, Math.round(y) + yy);
        });
      },
      measureText(text) {
        return { width: cells(text).length * Math.round(px(ctx.font) * 0.6) };
      },
      getImageData(x, y, w, h): PixelImage {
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

/**
 * The bytes with every `GS v 0` band taken out (header `1D 76 30 m xL xH yL
 * yH`, then `x * y` bytes): what is left is the text stream.
 */
export function withoutBands(bytes: Uint8Array): { text: Uint8Array; bands: number } {
  const out: number[] = [];
  let bands = 0;
  for (let i = 0; i < bytes.length;) {
    if (bytes[i] === 0x1d && bytes[i + 1] === 0x76 && bytes[i + 2] === 0x30) {
      const x = bytes[i + 4]! | (bytes[i + 5]! << 8);
      const y = bytes[i + 6]! | (bytes[i + 7]! << 8);
      i += 8 + x * y;
      bands += 1;
      continue;
    }
    out.push(bytes[i]!);
    i += 1;
  }
  return { text: Uint8Array.from(out), bands };
}
