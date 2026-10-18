import { qrMatrix } from '@ocopus/ui';
import { jpegPagesToPdf, type PdfImagePage } from './stand-pdf';
import type { StandPalette } from './stand-palettes';

/**
 * Printable table stands (PR D1; the v3 stand design, 105 × 154 mm portrait,
 * one table per page): business logo and name, "Scan to order" with a Hindi
 * and Marathi line, the table's QR (its short link) on a framed card, the
 * table's name, three promises and "Powered by". Drawn on a canvas at 300 dpi
 * with the device's own fonts, so Devanagari names shape correctly, then
 * wrapped as a PDF (`stand-pdf.ts`). Browser only.
 */

export const STAND_SIZE_MM = { width: 105, height: 154 } as const;
const DPI = 300;
const PX_PER_MM = DPI / 25.4;
const PX_PER_PT = DPI / 72;

export interface StandTable {
  readonly name: string;
  /** The printed link: the table's short link. */
  readonly url: string;
}

export interface StandOptions {
  readonly businessName: string;
  /** A same-size-or-larger logo URL that allows CORS (our Cloudinary), or null. */
  readonly logoUrl: string | null;
  readonly palette: StandPalette;
  /** The font stack (the app's sans). Devanagari falls back per glyph. */
  readonly fontFamily: string;
  /** Product name for the footer. */
  readonly productName: string;
  /** 0 for a home printer, 3 for a print shop. */
  readonly bleedMm: number;
}

const LOCAL_LINE = 'स्कॅन करा, ऑर्डर करा  ·  स्कैन करें, ऑर्डर करें';
const PROMISES = ['Order from your table', 'Pay at the end', 'No app needed'];

const mm = (v: number) => v * PX_PER_MM;
const ptSize = (v: number) => v * PX_PER_PT;

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

/** Set `font` at the largest size ≤ `sizePt` that fits `text` in `maxWidth`. */
function fitFont(
  ctx: CanvasRenderingContext2D,
  text: string,
  weight: number,
  sizePt: number,
  family: string,
  maxWidth: number,
  minPt: number,
): number {
  let size = sizePt;
  for (;;) {
    ctx.font = `${weight} ${ptSize(size)}px ${family}`;
    if (ctx.measureText(text).width <= maxWidth || size <= minPt) return size;
    size = Math.max(minPt, size - 0.5);
  }
}

