import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BUSINESS_PALETTES } from '@ocopus/domain/browser';
import { describe, expect, it } from 'vitest';
import { jpegPagesToPdf } from './stand-pdf';
import { STAND_PALETTES, standPalette } from './stand-palettes';

const latin1 = (bytes: Uint8Array) => Array.from(bytes, (b) => String.fromCharCode(b)).join('');

describe('jpegPagesToPdf (table stands, PR D1)', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
  const page = { jpeg, widthPx: 1240, heightPx: 1819 };

  it('writes one page per stand at the trimmed size, with a correct xref', () => {
    const pdf = jpegPagesToPdf([page, page], { widthMm: 105, heightMm: 154, bleedMm: 0 });
    const text = latin1(pdf);
    expect(text.startsWith('%PDF-1.4\n')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(text).toContain('/Type /Pages /Count 2');
    // 105 × 154 mm in points.
    expect(text).toContain('/MediaBox [0 0 297.64 436.54]');
    expect(text).not.toContain('/TrimBox');
    expect(text).toContain('/Width 1240 /Height 1819');
    expect(text).toContain(`/Filter /DCTDecode /Length ${jpeg.length}`);

    // Every xref offset points at its "n 0 obj".
    const xrefAt = Number(/startxref\n(\d+)/.exec(text)![1]);
    expect(text.slice(xrefAt, xrefAt + 4)).toBe('xref');
    const entries = text
      .slice(xrefAt)
      .split('\n')
      .filter((l) => / 00000 n $/.test(l))
      .map((l) => Number(l.slice(0, 10)));
    expect(entries).toHaveLength(8); // catalog, pages, 3 × 2 pages
    entries.forEach((offset, i) => {
      expect(text.slice(offset, offset + 12)).toMatch(new RegExp(`^${i + 1} 0 obj`));
    });
  });

  it('with bleed the page grows by the bleed and carries Trim/BleedBox', () => {
    const text = latin1(jpegPagesToPdf([page], { widthMm: 105, heightMm: 154, bleedMm: 3 }));
    expect(text).toContain('/MediaBox [0 0 314.65 453.54]');
    expect(text).toContain('/TrimBox [8.5 8.5 306.14 445.04]');
  });

  it('embeds the JPEG bytes unchanged', () => {
    const pdf = jpegPagesToPdf([page], { widthMm: 105, heightMm: 154, bleedMm: 0 });
    const text = latin1(pdf);
    const at = text.indexOf('stream\n', text.indexOf('/DCTDecode')) + 'stream\n'.length;
    expect(Array.from(pdf.slice(at, at + jpeg.length))).toEqual(Array.from(jpeg));
  });
});

describe('stand palettes match the stylesheet (light values)', () => {
  const css = readFileSync(resolve(__dirname, '../../../../../packages/ui/src/styles.css'), 'utf8');
  const lightBlock = (palette: string) => {
    const start = css.indexOf(`:root[data-palette='${palette}'],`);
    expect(start).toBeGreaterThan(-1);
    return css.slice(start, css.indexOf('}', start));
  };
  const value = (block: string, name: string) =>
    new RegExp(`\\n\\s*--${name}:\\s*([^;]+);`).exec(block)?.[1]?.trim();

  it.each(BUSINESS_PALETTES)('%s', (palette) => {
    const block = lightBlock(palette);
    expect(STAND_PALETTES[palette]).toEqual({
      ground: value(block, 'background'),
      ink: value(block, 'foreground'),
      accent: value(block, 'primary'),
      onAccent: value(block, 'primary-foreground'),
      muted: value(block, 'muted-foreground'),
    });
  });

  it('falls back to luna', () => {
    expect(standPalette('nope')).toBe(STAND_PALETTES.luna);
    expect(standPalette(null)).toBe(STAND_PALETTES.luna);
  });
});
