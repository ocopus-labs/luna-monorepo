import { describe, expect, it } from 'vitest';
import { qrMatrix } from '../src/qr-code/matrix';

describe('qrMatrix', () => {
  it('is a square grid with the three finder patterns', () => {
    const m = qrMatrix('https://luna.menu/t/K7Q2M9XD', 'H');
    expect(m.length).toBeGreaterThanOrEqual(21);
    expect(m.every((row) => row.length === m.length)).toBe(true);
    const n = m.length;
    // Each finder pattern's corner module is dark.
    expect(m[0]![0]).toBe(true);
    expect(m[0]![n - 1]).toBe(true);
    expect(m[n - 1]![0]).toBe(true);
  });

  it('a higher error correction level never makes a smaller code', () => {
    const v = 'https://luna.menu/t/K7Q2M9XD';
    expect(qrMatrix(v, 'H').length).toBeGreaterThanOrEqual(qrMatrix(v, 'L').length);
  });
});
