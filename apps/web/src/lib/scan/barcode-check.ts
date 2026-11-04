/**
 * Retail barcode check digits (GS1): EAN-13, UPC-A, EAN-8 and UPC-E. A code
 * that has the length of one of them but a wrong last digit is most likely
 * a misread or a typo. The product forms only *warn*: shops print their own
 * internal codes too, and those may be any digits.
 */

export type RetailBarcodeKind = 'ean13' | 'upca' | 'ean8';

/** The GS1 check digit for `body` (every digit but the last). */
export function gs1CheckDigit(body: string): number {
  let sum = 0;
  // From the right: 3, 1, 3, 1, … (the digit next to the check digit weighs 3).
  for (let i = 0; i < body.length; i++) {
    const digit = Number(body[body.length - 1 - i]);
    sum += digit * (i % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

function checks(code: string): boolean {
  return gs1CheckDigit(code.slice(0, -1)) === Number(code[code.length - 1]);
}

/** UPC-E (`0` or `1`, six digits, check digit) written out as its UPC-A. */
export function upcEToUpcA(code: string): string | null {
  if (!/^[01]\d{7}$/.test(code)) return null;
  const [n, a, b, c, d, e, f, check] = [...code];
  const middle =
    f === '0' || f === '1' || f === '2'
      ? `${a}${b}${f}0000${c}${d}${e}`
      : f === '3'
        ? `${a}${b}${c}00000${d}${e}`
        : f === '4'
          ? `${a}${b}${c}${d}00000${e}`
          : `${a}${b}${c}${d}${e}0000${f}`;
  return `${n}${middle}${check}`;
}

/** Which retail barcode `code` looks like, by its length (digits only). */
export function retailBarcodeKind(code: string): RetailBarcodeKind | null {
  if (/^\d{13}$/.test(code)) return 'ean13';
  if (/^\d{12}$/.test(code)) return 'upca';
  if (/^\d{8}$/.test(code)) return 'ean8';
  return null;
}

/**
 * The kind of retail barcode `code` looks like when its check digit is
 * wrong; `null` when it is fine or isn't shaped like one (an internal code).
 * Eight digits pass as EAN-8 or as UPC-E.
 */
export function badCheckDigit(raw: string): RetailBarcodeKind | null {
  const code = raw.trim();
  const kind = retailBarcodeKind(code);
  if (!kind || checks(code)) return null;
  if (kind === 'ean8') {
    const upcA = upcEToUpcA(code);
    if (upcA && checks(upcA)) return null;
  }
  return kind;
}

/** `EAN13` when the code is a valid EAN-13 (the format the API checks), else null. */
export function barcodeFormatOf(raw: string, previous: string | null = null): string | null {
  const code = raw.trim();
  if (!code) return null;
  if (retailBarcodeKind(code) === 'ean13' && checks(code)) return 'EAN13';
  // A stored EAN-13 format no longer fits a code that isn't one.
  return previous?.toUpperCase() === 'EAN13' ? null : previous;
}
