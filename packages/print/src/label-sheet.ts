import { code128Widths } from './code128';
import { ean13Modules } from './ean13';
import { DEFAULT_RASTER_FONT } from './raster';
import { layoutLabel, type LabelContent, type LabelLayout } from './label';

/**
 * The A4 sticker sheet (RX-14): the browser fallback when there is no label
 * printer (the web app, or a shop printing on an office printer). One SVG
 * per page, in millimetres, drawn from the same `layoutLabel` as the
 * thermal labels (at 203 dpi), so the fields and their order match. Bars are
 * drawn as rectangles from the EAN-13 / Code 128 modules; text is real SVG
 * text, so Devanagari shapes with the page's fonts.
 *
 * Layouts are the common A4 sticker sheets sold in India (Avery-compatible
 * pitches, which local brands copy).
 */

export interface SheetLayout {
  readonly cols: number;
  readonly rows: number;
  readonly labelWidthMm: number;
  readonly labelHeightMm: number;
  /** Centre-to-centre distance across and down. */
  readonly pitchXMm: number;
  readonly pitchYMm: number;
  readonly topMm: number;
}

export const SHEET_LAYOUTS = {
  /** 65 per sheet, 38.1 × 21.2 mm (L7651 pitch). */
  'a4-65': {
    cols: 5,
    rows: 13,
    labelWidthMm: 38.1,
    labelHeightMm: 21.2,
    pitchXMm: 40.6,
    pitchYMm: 21.2,
    topMm: 10.7,
  },
  /** 40 per sheet, 45.7 × 25.4 mm (L7654). */
  'a4-40': {
    cols: 4,
    rows: 10,
    labelWidthMm: 45.7,
    labelHeightMm: 25.4,
    pitchXMm: 48.3,
    pitchYMm: 25.4,
    topMm: 21.5,
  },
  /** 24 per sheet, 63.5 × 33.9 mm (L7159). */
  'a4-24': {
    cols: 3,
    rows: 8,
    labelWidthMm: 63.5,
    labelHeightMm: 33.9,
    pitchXMm: 66.0,
    pitchYMm: 33.9,
    topMm: 13.1,
  },
  /** 21 per sheet, 63.5 × 38.1 mm (L7160). */
  'a4-21': {
    cols: 3,
    rows: 7,
    labelWidthMm: 63.5,
    labelHeightMm: 38.1,
    pitchXMm: 66.0,
    pitchYMm: 38.1,
    topMm: 15.2,
  },
} as const satisfies Record<string, SheetLayout>;
export type SheetLayoutId = keyof typeof SHEET_LAYOUTS;
export const SHEET_LAYOUT_IDS = Object.keys(SHEET_LAYOUTS) as SheetLayoutId[];

export function isSheetLayoutId(value: unknown): value is SheetLayoutId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(SHEET_LAYOUTS, value);
}

export const A4 = { widthMm: 210, heightMm: 297 } as const;

/** Labels per sheet. */
export const sheetCapacity = (id: SheetLayoutId): number =>
  SHEET_LAYOUTS[id].cols * SHEET_LAYOUTS[id].rows;

export interface SheetOptions {
  /**
   * Stickers already used on the first sheet (0-based start position): a
   * half-used sheet goes back in the printer.
   */
  readonly skip?: number;
  readonly fontFamily?: string;
}

export interface SheetPages {
  /** One `<svg>` document per A4 page. */
  readonly pages: readonly string[];
  /** Labels drawn (sum of copies). */
  readonly count: number;
}

/** Text font sizes in dots at 203 dpi, matching the label printers' cells. */
const FONT_PX = { small: 12, body: 20, title: 24, big: 32 } as const;

/**
 * Lays out `labels` (each repeated `copies` times) across A4 pages. Every
 * sticker uses its own layout, so a long name or a missing barcode on one
 * product doesn't move another's fields.
 */
