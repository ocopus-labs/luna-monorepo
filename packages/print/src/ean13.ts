/**
 * EAN-13 (RX-14 labels): the GS1 check digit and the 95 modules of the
 * symbol, for anything that draws the bars itself (the A4 label sheet's SVG).
 * Label printers draw it from their own command (TSPL `BARCODE "EAN13"`,
 * ZPL `^BE`), which takes the first 12 digits and adds the same check digit.
 *
 * RX-13's in-store codes (`20` + a 10-digit sequence + check) and GS1 codes a
 * supplier printed are both EAN-13; a code whose check digit is wrong is
 * refused here, never "fixed", so a typo can't print a tag that scans as
 * another product.
 */

const L = [
  '0001101',
  '0011001',
  '0010011',
  '0111101',
  '0100011',
  '0110001',
  '0101111',
  '0111011',
  '0110111',
  '0001011',
] as const;
const R = L.map((p) => [...p].map((b) => (b === '1' ? '0' : '1')).join(''));
const G = R.map((p) => [...p].reverse().join(''));
/** Left-half parity (L or G) per digit position, chosen by the first digit. */
const PARITY = [
  'LLLLLL',
  'LLGLGG',
  'LLGGLG',
  'LLGGGL',
  'LGLLGG',
  'LGGLLG',
  'LGGGLL',
  'LGLGLG',
  'LGLGGL',
  'LGGLGL',
] as const;

/** The GS1 mod-10 check digit for 12 digits (weights 1, 3, 1, 3, … from the left). */
export function ean13CheckDigit(first12: string): number {
  if (!/^\d{12}$/.test(first12))
    throw new RangeError('EAN-13 needs 12 digits before the check digit');
  const sum = [...first12].reduce((s, c, i) => s + Number(c) * (i % 2 === 0 ? 1 : 3), 0);
  return (10 - (sum % 10)) % 10;
}

/** 13 digits with a correct check digit. */
export function isEan13(value: string): boolean {
  return /^\d{13}$/.test(value) && ean13CheckDigit(value.slice(0, 12)) === Number(value[12]);
}

/**
 * The symbol as 95 `0`/`1` modules (bar = `1`): start guard, six left digits
 * (L/G by the first digit), centre guard, six right digits (R), end guard.
 * Quiet zones (11 modules left, 7 right) are the caller's.
 */
export function ean13Modules(value: string): string {
  if (!isEan13(value)) throw new RangeError('Not a valid EAN-13');
  const d = [...value].map(Number);
  const parity = PARITY[d[0]!]!;
  let out = '101';
  for (let i = 1; i <= 6; i++) out += (parity[i - 1] === 'L' ? L : G)[d[i]!]!;
  out += '01010';
  for (let i = 7; i <= 12; i++) out += R[d[i]!]!;
  return out + '101';
}
