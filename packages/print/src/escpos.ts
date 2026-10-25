import ReceiptPrinterEncoder, {
  type ReceiptPrinterEncoderOptions,
} from '@point-of-sale/receipt-printer-encoder';
import { code128ModuleCount, isCode128B } from './code128';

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
  /**
   * RX-19: a Code 128 (code set B) barcode on its own line, centred, no
   * human-readable text (the layout prints the value as a line too). Dropped
   * when it can't fit the roll at 2-dot modules (`barcodeFits`).
   */
  | { readonly op: 'barcode'; readonly value: string }
  | { readonly op: 'cut' }
  /**
   * RX-24: a QR code (model 2, error level L) of `data`, printed by the
   * printer's own QR command (`GS ( k`). `size` is the module width in dots.
   * The full-raster path (`encodeRaster`) skips it: callers print the text
   * it stands for (the IRN) beside it.
   */
  | { readonly op: 'qr'; readonly data: string; readonly size: number };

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
 * Scripts no ESC/POS code page carries (Devanagari, the other Indic scripts,
 * Vedic marks): a line holding any of them can only print as an image (the
 * hybrid encoder, `encodeHybrid`).
 */
const NOT_IN_CODE_PAGES = /[ऀ-෿᳐-᳿꣠-ꣿ]/;