function drawStand(
  ctx: CanvasRenderingContext2D,
  table: StandTable,
  logo: HTMLImageElement | null,
  o: StandOptions,
): void {
  const P = o.palette;
  const bleed = mm(o.bleedMm);
  const W = mm(STAND_SIZE_MM.width);
  const H = mm(STAND_SIZE_MM.height);
  const cx = bleed + W / 2;
  const maxText = W - mm(20);
  const family = o.fontFamily;

  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = P.ground;
  ctx.fillRect(0, 0, W + bleed * 2, H + bleed * 2);
  // One deliberate accent: a band across the top, into the bleed.
  ctx.fillStyle = P.accent;
  ctx.fillRect(0, 0, W + bleed * 2, bleed + mm(5));

  let y = bleed + mm(12);
  if (logo && logo.naturalWidth > 0) {
    const scale = Math.min(mm(42) / logo.naturalWidth, mm(15) / logo.naturalHeight);
    const lw = logo.naturalWidth * scale;
    const lh = logo.naturalHeight * scale;
    ctx.drawImage(logo, cx - lw / 2, y, lw, lh);
    y += lh + mm(2.2);
  }
  ctx.fillStyle = P.ink;
  const bizPt = fitFont(ctx, o.businessName, 800, 13, family, maxText, 8);
  y += ptSize(bizPt) * 0.9;
  ctx.fillText(o.businessName, cx, y);

  y += mm(6) + ptSize(23) * 0.85;
  fitFont(ctx, 'Scan to order', 800, 23, family, maxText, 14);
  ctx.fillText('Scan to order', cx, y);

  y += mm(2.4) + ptSize(9.6) * 1.1;
  fitFont(ctx, LOCAL_LINE, 600, 9.6, family, maxText, 6);
  ctx.fillText(LOCAL_LINE, cx, y);

  // The code: white card on an accent frame.
  const qrSide = mm(45);
  const cardPad = mm(3.6);
  const framePad = mm(2.2);
  const card = qrSide + cardPad * 2;
  const frame = card + framePad * 2;
  y += mm(5);
  ctx.fillStyle = P.accent;
  roundRect(ctx, cx - frame / 2, y, frame, frame, mm(7));
  ctx.fillStyle = 'oklch(1 0 0)'; // the scan card is always white (--scan-paper)
  roundRect(ctx, cx - card / 2, y + framePad, card, card, mm(5));
  const grid = qrMatrix(table.url, 'H');
  const cell = qrSide / grid.length;
  const qx = cx - qrSide / 2;
  const qy = y + framePad + cardPad;
  ctx.fillStyle = P.ink;
  grid.forEach((row, r) =>
    row.forEach((on, c) => {
      if (!on) return;
      // Whole-pixel edges: neighbouring modules meet exactly, no seams.
      const x0 = Math.round(qx + c * cell);
      const y0 = Math.round(qy + r * cell);
      ctx.fillRect(
        x0,
        y0,
        Math.round(qx + (c + 1) * cell) - x0,
        Math.round(qy + (r + 1) * cell) - y0,
      );
    }),
  );
  y += frame;

  // The table: an ink pill with "TABLE" and its name.
  y += mm(5);
  const labelFont = `700 ${ptSize(8)}px ${family}`;
  ctx.font = labelFont;
  const label = 'TABLE';
  const labelW = ctx.measureText(label).width + label.length * ptSize(8) * 0.12;
  // "Table 12" under a "TABLE" label reads twice: print "12".
  const name = table.name.replace(/^table\s+/i, '') || table.name;
  const namePt = fitFont(ctx, name, 800, 17, family, maxText - labelW - mm(12), 9);
  const nameW = ctx.measureText(name).width;
  const pillH = ptSize(namePt) + mm(3.4);
  const pillW = labelW + mm(2.2) + nameW + mm(10);
  ctx.fillStyle = P.ink;
  roundRect(ctx, cx - pillW / 2, y, pillW, pillH, pillH / 2);
  const baseline = y + pillH / 2 + ptSize(namePt) * 0.36;
  ctx.fillStyle = P.ground;
  ctx.textAlign = 'left';
  let x = cx - pillW / 2 + mm(5);
  ctx.font = labelFont;
  ctx.globalAlpha = 0.8;
  for (const ch of label) {
    ctx.fillText(ch, x, baseline);
    x += ctx.measureText(ch).width + ptSize(8) * 0.12;
  }
  ctx.globalAlpha = 1;
  x += mm(2.2);
  ctx.font = `800 ${ptSize(namePt)}px ${family}`;
  ctx.fillText(name, x, baseline);
  ctx.textAlign = 'center';
  y += pillH;

  // Three promises, each after an accent dot.
  y += mm(4.6) + ptSize(7.6);
  ctx.font = `600 ${ptSize(7.6)}px ${family}`;
  const dot = mm(1.6);
  const gap = mm(3.2);
  const widths = PROMISES.map((p) => ctx.measureText(p).width + dot + mm(1.2));
  let px = cx - (widths.reduce((a, b) => a + b, 0) + gap * (PROMISES.length - 1)) / 2;
  ctx.textAlign = 'left';
  PROMISES.forEach((p, i) => {
    ctx.fillStyle = P.accent;
    ctx.beginPath();
    ctx.arc(px + dot / 2, y - ptSize(7.6) * 0.33, dot / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = P.ink;
    ctx.lineWidth = mm(0.25);
    ctx.stroke();
    ctx.fillStyle = P.ink;
    ctx.fillText(p, px + dot + mm(1.2), y);
    px += widths[i]! + gap;
  });

  // Footer at the bottom of the trim.
  ctx.textAlign = 'center';
  ctx.fillStyle = P.muted;
  ctx.font = `500 ${ptSize(6)}px ${family}`;
  ctx.fillText(`Powered by ${o.productName}`, cx, bleed + H - mm(7));
}

function canvasJpeg(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) return reject(new Error('Could not draw the stand'));
        blob.arrayBuffer().then((b) => resolve(new Uint8Array(b)), reject);
      },
      'image/jpeg',
      0.92,
    );
  });
}

/** This browser can't draw the stands (no canvas, or no oklch() colours). */
export class StandsUnsupportedError extends Error {
  constructor() {
    super('stands-unsupported');
    this.name = 'StandsUnsupportedError';
  }
}

/** The stands for `tables` as one PDF. */
export async function buildStandsPdf(
  tables: readonly StandTable[],
  o: StandOptions,
): Promise<Blob> {
  const family = o.fontFamily;
  await Promise.all(
    [400, 500, 600, 700, 800].map((w) =>
      document.fonts.load(`${w} 40px ${family}`, `Scan ${LOCAL_LINE}`).catch(() => []),
    ),
  );
  const logo = o.logoUrl ? await loadImage(o.logoUrl) : null;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(mm(STAND_SIZE_MM.width + o.bleedMm * 2));
  canvas.height = Math.round(mm(STAND_SIZE_MM.height + o.bleedMm * 2));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new StandsUnsupportedError();
  // The palette is oklch(); a browser that can't paint it would silently
  // keep the last colour and print a wrong page. Refuse instead.
  ctx.fillStyle = '#000000';
  ctx.fillStyle = o.palette.accent;
  if (ctx.fillStyle === '#000000') throw new StandsUnsupportedError();
  const pages: PdfImagePage[] = [];
  for (const table of tables) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    drawStand(ctx, table, logo, o);
    pages.push({ jpeg: await canvasJpeg(canvas), widthPx: canvas.width, heightPx: canvas.height });
  }
  const pdf = jpegPagesToPdf(pages, {
    widthMm: STAND_SIZE_MM.width,
    heightMm: STAND_SIZE_MM.height,
    bleedMm: o.bleedMm,
  });
  return new Blob([pdf as BlobPart], { type: 'application/pdf' });
}
