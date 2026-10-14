import { RASTER_DOTS, padPair, type PaperWidth, type PrintDocument } from './escpos';

/**
 * The bitmap fallback (native-apps-brief §4.5): the same `PrintDocument` the
 * text path encodes, drawn on a canvas and sent as an ESC/POS raster image
 * (`GS v 0`). For built-in printers that mangle code pages, Indic menus, and
 * the real ₹ glyph. The canvas comes from the caller (the browser's
 * `OffscreenCanvas`/`<canvas>`; a fake in tests), so this file has no DOM
 * dependency.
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
  /** Default: a monospace stack with Indic fallbacks. */
  readonly fontFamily?: string;
  /** Luminance below this (0–255) prints black. Default 160. */
  readonly threshold?: number;
}

const DEFAULT_FONT =
  '"DejaVu Sans Mono", "Noto Sans Mono", "Roboto Mono", monospace, "Noto Sans Devanagari", "Noto Sans Tamil", "Noto Sans Bengali", sans-serif';

/** Rows per `GS v 0` band; small bands keep cheap printers' buffers happy. */
const BAND_ROWS = 128;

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
          const i = (y * image.width + x) * 4;
          const r = image.data[i]!;
          const g = image.data[i + 1]!;
          const b = image.data[i + 2]!;
          const a = image.data[i + 3]!;
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          if (a > 127 && lum < threshold) byte |= 0x80 >> bit;
        }
        chunks.push(byte);
      }
    }
  }
  return Uint8Array.from(chunks);
}

interface DrawnLine {
  readonly kind: 'text' | 'pair';
  readonly text: string;
  readonly right: string;
  readonly align: 'left' | 'center' | 'right';
  readonly bold: boolean;
  readonly size: 1 | 2;
  /** A blank feed line (`newline`). */
  readonly blank: boolean;
}

/** The document as drawable lines, wrapped by measured width. */
function layoutLines(
  doc: PrintDocument,
  ctx: RasterContext,
  dots: number,
  font: (bold: boolean, size: 1 | 2) => string,
): DrawnLine[] {
  const out: DrawnLine[] = [];
  let align: DrawnLine['align'] = 'left';
  let bold = false;
  let size: 1 | 2 = 1;
  for (const op of doc.ops) {
    if (op.op === 'align') align = op.value;
    else if (op.op === 'bold') bold = op.value;
    else if (op.op === 'size') size = op.value;
    else if (op.op === 'newline')
      out.push({ kind: 'text', text: '', right: '', align, bold, size, blank: true });
    else if (op.op === 'pair') {
      ctx.font = font(bold, size);
      const fits = ctx.measureText(`${op.left}  ${op.right}`).width <= dots;
      if (fits)
        out.push({ kind: 'pair', text: op.left, right: op.right, align, bold, size, blank: false });
      else
        for (const t of wrap(padPair(op.left, op.right, doc.columns), ctx, dots))
          out.push({ kind: 'text', text: t, right: '', align, bold, size, blank: false });
    } else if (op.op === 'line') {
      ctx.font = font(bold, size);
      for (const t of wrap(op.text, ctx, dots))
        out.push({ kind: 'text', text: t, right: '', align, bold, size, blank: false });
    }
  }
  return out;
}

/** Greedy wrap on spaces, then by character for a word wider than the line. */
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
    current = word.trimStart();
    while (ctx.measureText(current).width > dots && current.length > 1) {
      let cut = current.length - 1;
      while (cut > 1 && ctx.measureText(current.slice(0, cut)).width > dots) cut--;
      lines.push(current.slice(0, cut));
      current = current.slice(cut);
    }
  }
  if (current.trim() || lines.length === 0) lines.push(current);
  return lines;
}

/** Draws a document to pixels at the printer's dot width. */
export function renderDocument(
  doc: PrintDocument,
  createCanvas: CreateCanvas,
  options: RasterOptions = {},
): PixelImage {
  const dots = RASTER_DOTS[options.paperWidth ?? 80];
  const family = options.fontFamily ?? DEFAULT_FONT;
  // One column of the text grid, at a monospace advance of ~0.6 em.
  const base = Math.floor(dots / doc.columns / 0.6);
  const font = (bold: boolean, size: 1 | 2) => `${bold ? 'bold ' : ''}${base * size}px ${family}`;
  const lineHeight = (size: 1 | 2) => Math.ceil(base * size * 1.25);

  const probe = createCanvas(dots, 1).getContext('2d');
  if (!probe) throw new Error('No 2D canvas for the raster fallback');
  const lines = layoutLines(doc, probe, dots, font);
  const height = Math.max(
    1,
    lines.reduce((h, l) => h + lineHeight(l.size), 0),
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
      if (l.kind === 'pair') {
        ctx.fillText(l.text, 0, y);
        ctx.fillText(l.right, dots - ctx.measureText(l.right).width, y);
      } else {
        const w = ctx.measureText(l.text).width;
        const x = l.align === 'center' ? (dots - w) / 2 : l.align === 'right' ? dots - w : 0;
        ctx.fillText(l.text, Math.max(0, x), y);
      }
    }
    y += lineHeight(l.size);
  }
  return ctx.getImageData(0, 0, dots, height);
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
