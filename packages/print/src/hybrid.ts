import { encodeOps, needsRaster, type PrintDocument, type PrintProfile } from './escpos';
import { rasterLine, type CreateCanvas, type RasterOptions } from './raster';

/**
 * Hybrid encoding (i18n-plan §4, PR 3): ESC/POS text for every Latin line,
 * a `GS v 0` image for each line in a script no code page carries
 * (Devanagari). A Marathi KOT then sends a few small bands instead of a
 * whole-ticket bitmap (~70–85 % fewer bytes than full raster), which is what
 * keeps a cheap Bluetooth printer quick.
 *
 * - With no such line the output is `encodeEscPos`'s, byte for byte.
 * - Each band is drawn in the alignment, weight and size in force where the
 *   line stands, at the printer's dot width, trimmed on the right.
 * - Amounts, GSTIN, invoice numbers and every other Latin line keep their
 *   text bytes, so a receipt's statutory particulars never become pixels.
 */
export function encodeHybrid(
  doc: PrintDocument,
  createCanvas: CreateCanvas,
  options: RasterOptions & PrintProfile = {},
): Uint8Array {
  const raster: RasterOptions = {
    paperWidth: options.paperWidth ?? (doc.columns <= 32 ? 58 : 80),
    ...(options.fontFamily && { fontFamily: options.fontFamily }),
    ...(options.threshold !== undefined && { threshold: options.threshold }),
  };
  return encodeOps(doc, options, (op, state) =>
    rasterLine(doc.columns, state, op, createCanvas, raster),
  );
}

/** True when a document has any line the hybrid encoder would draw as an image. */
export function documentNeedsRaster(doc: PrintDocument): boolean {
  return doc.ops.some(
    (o) =>
      (o.op === 'line' && needsRaster(o.text)) ||
      (o.op === 'pair' && needsRaster(o.left + o.right)),
  );
}
