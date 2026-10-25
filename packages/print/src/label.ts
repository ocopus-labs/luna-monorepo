import { code128ModuleCount, isCode128B } from './code128';
import { isEan13 } from './ean13';
import { needsRaster, printableText } from './escpos';
import {
  DEFAULT_RASTER_FONT,
  graphemes,
  trimRight,
  type CreateCanvas,
  type PixelImage,
} from './raster';

/**
 * Price tags and shelf labels (RX-14, retail-plan §2.5 / R9): one label
 * layout, encoded for the two label-printer languages a shop meets: TSPL
 * (TSC, most Indian desktop label printers, the pilot's TE244) and ZPL
 * (Zebra). The same layout draws the A4 sticker sheet (`label-sheet.ts`), so
 * the browser fallback and a thermal label carry the same fields in the same
 * order.
 *
 * Every string arrives already worded (client-core builds the content from
 * the catalog, the business's label settings and the printer's language):
 * this file only places, fits and encodes. Built-in printer fonts have no ₹,
 * so amounts read "Rs." (like receipts). Text in a script the printer fonts
 * lack (Devanagari names) prints as a bitmap when a canvas is given (TSPL
 * `BITMAP`, ZPL `^GFA`), like receipt lines (i18n PR 3).
 */

export const LABEL_LANGUAGES = ['tspl', 'zpl'] as const;
export type LabelLanguage = (typeof LABEL_LANGUAGES)[number];

export const LABEL_DPIS = [203, 300] as const;
export type LabelDpi = (typeof LABEL_DPIS)[number];

export interface LabelStock {
  readonly widthMm: number;
  readonly heightMm: number;
  /** Gap between labels on the roll (die-cut); 0 = continuous. */
  readonly gapMm: number;
}

/**
 * Roll sizes a shop buys. 50×25 is the common apparel price sticker (the
 * pilot's TSC TE244 roll), 38×25 the narrow one; 50×38 has room for the
 * maker and customer-care lines a loose garment's tag must carry.
 */
export const LABEL_PRESETS = {
  '50x25': { widthMm: 50, heightMm: 25, gapMm: 2 },
  '38x25': { widthMm: 38, heightMm: 25, gapMm: 2 },
  '50x38': { widthMm: 50, heightMm: 38, gapMm: 2 },
} as const satisfies Record<string, LabelStock>;
export type LabelPresetId = keyof typeof LABEL_PRESETS;
export const LABEL_PRESET_IDS = Object.keys(LABEL_PRESETS) as LabelPresetId[];

export function isLabelPresetId(value: unknown): value is LabelPresetId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(LABEL_PRESETS, value);
}
export function isLabelLanguage(value: unknown): value is LabelLanguage {
  return (LABEL_LANGUAGES as readonly unknown[]).includes(value);
}
export function isLabelDpi(value: unknown): value is LabelDpi {
  return (LABEL_DPIS as readonly unknown[]).includes(value);
}

export type LabelBarcodeFormat = 'ean13' | 'code128';
export interface LabelBarcode {
  readonly format: LabelBarcodeFormat;
  /** EAN-13: all 13 digits (check digit verified). Code 128: printable ASCII. */
  readonly data: string;
}

/**
 * The barcode a code prints as: EAN-13 when it is a valid EAN-13 (whatever
 * the stored format says), else Code 128 B when it can hold it, else none.
 */
export function labelBarcodeFor(code: string | null | undefined): LabelBarcode | null {
  const c = (code ?? '').trim();
  if (!c) return null;
  if (isEan13(c)) return { format: 'ean13', data: c };
  return isCode128B(c) ? { format: 'code128', data: c } : null;
}

