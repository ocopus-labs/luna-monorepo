import { code128Widths } from './code128';
import {
  BARCODE_HEIGHT_DOTS,
  BARCODE_MODULE_DOTS,
  RASTER_DOTS,
  barcodeFits,
  needsRaster,
  padPair,
  type Alignment,
  type PaperWidth,
  type PrintDocument,
  type PrintOp,
} from './escpos';

/**
 * The bitmap path (native-apps-brief §4.5, i18n-plan §4): the same
 * `PrintDocument` the text path encodes, drawn on a canvas and sent as an
 * ESC/POS raster image (`GS v 0`). Two uses:
 *
 * - **Full raster** (`encodeRaster`, a printer set to "print as an image"):
 *   built-in printers that mangle code pages, and the real ₹ glyph.
 * - **Hybrid** (`rasterLine`, used by `encodeHybrid`): only the lines in a
 *   script the printer's code pages lack (Devanagari) become images; the rest
 *   stays text, so a Hindi or Marathi ticket stays small over Bluetooth.
 *
 * The canvas comes from the caller (the browser's `<canvas>`; a fake in
 * tests), so this file has no DOM dependency.
 */

/** RGBA pixels, row-major (what `CanvasRenderingContext2D.getImageData` returns). */
export interface PixelImage {
  readonly width: number;
  readonly height: number;
  readonly data: ArrayLike<number>;
}

/** The slice of the 2D context the renderer uses. */
export interface RasterContext {
  font: string;
  fillStyle: unknown;
  textBaseline: unknown;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number };
  getImageData(x: number, y: number, w: number, h: number): PixelImage;
}

export interface RasterCanvas {
  getContext(kind: '2d'): RasterContext | null;
}

export type CreateCanvas = (width: number, height: number) => RasterCanvas;

export interface RasterOptions {
  /** Default 80. */
  readonly paperWidth?: PaperWidth;
  /** Default: `DEFAULT_RASTER_FONT`. */
  readonly fontFamily?: string;
  /** Luminance below this (0–255) prints black. Default 160. */
  readonly threshold?: number;
}

/**
 * Latin in a monospace face (so columns line up like the printer's own
 * font), then Devanagari: the web app's bundled `Noto Sans Devanagari
 * Variable` (the caller waits for it with `document.fonts.load` before
 * drawing), the system copy on Android, Nirmala UI or Mangal on Windows.
 * Other Indic scripts follow.
 */
export const DEFAULT_RASTER_FONT =
  '"DejaVu Sans Mono", "Noto Sans Mono", "Roboto Mono", monospace, "Noto Sans Devanagari Variable", "Noto Sans Devanagari", "Nirmala UI", "Mangal", "Noto Sans Tamil", "Noto Sans Bengali", sans-serif';

/** Rows per `GS v 0` band; small bands keep cheap printers' buffers happy. */
const BAND_ROWS = 128;

const isBlack = (image: PixelImage, i: number, threshold: number): boolean => {
  const lum = 0.299 * image.data[i]! + 0.587 * image.data[i + 1]! + 0.114 * image.data[i + 2]!;
  return image.data[i + 3]! > 127 && lum < threshold;
};

/**
 * `GS v 0` bands for an image: 1 bit per dot, MSB left, a dot prints when its
 * luminance is under `threshold` and it isn't transparent.
 */
export function packRaster(image: PixelImage, threshold = 160): Uint8Array {
  const bytesPerRow = Math.ceil(image.width / 8);
  const chunks: number[] = [];
  for (let top = 0; top < image.height; top += BAND_ROWS) {
    const rows = Math.min(BAND_ROWS, image.height - top);
    chunks.push(0x1d, 0x76, 0x30, 0x00);
    chunks.push(bytesPerRow & 0xff, (bytesPerRow >> 8) & 0xff, rows & 0xff, (rows >> 8) & 0xff);
    for (let y = top; y < top + rows; y++) {
      for (let bx = 0; bx < bytesPerRow; bx++) {
        let byte = 0;
        for (let bit = 0; bit < 8; bit++) {
          const x = bx * 8 + bit;
          if (x >= image.width) continue;
          if (isBlack(image, (y * image.width + x) * 4, threshold)) byte |= 0x80 >> bit;
        }
        chunks.push(byte);
      }
    }
  }
  return Uint8Array.from(chunks);
}

interface DrawnLine {
  readonly kind: 'text' | 'pair' | 'barcode';
  readonly text: string;
  readonly right: string;
  readonly align: Alignment;
  readonly bold: boolean;
  readonly size: 1 | 2;
  /** A blank feed line (`newline`). */
  readonly blank: boolean;
  /** Carries Devanagari (or another Indic script): a taller line, see `metrics`. */
  readonly indic: boolean;
}

