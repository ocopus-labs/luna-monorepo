import { encode } from 'uqr';

/**
 * The module grid of a QR code (true = dark), without a quiet zone, for
 * surfaces that draw it themselves (the printable table stands draw it on a
 * canvas). Same encoder as `QrCode`.
 */
export function qrMatrix(value: string, ecc: 'L' | 'M' | 'Q' | 'H' = 'M'): boolean[][] {
  return encode(value, { ecc, border: 0 }).data;
}
