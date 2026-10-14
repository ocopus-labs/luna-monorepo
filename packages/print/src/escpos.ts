import ReceiptPrinterEncoder, {
  type ReceiptPrinterEncoderOptions,
} from '@point-of-sale/receipt-printer-encoder';

/**
 * The ESC/POS layer (TAURI-05, tauri-offline-brief §3.10): one layout
 * implementation for the API's `PrintService` and every client shell.
 *
 * A layout (`kot.ts`, `receipt.ts`) builds a `PrintDocument`: a flat list of
 * text operations on a fixed column grid. That one document is then either
 * encoded to ESC/POS text commands (`encodeEscPos`, through
 * `@point-of-sale/receipt-printer-encoder`) or rasterised to a bitmap for
 * printers that mangle code pages (`raster.ts`). Natives only move bytes.
 */

/** Roll width in millimetres. */
export type PaperWidth = 58 | 80;

/**
 * Characters per line in font A. 80 mm stays at 42 (what the API's thermal
 * receipt has always printed; most 80 mm printers fit 42–48), 58 mm is 32.
 */
export const PAPER_COLUMNS: Readonly<Record<PaperWidth, 32 | 42>> = { 58: 32, 80: 42 };

/** Printable dots per line at 203 dpi, for the raster fallback. */
export const RASTER_DOTS: Readonly<Record<PaperWidth, number>> = { 58: 384, 80: 576 };

export const PAPER_WIDTHS: readonly PaperWidth[] = [58, 80];

export function isPaperWidth(value: unknown): value is PaperWidth {
  return value === 58 || value === 80;
}

/**
 * Code page tables per printer family, as the encoder names them. `epson`
 * (the encoder's default) suits most ESC/POS clones; Xprinter, Sunmi and
 * others number their tables differently, so a printer can pick its family.
 */
export const CODEPAGE_MAPPINGS = [
  'epson',
  'xprinter',
  'sunmi',
  'pos-5890',
  'pos-8360',
  'bixolon',
  'citizen',
  'star',
  'hp',
  'mpt',
  'youku',
] as const satisfies readonly Exclude<
  ReceiptPrinterEncoderOptions['codepageMapping'],
  undefined | Record<string, number>
>[];
export type CodepageMapping = (typeof CODEPAGE_MAPPINGS)[number];

export function isCodepageMapping(value: unknown): value is CodepageMapping {
  return (CODEPAGE_MAPPINGS as readonly unknown[]).includes(value);
}

/** How a document is put on a printer. Both fields are per printer (device config). */
export interface PrintProfile {
  /** Default 80. */
  readonly paperWidth?: PaperWidth;
  /** Default `epson` (the encoder's own default). */
  readonly codepageMapping?: CodepageMapping;
}

export type Alignment = 'left' | 'center' | 'right';

export type PrintOp =
  | { readonly op: 'align'; readonly value: Alignment }
  | { readonly op: 'bold'; readonly value: boolean }
  /** Character magnification (1 = normal, 2 = double width and height). */
  | { readonly op: 'size'; readonly value: 1 | 2 }
  /** One line of text; wraps at the column width. */
  | { readonly op: 'line'; readonly text: string }
  /** A label on the left and a value on the right of one line (a money row). */
  | { readonly op: 'pair'; readonly left: string; readonly right: string }
  | { readonly op: 'newline' }
  | { readonly op: 'cut' };

export interface PrintDocument {
  readonly columns: number;
  readonly ops: readonly PrintOp[];
}

/**
 * Text as a thermal printer's code pages can carry it. The rupee sign is in
 * none of the ESC/POS code pages (the encoder would print `?`), so text mode
 * spells it `Rs.`; the raster fallback draws the real glyph.
 */
export function printableText(text: string): string {
  return text.replace(/₹\s?/g, 'Rs.');
}

/**
 * `label ... value` across one line, at least one space apart. Exactly the
 * padding the API's receipt always used (UTF-16 length, so a line that's too
 * long simply wraps).
 */