export function labelSheetSvg(
  labels: readonly { readonly content: LabelContent; readonly copies: number }[],
  layoutId: SheetLayoutId,
  options: SheetOptions = {},
): SheetPages {
  const sheet = SHEET_LAYOUTS[layoutId];
  const perPage = sheet.cols * sheet.rows;
  const skip = Math.max(0, Math.min(perPage - 1, Math.floor(options.skip ?? 0)));
  const left = (A4.widthMm - (sheet.cols - 1) * sheet.pitchXMm - sheet.labelWidthMm) / 2;
  const family = options.fontFamily ?? `system-ui, ${DEFAULT_RASTER_FONT}`;

  const cells: string[] = [];
  const cache = new Map<LabelContent, string>();
  for (const l of labels) {
    let drawn = cache.get(l.content);
    if (drawn === undefined) {
      drawn = drawLabel(
        layoutLabel({
          stock: { widthMm: sheet.labelWidthMm, heightMm: sheet.labelHeightMm, gapMm: 0 },
          dpi: 203,
          content: l.content,
        }),
        family,
      );
      cache.set(l.content, drawn);
    }
    for (let i = 0; i < Math.max(0, Math.floor(l.copies)); i++) cells.push(drawn);
  }

  const pages: string[] = [];
  let page: string[] = [];
  let slot = skip;
  for (const cell of cells) {
    const col = slot % sheet.cols;
    const row = Math.floor(slot / sheet.cols);
    const x = round(left + col * sheet.pitchXMm);
    const y = round(sheet.topMm + row * sheet.pitchYMm);
    page.push(
      `<svg x="${x}" y="${y}" width="${sheet.labelWidthMm}" height="${sheet.labelHeightMm}" viewBox="0 0 ${dots(sheet.labelWidthMm)} ${dots(sheet.labelHeightMm)}" overflow="hidden">${cell}</svg>`,
    );
    slot += 1;
    if (slot === perPage) {
      pages.push(wrapPage(page));
      page = [];
      slot = 0;
    }
  }
  if (page.length) pages.push(wrapPage(page));
  return { pages, count: cells.length };
}

/**
 * One label on its own, sized in mm: the tag dialog's preview of a roll
 * size (what a 50×25 tag will hold, with the same fields dropped as the
 * thermal printer will drop) or of a sheet sticker.
 */
export function labelPreviewSvg(
  content: LabelContent,
  size: { readonly widthMm: number; readonly heightMm: number },
  options: Pick<SheetOptions, 'fontFamily'> = {},
): string {
  const layout = layoutLabel({ stock: { ...size, gapMm: 0 }, dpi: 203, content });
  const family = options.fontFamily ?? `system-ui, ${DEFAULT_RASTER_FONT}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size.widthMm}mm" height="${size.heightMm}mm" viewBox="0 0 ${layout.widthDots} ${layout.heightDots}"><rect width="100%" height="100%" fill="#fff"/>${drawLabel(layout, family)}</svg>`;
}

const DPM = 203 / 25.4;
const dots = (mm: number) => Math.round(mm * DPM);
const round = (n: number) => Math.round(n * 100) / 100;

function wrapPage(cells: readonly string[]): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${A4.widthMm}mm" height="${A4.heightMm}mm" viewBox="0 0 ${A4.widthMm} ${A4.heightMm}">${cells.join('')}</svg>`;
}

/** One sticker's contents in its 203-dpi dot space. */
function drawLabel(layout: LabelLayout, family: string): string {
  const out: string[] = [];
  const cx = layout.widthDots / 2;
  for (const row of layout.rows) {
    if (row.kind === 'text') {
      const px = FONT_PX[row.role];
      const weight = row.role === 'title' || row.role === 'big' ? ' font-weight="700"' : '';
      const max = layout.widthDots - 2 * Math.round(1.5 * DPM);
      // Only squeeze text that would overflow (about 0.6 em a character).
      const squeeze =
        row.text.length * px * 0.6 > max
          ? ` textLength="${max}" lengthAdjust="spacingAndGlyphs"`
          : '';
      out.push(
        `<text x="${cx}" y="${row.y + Math.round(px * 0.85)}" font-size="${px}" font-family="${escapeXml(family)}"${weight} text-anchor="middle" fill="#000"${squeeze} data-field="${row.field}">${escapeXml(row.text)}</text>`,
      );
    } else {
      const m = row.module;
      const bars: string[] = [];
      if (row.barcode.format === 'ean13') {
        const modules = ean13Modules(row.barcode.data);
        let i = 0;
        while (i < modules.length) {
          if (modules[i] === '1') {
            let j = i;
            while (modules[j] === '1') j++;
            bars.push(
              `<rect x="${row.x + i * m}" y="${row.y}" width="${(j - i) * m}" height="${row.barHeight}"/>`,
            );
            i = j;
          } else i++;
        }
      } else {
        let x = row.x;
        code128Widths(row.barcode.data).forEach((w, n) => {
          if (n % 2 === 0)
            bars.push(`<rect x="${x}" y="${row.y}" width="${w * m}" height="${row.barHeight}"/>`);
          x += w * m;
        });
      }
      const hriPx = FONT_PX.small;
      out.push(
        `<g fill="#000" data-field="barcode" data-format="${row.barcode.format}" data-value="${escapeXml(row.barcode.data)}">${bars.join('')}<text x="${cx}" y="${row.y + row.barHeight + hriPx}" font-size="${hriPx}" font-family="${escapeXml(family)}" text-anchor="middle" letter-spacing="1">${escapeXml(row.barcode.data)}</text></g>`,
      );
    }
  }
  return out.join('');
}

function escapeXml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
}
