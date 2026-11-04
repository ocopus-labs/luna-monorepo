import { describe, expect, it } from 'vitest';
import {
  badCheckDigit,
  barcodeFormatOf,
  gs1CheckDigit,
  retailBarcodeKind,
  upcEToUpcA,
} from './barcode-check';

describe('GS1 check digits', () => {
  it('computes the check digit of EAN-13, UPC-A and EAN-8 bodies', () => {
    expect(gs1CheckDigit('400638133393')).toBe(1); // 4006381333931
    expect(gs1CheckDigit('03600029145')).toBe(2); // UPC-A 036000291452
    expect(gs1CheckDigit('9638507')).toBe(4); // EAN-8 96385074
  });

  it('accepts valid retail codes', () => {
    for (const code of ['4006381333931', '036000291452', '96385074', '2000000000015']) {
      expect(badCheckDigit(code)).toBeNull();
    }
  });

  it('names the kind of a code with a wrong check digit', () => {
    expect(badCheckDigit('4006381333932')).toBe('ean13');
    expect(badCheckDigit('036000291453')).toBe('upca');
    expect(badCheckDigit('96385075')).toBe('ean8');
  });

  it('lets internal codes through (any other length, letters)', () => {
    for (const code of ['SKU-RED-M', '12345', 'ABC1234567890', '123456789', '']) {
      expect(badCheckDigit(code)).toBeNull();
    }
    expect(retailBarcodeKind('123456789')).toBeNull();
  });

  it('accepts an eight-digit UPC-E whose expanded UPC-A checks', () => {
    // UPC-E 04252614 = UPC-A 042100005264.
    expect(upcEToUpcA('04252614')).toBe('042100005264');
    expect(badCheckDigit('04252614')).toBeNull();
  });
});

describe('barcodeFormatOf', () => {
  it('marks a valid EAN-13 and drops a stale EAN-13 format', () => {
    expect(barcodeFormatOf('4006381333931')).toBe('EAN13');
    expect(barcodeFormatOf('SHELF-12', 'EAN13')).toBeNull();
    expect(barcodeFormatOf('SHELF-12', 'CODE128')).toBe('CODE128');
    expect(barcodeFormatOf('  ')).toBeNull();
  });
});