/** One label's words, top to bottom. Empty fields are left out. */
export interface LabelContent {
  /** The product name (required). May be Devanagari. */
  readonly name: string;
  /** Variant and SKU line: "M / Navy · OX1-NAVY-M". */
  readonly detail?: string | null;
  readonly barcode?: LabelBarcode | null;
  /** "MRP Rs. 1,299.00" (required on a price tag; the caller words it). */
  readonly mrp?: string | null;
  /** "(Incl. of all taxes)" under the MRP. */
  readonly mrpNote?: string | null;
  /** A selling price below the MRP: "Our price Rs. 999.00". */
  readonly price?: string | null;
  /**
   * The legal-metrology lines in the order they should survive a small
   * label: size in cm, maker, customer care, country of origin, net
   * quantity, month and year. What doesn't fit is reported in `dropped`.
   */
  readonly notes?: readonly string[];
}

export interface LabelDoc {
  readonly stock: LabelStock;
  readonly dpi: LabelDpi;
  readonly content: LabelContent;
  /** How many of this label (1–999). */
  readonly copies: number;
}

// ── Layout ──────────────────────────────────────────────────────────────

export type LabelFontRole = 'small' | 'body' | 'title' | 'big';

/** A built-in font: TSPL font id, cell in dots. */
interface FontSpec {
  readonly tspl: string;
  readonly w: number;
  readonly h: number;
}

/** TSPL's fixed fonts are dot-sized, so 300 dpi steps one size up. */
const FONTS: Readonly<Record<LabelDpi, Readonly<Record<LabelFontRole, FontSpec>>>> = {
  203: {
    small: { tspl: '1', w: 8, h: 12 },
    body: { tspl: '2', w: 12, h: 20 },
    title: { tspl: '3', w: 16, h: 24 },
    big: { tspl: '4', w: 24, h: 32 },
  },
  300: {
    small: { tspl: '2', w: 12, h: 20 },
    body: { tspl: '3', w: 16, h: 24 },
    title: { tspl: '4', w: 24, h: 32 },
    big: { tspl: '5', w: 32, h: 48 },
  },
};

export type LabelField =
  'name' | 'detail' | 'barcode' | 'mrp' | 'mrpNote' | 'price' | `note${number}`;

export interface LabelTextRow {
  readonly kind: 'text';
  readonly field: LabelField;
  readonly role: LabelFontRole;
  readonly text: string;
  /** Left edge and top, in dots. */
  readonly x: number;
  readonly y: number;
  readonly h: number;
  /** Needs a bitmap (a script printer fonts lack). */
  readonly raster: boolean;
  /** Characters that fit across, at this font. */
  readonly maxChars: number;
}

export interface LabelBarcodeRow {
  readonly kind: 'barcode';
  readonly field: 'barcode';
  readonly barcode: LabelBarcode;
  readonly x: number;
  readonly y: number;
  /** Bar height in dots (the human-readable line is below it, within `h`). */
  readonly barHeight: number;
  readonly h: number;
  /** Narrow bar width in dots. */
  readonly module: number;
  /** Symbol width in dots without quiet zones. */
  readonly width: number;
}

export type LabelRow = LabelTextRow | LabelBarcodeRow;

export interface LabelLayout {
  readonly widthDots: number;
  readonly heightDots: number;
  readonly gapDots: number;
  readonly rows: readonly LabelRow[];
  /** Fields that didn't fit, in priority order (the screen says so). */
  readonly dropped: readonly LabelField[];
}

/** Largest to smallest. */
const ROLE_LADDER: readonly LabelFontRole[] = ['big', 'title', 'body', 'small'];

/**
 * What a printer font can print: `₹` as `Rs.`, a middle dot or dash as `-`,
 * curly quotes straight. Other characters stay (and print as `?`).
 */