/** True when the text needs the raster path: it holds a script the code pages lack. */
export function needsRaster(text: string): boolean {
  return NOT_IN_CODE_PAGES.test(text);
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

  /** A Code 128 barcode line (see the `barcode` op); a value it can't carry is skipped. */
  barcode(value: string): this {
    if (isCode128B(value)) this.#ops.push({ op: 'barcode', value });
    return this;
  }

  cut(): this {
    this.#ops.push({ op: 'cut' });
    return this;
  }

  /**
   * A QR code sized for the paper: 2-dot modules on 58 mm (a signed
   * e-invoice QR is ~130 modules wide), 3-dot on 80 mm.
   */
  qr(data: string): this {
    this.#ops.push({ op: 'qr', data, size: this.columns <= 32 ? 2 : 3 });
    return this;
  }

  build(): PrintDocument {
    return { columns: this.columns, ops: [...this.#ops] };
  }
}

/** Dots per Code 128 module: 2 (0.25 mm at 203 dpi), the narrowest most scanners read off thermal paper. */
export const BARCODE_MODULE_DOTS = 2;
/** Barcode bar height in dots (8 mm). */
export const BARCODE_HEIGHT_DOTS = 64;

/** The roll width in dots a document's column grid prints on (32 columns = 58 mm). */
export function dotsForColumns(columns: number): number {
  return RASTER_DOTS[columns <= 32 ? 58 : 80];
}

/**
 * True when `value` fits the roll as Code 128 B at 2-dot modules with a
 * 10-module quiet zone each side. A long value on 58 mm doesn't: the barcode
 * is left out (the number is printed as text anyway) rather than printed
 * too thin to scan or cut off at the edge.
 */
export function barcodeFits(value: string, columns: number): boolean {
  if (!isCode128B(value)) return false;
  return (code128ModuleCount(value) + 20) * BARCODE_MODULE_DOTS <= dotsForColumns(columns);
}

export function columnsFor(paperWidth: PaperWidth | undefined): number {
  return PAPER_COLUMNS[paperWidth ?? 80];
}

/**
 * ESC/POS bytes for a document: `ESC @`, the operations, as the encoder
 * writes them (it picks the code page per character from the mapping).
 */
export function encodeEscPos(doc: PrintDocument, profile: PrintProfile = {}): Uint8Array {
  return encodeOps(doc, profile, null);
}

/** Where a raster line goes in the text stream; see `encodeOps`. */
/**
 * Where a raster line goes in the text stream; see `encodeOps`. The tag is
 * lengthened until no text in the document contains it, so tenant text can
 * never be mistaken for a marker.
 */
function rasterTag(doc: PrintDocument): string {
  const texts = doc.ops.map((o) =>
    o.op === 'line' ? o.text : o.op === 'pair' ? o.left + o.right : '',
  );
  let tag = '@@R';
  while (texts.some((t) => t.includes(tag))) tag += 'R';
  return tag;
}

/** The text state at an op, for drawing a raster line the way the text would print. */
export interface TextState {
  readonly align: Alignment;
  readonly bold: boolean;
  readonly size: 1 | 2;
}

/**
 * The encoder loop. With `band`, a line or pair that `needsRaster` becomes
 * the bitmap `band` returns for it, spliced in where the text would have
 * been: everything else is encoded exactly as `encodeEscPos` does, byte for
 * byte (so an all-Latin document is unchanged, and a Latin line keeps its
 * bytes next to a Devanagari one).
 *
 * A pair whose value is Latin (an amount beside a Devanagari item, charge,
 * tax or discount label) keeps the value as text: the label becomes a band
 * and the value prints right-aligned on the line under it, so amounts never
 * become pixels.
 *
 * How: the encoder pads alignment with spaces itself (it never sends
 * `ESC a`), so the raster line is written as a left-aligned marker line,
 * `@@R<n>@@` + CR LF (`rasterTag`), which emits no style bytes; afterwards each marker
 * line is replaced by its `GS v 0` band (an image advances the paper by
 * its own height, so the line feed goes too).
 */
export function encodeOps(
  doc: PrintDocument,
  profile: PrintProfile,
  band: ((op: Extract<PrintOp, { op: 'line' | 'pair' }>, state: TextState) => Uint8Array) | null,
): Uint8Array {
  // Only set what's chosen: `Object.assign` in the encoder would let an
  // explicit `undefined` wipe its defaults.
  const options: ReceiptPrinterEncoderOptions = { language: 'esc-pos', columns: doc.columns };
  if (profile.codepageMapping) options.codepageMapping = profile.codepageMapping;
  let encoder = new ReceiptPrinterEncoder(options).initialize();
  let state: TextState = { align: 'left', bold: false, size: 1 };
  const bands: Uint8Array[] = [];
  const tag = band ? rasterTag(doc) : '';
  const mark = (n: number) => `${tag}${n}@@`;
  for (const op of doc.ops) {
    if (band && (op.op === 'line' || op.op === 'pair')) {
      const text = op.op === 'line' ? op.text : op.left + op.right;
      if (needsRaster(text)) {
        const valueAsText = op.op === 'pair' && !needsRaster(op.right);
        const drawn = valueAsText ? ({ op: 'line', text: op.left } as const) : op;
        encoder = encoder.align('left').line(mark(bands.length)).align(state.align);
        bands.push(band(drawn, state));
        if (valueAsText) encoder = encoder.line(padPair('', op.right, doc.columns));
        continue;
      }
    }
    switch (op.op) {
      case 'align':
        state = { ...state, align: op.value };
        encoder = encoder.align(op.value);
        break;
      case 'bold':
        state = { ...state, bold: op.value };
        encoder = encoder.bold(op.value);
        break;
      case 'size':
        state = { ...state, size: op.value };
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
      case 'barcode':
        if (barcodeFits(op.value, doc.columns)) {
          encoder = encoder
            .align('center')
            .barcode(op.value, 'code128', {
              height: BARCODE_HEIGHT_DOTS,
              // The encoder's width 1–3 is `GS w` 2–4 (dots per module).
              width: BARCODE_MODULE_DOTS - 1,
              text: false,
            })
            .align(state.align);
        }
        break;
      case 'cut':
        encoder = encoder.cut();
        break;
      case 'qr':
        encoder = encoder.qrcode(op.data, { model: 2, size: op.size, errorlevel: 'l' });
        break;
    }
  }
  const bytes = encoder.encode();
  return bands.length ? spliceBands(bytes, bands, mark) : bytes;
}

/** Replaces each `@@R<n>@@` CR LF marker line with its band. */
function spliceBands(
  bytes: Uint8Array,
  bands: readonly Uint8Array[],
  marker: (n: number) => string,
): Uint8Array {
  const parts: Uint8Array[] = [];
  let from = 0;
  for (let n = 0; n < bands.length; n++) {
    const mark = [...marker(n)].map((c) => c.charCodeAt(0));
    const at = indexOf(bytes, mark, from);
    if (at < 0) throw new Error(`Raster line ${n} lost in encoding`);
    // The encoder closes a styled line with its resets (`ESC E 0`, `GS ! 0`)
    // before the line feed: keep those, after the band, and drop the feed.
    let end = at + mark.length;
    const resets: number[] = [];
    while (isStyleCommand(bytes, end)) {
      resets.push(bytes[end]!, bytes[end + 1]!, bytes[end + 2]!);
      end += 3;
    }
    if (bytes[end] === 0x0a) end += 1;
    if (bytes[end] === 0x0d) end += 1;
    parts.push(bytes.subarray(from, at), bands[n]!, Uint8Array.from(resets));
    from = end;
  }
  parts.push(bytes.subarray(from));
  return concatBytes(...parts);
}

/** `ESC E n` (bold), `ESC - n` (underline), `ESC G n`, `ESC t n`, `GS ! n` (size), `GS B n` at `i`. */
function isStyleCommand(bytes: Uint8Array, i: number): boolean {
  const a = bytes[i];
  const b = bytes[i + 1];
  if (i + 2 >= bytes.length) return false;
  return (
    (a === 0x1b && (b === 0x45 || b === 0x2d || b === 0x47 || b === 0x74)) ||
    (a === 0x1d && (b === 0x21 || b === 0x42))
  );
}

function indexOf(haystack: Uint8Array, needle: readonly number[], from: number): number {
  outer: for (let i = from; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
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