export function padPair(left: string, right: string, columns: number): string {
  const space = columns - left.length - right.length;
  return `${left}${' '.repeat(Math.max(1, space))}${right}`;
}

/** Builds a document for one column width. */
export class DocumentBuilder {
  readonly columns: number;
  readonly #ops: PrintOp[] = [];

  constructor(columns: number) {
    this.columns = columns;
  }

  align(value: Alignment): this {
    this.#ops.push({ op: 'align', value });
    return this;
  }

  bold(value: boolean): this {
    this.#ops.push({ op: 'bold', value });
    return this;
  }

  size(value: 1 | 2): this {
    this.#ops.push({ op: 'size', value });
    return this;
  }

  line(text: string): this {
    this.#ops.push({ op: 'line', text: printableText(text) });
    return this;
  }

  pair(left: string, right: string): this {
    this.#ops.push({ op: 'pair', left: printableText(left), right: printableText(right) });
    return this;
  }

  /** A full-width rule of `char` (`─` single, `═` double, `-` for plain ASCII). */
  rule(char = '─'): this {
    return this.line(char.repeat(this.columns));
  }

  newline(): this {
    this.#ops.push({ op: 'newline' });
    return this;
  }

  cut(): this {
    this.#ops.push({ op: 'cut' });
    return this;
  }

  build(): PrintDocument {
    return { columns: this.columns, ops: [...this.#ops] };
  }
}

export function columnsFor(paperWidth: PaperWidth | undefined): number {
  return PAPER_COLUMNS[paperWidth ?? 80];
}

/**
 * ESC/POS bytes for a document: `ESC @`, the operations, as the encoder
 * writes them (it picks the code page per character from the mapping).
 */
export function encodeEscPos(doc: PrintDocument, profile: PrintProfile = {}): Uint8Array {
  // Only set what's chosen: `Object.assign` in the encoder would let an
  // explicit `undefined` wipe its defaults.
  const options: ReceiptPrinterEncoderOptions = { language: 'esc-pos', columns: doc.columns };
  if (profile.codepageMapping) options.codepageMapping = profile.codepageMapping;
  let encoder = new ReceiptPrinterEncoder(options).initialize();
  for (const op of doc.ops) {
    switch (op.op) {
      case 'align':
        encoder = encoder.align(op.value);
        break;
      case 'bold':
        encoder = encoder.bold(op.value);
        break;
      case 'size':
        encoder = encoder.size(op.value, op.value);
        break;
      case 'line':
        encoder = encoder.line(op.text);
        break;
      case 'pair':
        encoder = encoder.line(padPair(op.left, op.right, doc.columns));
        break;
      case 'newline':
        encoder = encoder.newline();
        break;
      case 'cut':
        encoder = encoder.cut();
        break;
    }
  }
  return encoder.encode();
}

/**
 * The cash drawer pulse through the printer's RJ11 port: `ESC p m t1 t2`
 * (`1B 70 00 19 FA` on pin 2, 50 ms on, 500 ms off; tauri-offline-brief
 * §3.10). Pin 5 (`m = 1`) is the second drawer on printers that have one.
 */
export function drawerKick(pin: 0 | 1 = 0): Uint8Array {
  return Uint8Array.of(0x1b, 0x70, pin, 0x19, 0xfa);
}

export function concatBytes(...parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** `ESC @`, `N` line feeds and a full cut: the smallest job that proves a printer works. */
export function feedAndCut(lines = 3): Uint8Array {
  return Uint8Array.of(0x1b, 0x40, ...new Array<number>(lines).fill(0x0a), 0x1d, 0x56, 0x00);
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Standard base64 (with padding): how bytes cross the Capacitor bridge. */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + B64[n & 63]!;
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i]! << 16;
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + '==';
  } else if (rest === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + '=';
  }
  return out;
}