export function labelText(text: string): string {
  return printableText(text)
    .replace(/[·•–—]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"');
}

/** Holds Devanagari or another script the printers' built-in fonts lack. */
export function labelNeedsRaster(text: string): boolean {
  return needsRaster(text);
}

/** Dots per millimetre. */
export const dotsPerMm = (dpi: LabelDpi): number => dpi / 25.4;

/** The barcode's modules: symbol, and the quiet zone it needs either side. */
function barcodeModules(b: LabelBarcode): { symbol: number; quiet: number } {
  return b.format === 'ean13'
    ? { symbol: 95, quiet: 11 }
    : { symbol: code128ModuleCount(b.data), quiet: 10 };
}

interface Candidate {
  readonly field: LabelField;
  readonly priority: number;
  readonly order: number;
  readonly h: number;
  readonly build: (y: number, extra: number) => LabelRow[];
}

/**
 * Places a label's fields on its stock. Order on the label: name, detail,
 * barcode, MRP, the tax note, price, notes. Priority when space runs out:
 * the name, MRP and its "incl. of all taxes" note first (a price tag without
 * them isn't lawful), then the barcode at its minimum height, the detail,
 * the notes in their order (the legal-metrology lines), and the selling
 * price last. Space left over grows the barcode
 * up to 12 mm. Every row is centred.
 */
export function layoutLabel(doc: Pick<LabelDoc, 'stock' | 'dpi' | 'content'>): LabelLayout {
  const { stock, dpi, content } = doc;
  const dpm = dotsPerMm(dpi);
  const W = Math.round(stock.widthMm * dpm);
  const H = Math.round(stock.heightMm * dpm);
  const margin = Math.round(1.5 * dpm);
  const gap = Math.max(2, Math.round(0.4 * dpm));
  const inner = W - 2 * margin;
  const fonts = FONTS[dpi];

  const candidates: Candidate[] = [];
  let order = 0;
  const text = (
    field: LabelField,
    wanted: LabelFontRole,
    value: string | null | undefined,
    priority: number,
    maxLines = 1,
  ) => {
    const t = (value ?? '').trim();
    if (!t) return;
    let role = wanted;
    const raster = labelNeedsRaster(t);
    const ascii = raster ? t : labelText(t);
    // Too long at its size: step down a size (never clip the MRP if a
    // smaller face holds it), then wrap (notes) or clip at the smallest.
    const ladder = ROLE_LADDER.slice(ROLE_LADDER.indexOf(role));
    if (!raster)
      role = ladder.find((r) => ascii.length <= Math.floor(inner / fonts[r].w)) ?? ladder.at(-1)!;
    const f = fonts[role];
    // A bitmap line draws Devanagari's marks above and below: 1.5 em.
    const lineH = raster ? Math.ceil(f.h * 1.5) : f.h;
    const maxChars = Math.max(1, Math.floor(inner / f.w));
    const lines = raster ? [t] : wrapWords(ascii, maxChars, maxLines);
    const lineGap = Math.max(1, Math.round(0.2 * dpm));
    const finalRole = role;
    candidates.push({
      field,
      priority,
      order: order++,
      h: lines.length * lineH + (lines.length - 1) * lineGap,
      build: (y) =>
        lines.map((line, i) => {
          const width = raster ? inner : line.length * f.w;
          return {
            kind: 'text' as const,
            field,
            role: finalRole,
            text: line,
            x: margin + Math.max(0, Math.floor((inner - width) / 2)),
            y: y + i * (lineH + lineGap),
            h: lineH,
            raster,
            maxChars,
          };
        }),
    });
  };

  text('name', 'title', content.name, 0);
  text('detail', 'body', content.detail, 3);

  const barcode = content.barcode ?? null;
  let barcodeMin = 0;
  let barcodeMax = 0;
  if (barcode) {
    const { symbol, quiet } = barcodeModules(barcode);
    const module = Math.floor(inner / (symbol + 2 * quiet));
    if (module >= 1) {
      // The printer's human-readable digits under the bars.
      const hri = fonts.body.h + Math.round(0.8 * dpm);
      barcodeMin = Math.round(5 * dpm);
      barcodeMax = Math.round(12 * dpm);
      const width = symbol * module;
      candidates.push({
        field: 'barcode',
        priority: 2,
        order: order++,
        h: barcodeMin + hri,
        build: (y, extra) => [
          {
            kind: 'barcode',
            field: 'barcode',
            barcode,
            x: margin + Math.floor((inner - width) / 2),
            y,
            barHeight: barcodeMin + extra,
            h: barcodeMin + extra + hri,
            module,
            width,
          },
        ],
      });
    }
  }

  text('mrp', 'big', content.mrp, 0);
  text('mrpNote', 'small', content.mrpNote, 1);
  text('price', 'body', content.price, 1000);
  (content.notes ?? []).forEach((n, i) => text(`note${i}`, 'small', n, 4 + i, 3));

  const usable = H - 2 * margin;
  const byPriority = [...candidates].sort((a, b) => a.priority - b.priority || a.order - b.order);
  const kept = new Set<Candidate>();
  const dropped: LabelField[] = [];
  let used = 0;
  for (const c of byPriority) {
    const need = c.h + (kept.size ? gap : 0);
    if (used + need <= usable) {
      kept.add(c);
      used += need;
    } else dropped.push(c.field);
  }
  if (barcode && !candidates.some((c) => c.field === 'barcode')) dropped.unshift('barcode');

  const hasBarcode = [...kept].some((c) => c.field === 'barcode');
  const extra = hasBarcode ? Math.min(barcodeMax - barcodeMin, usable - used) : 0;
  const rows: LabelRow[] = [];
  let y = margin;
  for (const c of candidates) {
    if (!kept.has(c)) continue;
    const built = c.build(y, extra);
    rows.push(...built);
    const last = built.at(-1)!;
    y = last.y + last.h + gap;
  }
  return {
    widthDots: W,
    heightDots: H,
    gapDots: Math.round(stock.gapMm * dpm),
    rows,
    dropped,
  };
}

/**
 * Word-wraps ASCII to lines of `max` characters, at most `maxLines` (the
 * last one clipped). A word longer than a line is cut.
 */
function wrapWords(text: string, max: number, maxLines: number): string[] {
  if (text.length <= max || maxLines <= 1) return [clip(text, max)];
  const lines: string[] = [];
  let current = '';
  for (const word of text.split(/\s+/)) {
    const next = current ? `${current} ${word}` : word;
    if (next.length <= max) current = next;
    else {
      if (current) lines.push(current);
      current = word.length > max ? word.slice(0, max) : word;
    }
  }
  if (current) lines.push(current);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = clip(`${kept[maxLines - 1]} ${lines.slice(maxLines).join(' ')}`, max);
  return kept;
}

/** Cuts a string to `max` characters (ASCII here: one char, one cell). */
function clip(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max);
}

