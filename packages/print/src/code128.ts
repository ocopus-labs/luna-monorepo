/**
 * Code 128 (code set B) as bar and space widths, for anything that draws the
 * barcode itself: the raster fallback and the browser receipt (RX-19: the
 * tax invoice number on a retail receipt, scanned back at the return sheet).
 * ESC/POS text printers draw it from `GS k` (the encoder's `code128`, which
 * also uses code set B), so both paths encode the same symbols.
 *
 * Code set B covers printable ASCII (space to `~`): invoice numbers
 * (`INV2627/000123`) and SKUs fit; anything else is refused, never guessed.
 */

/** Bar/space module widths per symbol value 0–105 (bar first), and the stop. */
const PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232',
] as const;
const STOP = '2331112';
const START_B = 104;

/** Exported for the table's own tests (every symbol is 11 modules, all distinct). */
export const CODE128_PATTERNS: readonly string[] = PATTERNS;
export const CODE128_STOP = STOP;

/** True when `value` can be drawn in code set B (1–80 printable ASCII characters). */
export function isCode128B(value: string): boolean {
  return value.length > 0 && value.length <= 80 && /^[\x20-\x7e]+$/.test(value);
}

/**
 * The symbol values for `value`: start B, the data, the mod-103 check, (the
 * stop is appended by `code128Widths`). Throws on a value code set B can't hold.
 */
export function code128Symbols(value: string): number[] {
  if (!isCode128B(value)) throw new RangeError('Code 128 B takes 1–80 printable ASCII characters');
  const data = [...value].map((c) => c.charCodeAt(0) - 32);
  const check = data.reduce((sum, v, i) => sum + v * (i + 1), START_B) % 103;
  return [START_B, ...data, check];
}

/**
 * Alternating bar, space, bar… widths in modules, from the first bar to the
 * last (the stop's final bar). Quiet zones (10 modules each side) are the
 * caller's.
 */
export function code128Widths(value: string): number[] {
  const out: number[] = [];
  for (const s of code128Symbols(value)) for (const c of PATTERNS[s]!) out.push(Number(c));
  for (const c of STOP) out.push(Number(c));
  return out;
}

/** Total modules of the symbol, without quiet zones. */
export function code128ModuleCount(value: string): number {
  return code128Widths(value).reduce((a, b) => a + b, 0);
}