/** The document as drawable lines, wrapped by measured width. */
function layoutLines(
  doc: PrintDocument,
  ctx: RasterContext,
  dots: number,
  font: (bold: boolean, size: 1 | 2) => string,
): DrawnLine[] {
  const out: DrawnLine[] = [];
  let align: Alignment = 'left';
  let bold = false;
  let size: 1 | 2 = 1;
  const text = (t: string): DrawnLine => ({
    kind: 'text',
    text: t,
    right: '',
    align,
    bold,
    size,
    blank: false,
    indic: needsRaster(t),
  });
  for (const op of doc.ops) {
    if (op.op === 'align') align = op.value;
    else if (op.op === 'bold') bold = op.value;
    else if (op.op === 'size') size = op.value;
    else if (op.op === 'newline') out.push({ ...text(''), blank: true });
    else if (op.op === 'barcode') {
      // RX-19: drawn bar by bar; left out where the text path leaves it out.
      if (barcodeFits(op.value, doc.columns)) out.push({ ...text(op.value), kind: 'barcode', indic: false });
    } else if (op.op === 'pair') {
      ctx.font = font(bold, size);
      const fits = ctx.measureText(`${op.left}  ${op.right}`).width <= dots;
      if (fits)
        out.push({
          ...text(op.left),
          kind: 'pair',
          right: op.right,
          indic: needsRaster(op.left) || needsRaster(op.right),
        });
      else
        for (const t of wrap(padPair(op.left, op.right, doc.columns), ctx, dots)) out.push(text(t));
    } else if (op.op === 'line') {
      ctx.font = font(bold, size);
      for (const t of wrap(op.text, ctx, dots)) out.push(text(t));
    }
  }
  return out;
}

/**
 * User-perceived characters (grapheme clusters, `Intl.Segmenter`): a
 * Devanagari consonant keeps its matras, virama and nukta, so a forced break
 * never starts a line with a dangling matra. Code points where a runtime has
 * no segmenter.
 */
export function graphemes(text: string): string[] {
  const Segmenter = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (!Segmenter) return [...text];
  return Array.from(
    new Segmenter(undefined, { granularity: 'grapheme' }).segment(text),
    (s) => s.segment,
  );
}

/**
 * Greedy wrap on spaces; a word wider than the line breaks between grapheme
 * clusters, never inside one.
 */
function wrap(text: string, ctx: RasterContext, dots: number): string[] {
  if (ctx.measureText(text).width <= dots) return [text];
  const lines: string[] = [];
  let current = '';
  for (const word of text.split(/(\s+)/)) {
    const next = current + word;
    if (ctx.measureText(next).width <= dots) {
      current = next;
      continue;
    }
    if (current.trim()) lines.push(current.trimEnd());
    let units = graphemes(word.trimStart());
    while (units.length > 1 && ctx.measureText(units.join('')).width > dots) {
      let cut = units.length - 1;
      while (cut > 1 && ctx.measureText(units.slice(0, cut).join('')).width > dots) cut--;
      lines.push(units.slice(0, cut).join(''));
      units = units.slice(cut);
    }
    current = units.join('');
  }
  if (current.trim() || lines.length === 0) lines.push(current);
  return lines;
}

/** Font size and line metrics for one paper width and column grid. */
function metrics(columns: number, options: RasterOptions) {
  const dots = RASTER_DOTS[options.paperWidth ?? 80];
  const family = options.fontFamily ?? DEFAULT_RASTER_FONT;
  // One column of the text grid, at a monospace advance of ~0.6 em.
  const base = Math.floor(dots / columns / 0.6);
  const font = (bold: boolean, size: 1 | 2) => `${bold ? 'bold ' : ''}${base * size}px ${family}`;
  /**
   * Latin: 1.25 em (what the raster fallback has always drawn). Devanagari
   * hangs marks above the headline and below the baseline (ि ी ें, ु ू ृ), so
   * its lines get 1.5 em and start 0.15 em lower, or the marks clip.
   */
  const lineHeight = (l: Pick<DrawnLine, 'size' | 'indic' | 'kind'>) =>
    l.kind === 'barcode'
      ? BARCODE_HEIGHT_DOTS + 8
      : Math.ceil(base * l.size * (l.indic ? 1.5 : 1.25));
  const topPad = (l: Pick<DrawnLine, 'size' | 'indic'>) =>
    l.indic ? Math.round(base * l.size * 0.15) : 0;
  return { dots, font, lineHeight, topPad };
}