// ── Bitmaps (Devanagari) ────────────────────────────────────────────────

export interface LabelRasterOptions {
  /** A browser canvas; without one, text the fonts lack prints as `?`. */
  readonly createCanvas?: CreateCanvas;
  readonly fontFamily?: string;
  readonly threshold?: number;
}

interface Bitmap {
  readonly widthBytes: number;
  readonly height: number;
  /** Row-major, MSB left, 1 = black. */
  readonly bits: Uint8Array;
  readonly widthDots: number;
}

const isBlack = (image: PixelImage, i: number, threshold: number): boolean => {
  const lum = 0.299 * image.data[i]! + 0.587 * image.data[i + 1]! + 0.114 * image.data[i + 2]!;
  return image.data[i + 3]! > 127 && lum < threshold;
};

function packBits(image: PixelImage, threshold: number): Bitmap {
  const widthBytes = Math.max(1, Math.ceil(image.width / 8));
  const bits = new Uint8Array(widthBytes * image.height);
  for (let y = 0; y < image.height; y++)
    for (let x = 0; x < image.width; x++)
      if (isBlack(image, (y * image.width + x) * 4, threshold))
        bits[y * widthBytes + (x >> 3)]! |= 0x80 >> (x & 7);
  return { widthBytes, height: image.height, bits, widthDots: image.width };
}

