import {
  SHEET_LAYOUTS,
  sheetCapacity,
  type LabelField,
  type PriceTagBusiness,
  type SettingsBusiness,
  type SheetLayoutId,
} from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';

/**
 * RX-14: the web side of price tags. The words, layout and encoders are in
 * client-core / `@ocopus/print`; this file holds what only a browser does:
 * the business identity a tag falls back on, the A4 sheet print, and the
 * sentences the tag dialog shows.
 */

/** The business identity on a tag when the label settings leave a field unset. */
export function tagBusiness(b: SettingsBusiness): PriceTagBusiness {
  const a = b.address;
  const place = [a.city, a.postalCode].filter(Boolean).join(' ');
  const address = [a.street, place].filter(Boolean).join(', ');
  return {
    name: b.name,
    address: address || null,
    email: b.email || null,
    phone: b.phone || null,
    currency: b.currency,
  };
}

/** Sheets needed for `count` stickers after `skip` used ones on the first sheet. */
export function sheetsNeeded(layout: SheetLayoutId, count: number, skip: number): number {
  if (count <= 0) return 0;
  return Math.ceil((skip + count) / sheetCapacity(layout));
}

/** "40 per sheet · 45.7 × 25.4 mm". */
export function sheetLayoutLabel(id: SheetLayoutId): string {
  const s = SHEET_LAYOUTS[id];
  return m.catalog_tags_sheet_option({
    count: sheetCapacity(id),
    width: String(s.labelWidthMm),
    height: String(s.labelHeightMm),
  });
}

/** What a dropped field is called on screen ("Customer care won't fit"). */
export function droppedFieldLabel(field: LabelField): string {
  switch (field) {
    case 'name':
      return m.catalog_tags_field_name();
    case 'detail':
      return m.catalog_tags_field_detail();
    case 'barcode':
      return m.catalog_tags_field_barcode();
    case 'mrp':
    case 'mrpNote':
      return m.catalog_tags_field_mrp();
    case 'price':
      return m.catalog_tags_field_price();
    default:
      return m.catalog_tags_field_notes();
  }
}

/** The distinct on-screen names of dropped fields, in order. */
export function droppedSummary(fields: readonly LabelField[]): string[] {
  return [...new Set(fields.map(droppedFieldLabel))];
}

/** "2026-10": this month, for the "month and year of manufacture" default. */
export function thisMonth(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

/** The sticker sheet as its own document: A4, no margins, one SVG a page. */
export function sheetDocument(pages: readonly string[], title: string): string {
  const esc = title.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc}</title><style>@page{size:A4;margin:0}html,body{margin:0;padding:0;background:#fff}svg{display:block;page-break-after:always;break-after:page}svg svg{page-break-after:auto;break-after:auto}</style></head><body data-tag-sheet>${pages.join('')}</body></html>`;
}

/**
 * Prints the sheet from a hidden frame, so the app's own print rules (the
 * 80 mm receipt page) don't apply. The frame stays in the page (marked
 * `data-tag-sheet`) until the next sheet, so a test can read what was sent.
 */
export function printSheet(pages: readonly string[], title: string): HTMLIFrameElement {
  document.querySelectorAll('iframe[data-tag-sheet]').forEach((f) => f.remove());
  const frame = document.createElement('iframe');
  frame.setAttribute('data-tag-sheet', '');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.title = title;
  frame.style.cssText =
    'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  frame.addEventListener(
    'load',
    () => {
      const w = frame.contentWindow;
      if (!w) return;
      w.focus();
      w.print();
    },
    { once: true },
  );
  frame.srcdoc = sheetDocument(pages, title);
  document.body.appendChild(frame);
  return frame;
}

/** An SVG as an `<img>` source (the preview never injects markup). */
export const svgDataUri = (svg: string): string =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
