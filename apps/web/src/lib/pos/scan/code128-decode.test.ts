import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { code128Widths } from '@ocopus/client-core';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';

// RX-19: the bars our receipt draws (raster and browser) are real Code 128:
// zxing-cpp, the decoder the till's camera falls back to, reads them back.

const require = createRequire(import.meta.url);
const wasmPath = require.resolve('zxing-wasm/reader/zxing_reader.wasm');

function render(value: string, module = 2, height = 40) {
  const widths = code128Widths(value);
  const quiet = 10 * module;
  const width = widths.reduce((a, b) => a + b, 0) * module + 2 * quiet;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  let x = quiet;
  widths.forEach((w, i) => {
    for (let k = 0; k < w * module; k++, x++) {
      if (i % 2 === 1) continue;
      for (let y = 0; y < height; y++) {
        const p = (y * width + x) * 4;
        data[p] = data[p + 1] = data[p + 2] = 0;
      }
    }
  });
  return { data, width, height, colorSpace: 'srgb' } as unknown as ImageData;
}

describe('Code 128 round trip (RX-19)', () => {
  it('zxing reads back the invoice numbers we print', async () => {
    await prepareZXingModule({
      overrides: { wasmBinary: readFileSync(wasmPath).buffer as ArrayBuffer },
      fireImmediately: true,
    });
    for (const value of ['INV2627/000123', 'INV/0001', 'A1-0042 x~']) {
      const [hit] = await readBarcodes(render(value), { formats: ['Code128'], tryHarder: true });
      expect(hit?.text).toBe(value);
      expect(hit?.format).toBe('Code128');
    }
  }, 30_000);
});