/** One text row drawn at its font height, cut to the row's width at a grapheme. */
function rasterRow(
  row: LabelTextRow,
  maxWidth: number,
  dpi: LabelDpi,
  options: LabelRasterOptions,
): Bitmap {
  const create = options.createCanvas!;
  const px = FONTS[dpi][row.role].h;
  const family = options.fontFamily ?? DEFAULT_RASTER_FONT;
  const font = `${row.role === 'title' || row.role === 'big' ? 'bold ' : ''}${px}px ${family}`;
  const canvas = create(maxWidth, row.h);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No 2D canvas for the label bitmap');
  ctx.font = font;
  let units = graphemes(row.text);
  while (units.length > 1 && ctx.measureText(units.join('')).width > maxWidth)
    units = units.slice(0, -1);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, maxWidth, row.h);
  ctx.fillStyle = '#000';
  ctx.textBaseline = 'top';
  ctx.font = font;
  ctx.fillText(units.join(''), 0, Math.round(px * 0.15));
  const image = trimRight(ctx.getImageData(0, 0, maxWidth, row.h), options.threshold ?? 160);
  return packBits(image, options.threshold ?? 160);
}

// ── TSPL ────────────────────────────────────────────────────────────────

const ascii = (s: string) => new TextEncoder().encode(s);

/** TSPL string body: printable ASCII; `"` is `\["]`; anything else `?`. */
function tsplText(text: string): string {
  return labelText(text)
    .replace(/[^\x20-\x7e]/g, '?')
    .replace(/"/g, '\\["]');
}

/** TSPL takes EAN-13's first 12 digits and prints the check digit itself. */
const tsplBarcodeData = (b: LabelBarcode) => (b.format === 'ean13' ? b.data.slice(0, 12) : b.data);

/** One label (with its copies) in TSPL. */
export function encodeTspl(doc: LabelDoc, options: LabelRasterOptions = {}): Uint8Array {
  const layout = layoutLabel(doc);
  const copies = clampCopies(doc.copies);
  const parts: Uint8Array[] = [];
  const cmd = (s: string) => parts.push(ascii(`${s}\r\n`));
  cmd(`SIZE ${mm(doc.stock.widthMm)} mm,${mm(doc.stock.heightMm)} mm`);
  cmd(`GAP ${mm(doc.stock.gapMm)} mm,0 mm`);
  cmd('DIRECTION 1');
  cmd('REFERENCE 0,0');
  cmd('CLS');
  const fonts = FONTS[doc.dpi];
  const margin = Math.round(1.5 * dotsPerMm(doc.dpi));
  const inner = layout.widthDots - 2 * margin;
  for (const row of layout.rows) {
    if (row.kind === 'barcode') {
      const type = row.barcode.format === 'ean13' ? 'EAN13' : '128';
      cmd(
        `BARCODE ${row.x},${row.y},"${type}",${row.barHeight},1,0,${row.module},${row.module},"${tsplText(tsplBarcodeData(row.barcode))}"`,
      );
    } else if (row.raster && options.createCanvas) {
      const bmp = rasterRow(row, inner, doc.dpi, options);
      const x = margin + Math.max(0, Math.floor((inner - bmp.widthDots) / 2));
      // TSPL bitmaps print a dot for a 0 bit.
      const inverted = bmp.bits.map((b) => ~b & 0xff);
      parts.push(ascii(`BITMAP ${x},${row.y},${bmp.widthBytes},${bmp.height},0,`));
      parts.push(inverted);
      parts.push(ascii('\r\n'));
    } else {
      const f = fonts[row.role];
      // No canvas for a Devanagari row: its `?`s, centred like any text.
      const fallback = row.raster
        ? clip(labelText(row.text).replace(/[^ -~]/g, '?'), row.maxChars)
        : null;
      const x =
        fallback === null
          ? row.x
          : margin + Math.max(0, Math.floor((inner - fallback.length * f.w) / 2));
      cmd(`TEXT ${x},${row.y},"${f.tspl}",0,1,1,"${tsplText(fallback ?? row.text)}"`);
    }
  }
  cmd(`PRINT ${copies},1`);
  return concat(parts);
}