/** Draws a document to pixels at the printer's dot width. */
export function renderDocument(
  doc: PrintDocument,
  createCanvas: CreateCanvas,
  options: RasterOptions = {},
): PixelImage {
  const { dots, font, lineHeight, topPad } = metrics(doc.columns, options);

  const probe = createCanvas(dots, 1).getContext('2d');
  if (!probe) throw new Error('No 2D canvas for the raster fallback');
  const lines = layoutLines(doc, probe, dots, font);
  const height = Math.max(
    1,
    lines.reduce((h, l) => h + lineHeight(l), 0),
  );

  const ctx = createCanvas(dots, height).getContext('2d');
  if (!ctx) throw new Error('No 2D canvas for the raster fallback');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, dots, height);
  ctx.fillStyle = '#000';
  ctx.textBaseline = 'top';
  let y = 0;
  for (const l of lines) {
    if (!l.blank) {
      ctx.font = font(l.bold, l.size);
      const top = y + topPad(l);
      if (l.kind === 'barcode') {
        drawBarcode(ctx, l.text, dots, y + 4);
      } else if (l.kind === 'pair') {
        ctx.fillText(l.text, 0, top);
        ctx.fillText(l.right, dots - ctx.measureText(l.right).width, top);
      } else {
        const w = ctx.measureText(l.text).width;
        const x = l.align === 'center' ? (dots - w) / 2 : l.align === 'right' ? dots - w : 0;
        ctx.fillText(l.text, Math.max(0, x), top);
      }
    }
    y += lineHeight(l);
  }
  return ctx.getImageData(0, 0, dots, height);
}

/** A Code 128 B barcode centred on the line, 2-dot modules, bars `BARCODE_HEIGHT_DOTS` tall. */
function drawBarcode(ctx: RasterContext, value: string, dots: number, top: number): void {
  const widths = code128Widths(value);
  const total = widths.reduce((a, b) => a + b, 0) * BARCODE_MODULE_DOTS;
  let x = Math.max(0, Math.floor((dots - total) / 2));
  widths.forEach((w, i) => {
    const px = w * BARCODE_MODULE_DOTS;
    if (i % 2 === 0) ctx.fillRect(x, top, px, BARCODE_HEIGHT_DOTS);
    x += px;
  });
}

/**
 * The image cut after its last column with a black dot (rounded up to a
 * whole byte), so a short line sends a narrow band instead of the full roll
 * width. `GS v 0` prints from the left margin, where the band was drawn.
 */
export function trimRight(image: PixelImage, threshold = 160): PixelImage {
  let last = -1;
  for (let y = 0; y < image.height; y++)
    for (let x = image.width - 1; x > last; x--) {
      if (isBlack(image, (y * image.width + x) * 4, threshold)) {
        last = x;
        break;
      }
    }
  const width = Math.max(8, Math.ceil((last + 1) / 8) * 8);
  if (width >= image.width) return image;
  const data = new Uint8ClampedArray(width * image.height * 4);
  for (let y = 0; y < image.height; y++)
    for (let x = 0; x < width * 4; x++)
      data[y * width * 4 + x] = image.data[y * image.width * 4 + x]!;
  return { width, height: image.height, data };
}

/** The text state a line is drawn in (the hybrid encoder tracks it). */
export interface LineState {
  readonly align: Alignment;
  readonly bold: boolean;
  readonly size: 1 | 2;
}

/**
 * One line of a document as `GS v 0` bands (the hybrid encoder): drawn with
 * the alignment, weight and size in force where it stands, trimmed on the
 * right. No `ESC @` and no feed: the image advances the paper by itself.
 */
export function rasterLine(
  columns: number,
  state: LineState,
  op: Extract<PrintOp, { op: 'line' | 'pair' }>,
  createCanvas: CreateCanvas,
  options: RasterOptions = {},
): Uint8Array {
  const doc: PrintDocument = {
    columns,
    ops: [
      { op: 'align', value: state.align },
      { op: 'bold', value: state.bold },
      { op: 'size', value: state.size },
      op,
    ],
  };
  const image = trimRight(renderDocument(doc, createCanvas, options), options.threshold);
  return packRaster(image, options.threshold);
}

/**
 * A whole raster job: `ESC @`, the bitmap, a few feeds and the cut when the
 * document cuts. Whatever script the font can draw prints (Devanagari,
 * Tamil, …); the layouts still spell the rupee `Rs.` so both paths match.
 */
export function encodeRaster(
  doc: PrintDocument,
  createCanvas: CreateCanvas,
  options: RasterOptions = {},
): Uint8Array {
  const image = renderDocument(doc, createCanvas, options);
  const cut = doc.ops.some((o) => o.op === 'cut');
  const body = packRaster(image, options.threshold);
  const tail = cut ? [0x0a, 0x0a, 0x0a, 0x1d, 0x56, 0x00] : [0x0a, 0x0a];
  const out = new Uint8Array(2 + body.length + tail.length);
  out.set([0x1b, 0x40], 0);
  out.set(body, 2);
  out.set(tail, 2 + body.length);
  return out;
}
