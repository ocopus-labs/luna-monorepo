/**
 * A minimal PDF writer for the printable table stands (PR D1): one JPEG per
 * page, drawn full-bleed. The stands are rendered on a canvas in the browser
 * (so Hindi and Marathi names shape correctly with the device's fonts, which
 * the API's PDF library can't do), then wrapped here. With bleed, the page is
 * the trimmed size plus the bleed on every side and `TrimBox`/`BleedBox` tell
 * the print shop where to cut. Pure; unit-tested.
 */

export interface PdfImagePage {
  /** JPEG bytes (baseline, RGB). */
  readonly jpeg: Uint8Array;
  readonly widthPx: number;
  readonly heightPx: number;
}

export interface PdfPageSize {
  /** Trimmed size, millimetres. */
  readonly widthMm: number;
  readonly heightMm: number;
  /** Bleed on each side, millimetres (0 = none). */
  readonly bleedMm: number;
}

const PT_PER_MM = 72 / 25.4;

function pt(mm: number): string {
  return (Math.round(mm * PT_PER_MM * 100) / 100).toString();
}

const encoder = new TextEncoder();

/** The PDF bytes for `pages`, all of one size. */
export function jpegPagesToPdf(pages: readonly PdfImagePage[], size: PdfPageSize): Uint8Array {
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (part: string | Uint8Array) => {
    const bytes = typeof part === 'string' ? encoder.encode(part) : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (id: number, body: () => void) => {
    offsets[id] = length;
    push(`${id} 0 obj\n`);
    body();
    push('\nendobj\n');
  };

  // Binary marker comment: tells transfer tools the file isn't text.
  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

  const fullW = size.widthMm + size.bleedMm * 2;
  const fullH = size.heightMm + size.bleedMm * 2;
  const media = `[0 0 ${pt(fullW)} ${pt(fullH)}]`;
  const trim = `[${pt(size.bleedMm)} ${pt(size.bleedMm)} ${pt(size.bleedMm + size.widthMm)} ${pt(size.bleedMm + size.heightMm)}]`;

  // 1 catalog, 2 page tree, then 3 objects per page: page, content, image.
  const pageId = (i: number) => 3 + i * 3;
  object(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
  object(2, () =>
    push(
      `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${pageId(i)} 0 R`).join(' ')}] >>`,
    ),
  );
  pages.forEach((page, i) => {
    const id = pageId(i);
    object(id, () =>
      push(
        `<< /Type /Page /Parent 2 0 R /MediaBox ${media}` +
          (size.bleedMm > 0 ? ` /BleedBox ${media} /TrimBox ${trim}` : '') +
          ` /Resources << /XObject << /Im0 ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`,
      ),
    );
    const content = `q ${pt(fullW)} 0 0 ${pt(fullH)} 0 0 cm /Im0 Do Q`;
    object(id + 1, () => push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`));
    object(id + 2, () => {
      push(
        `<< /Type /XObject /Subtype /Image /Width ${page.widthPx} /Height ${page.heightPx}` +
          ` /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`,
      );
      push(page.jpeg);
      push('\nendstream');
    });
  });

  const count = pageId(pages.length);
  const xrefAt = length;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let id = 1; id < count; id++) {
    push(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  }
  push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`);

  const out = new Uint8Array(length);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