// ── ZPL ─────────────────────────────────────────────────────────────────

/** ZPL field data behind `^FH_`: `^`, `~` and `_` as hex escapes; non-ASCII `?`. */
function zplText(text: string): string {
  return labelText(text)
    .replace(/[^\x20-\x7e]/g, '?')
    .replace(/[_^~]/g, (c) => `_${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** One label (with its copies) in ZPL II. */
export function encodeZpl(doc: LabelDoc, options: LabelRasterOptions = {}): Uint8Array {
  const layout = layoutLabel(doc);
  const copies = clampCopies(doc.copies);
  const fonts = FONTS[doc.dpi];
  const margin = Math.round(1.5 * dotsPerMm(doc.dpi));
  const inner = layout.widthDots - 2 * margin;
  let out = `^XA\n^CI28\n^PW${layout.widthDots}\n^LL${layout.heightDots}\n^LH0,0\n`;
  for (const row of layout.rows) {
    if (row.kind === 'barcode') {
      const data =
        row.barcode.format === 'ean13'
          ? row.barcode.data.slice(0, 12)
          : zplCode128(row.barcode.data);
      const sym =
        row.barcode.format === 'ean13'
          ? `^BEN,${row.barHeight},Y,N`
          : `^BCN,${row.barHeight},Y,N,N`;
      out += `^FO${row.x},${row.y}^BY${row.module}${sym}^FH_^FD${data}^FS\n`;
    } else if (row.raster && options.createCanvas) {
      const bmp = rasterRow(row, inner, doc.dpi, options);
      const x = margin + Math.max(0, Math.floor((inner - bmp.widthDots) / 2));
      const total = bmp.bits.length;
      const hex = Array.from(bmp.bits, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(
        '',
      );
      out += `^FO${x},${row.y}^GFA,${total},${total},${bmp.widthBytes},${hex}^FS\n`;
    } else {
      const f = fonts[row.role];
      const text = zplText(row.raster ? clip(row.text, row.maxChars) : row.text);
      // Scalable font 0 at the cell size, centred in a one-line field block.
      out += `^FO${margin},${row.y}^A0N,${f.h},${f.w}^FB${inner},1,0,C^FH_^FD${text}^FS\n`;
    }
  }
  out += `^PQ${copies}\n^XZ\n`;
  return ascii(out);
}

/** Code 128 field data: start in code set B (`>:`); a literal `>` is `><`. */
function zplCode128(data: string): string {
  return `>:${zplText(data).replace(/>/g, '><')}`;
}

// ── Jobs ────────────────────────────────────────────────────────────────

/** Many labels as one job for a printer of `language`. */
export function encodeLabels(
  docs: readonly LabelDoc[],
  language: LabelLanguage,
  options: LabelRasterOptions = {},
): Uint8Array {
  const encode = language === 'zpl' ? encodeZpl : encodeTspl;
  return concat(docs.map((d) => encode(d, options)));
}

/** True when a job prints a bitmap line (the caller loads the Devanagari font first). */
export function labelsNeedRaster(docs: readonly LabelDoc[]): boolean {
  return docs.some((d) => layoutLabel(d).rows.some((r) => r.kind === 'text' && r.raster));
}

export const LABEL_MAX_COPIES = 999;
const clampCopies = (n: number) => Math.min(LABEL_MAX_COPIES, Math.max(1, Math.floor(n) || 1));
const mm = (n: number) => String(Math.round(n * 10) / 10);

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
