import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Brand } from '@ocopus/brand';
import * as opentype from 'opentype.js';
import type { Font } from 'opentype.js';

// The package's CJS main (what Node loads at build) has no named exports;
// its ESM build (what Vite loads in dev) has no default. Accept either.
const ot = opentype as unknown as { parse?: typeof opentype.parse; default?: { parse: typeof opentype.parse } };
const parse = (ot.parse ?? ot.default?.parse) as typeof opentype.parse;

/**
 * The wordmark, generated at build from the site face (brief §4.3): the
 * brand name set in Inter SemiBold and converted to an SVG path, so
 * a name change needs no designer and ships no font for the logo.
 */

/** Build runs from apps/marketing (pnpm/turbo set the package as cwd). */
export const SEMIBOLD_TTF = join(process.cwd(), 'src/assets/fonts/sans-600.ttf');
export const MEDIUM_TTF = join(process.cwd(), 'src/assets/fonts/sans-500.ttf');
export const REGULAR_TTF = join(process.cwd(), 'src/assets/fonts/sans-400.ttf');

export function readFont(path: string): ArrayBuffer {
  const b = readFileSync(path);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}
let font: Font | null = null;

export interface Wordmark {
  readonly d: string;
  readonly width: number;
  readonly height: number;
}

export function wordmark(name: string, size = 100): Wordmark {
  font ??= parse(readFont(SEMIBOLD_TTF));
  const baseline = size * 0.8;
  // Tighter than the font's default spacing, as the display type is set.
  const path = font.getPath(name, 0, baseline, size, { kerning: true, letterSpacing: -0.02 });
  const box = path.getBoundingBox();
  const pad = size * 0.02;
  const x0 = box.x1 - pad;
  const y0 = box.y1 - pad;
  const shifted = font.getPath(name, -x0, baseline - y0, size, { kerning: true, letterSpacing: -0.02 });
  return {
    d: shifted.toPathData({ decimalPlaces: 1, flipY: false }),
    width: Math.ceil(box.x2 - box.x1 + 2 * pad),
    height: Math.ceil(box.y2 - box.y1 + 2 * pad),
  };
}

/** A wordmark ready to inline: the inner SVG markup and its box. */
export interface InlineWordmark {
  readonly svg: string;
  readonly width: number;
  readonly height: number;
}

/** The inner markup and viewBox size of a brand SVG asset. */
export function brandAsset(file: string): InlineWordmark {
  const require = createRequire(import.meta.url);
  const src = readFileSync(require.resolve(`@ocopus/brand/assets/${file}`), 'utf8');
  const box = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(src);
  if (!box) throw new Error(`${file}: no viewBox`);
  return {
    svg: src.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, ''),
    width: Number(box[1]),
    height: Number(box[2]),
  };
}

/**
 * The brand's outlined wordmark (`packages/brand/assets/<brand.wordmark>`,
 * `currentColor`) when it has one; otherwise the name set in the site face.
 */
export function brandWordmark(brand: Brand): InlineWordmark {
  if (brand.wordmark) return brandAsset(brand.wordmark);
  const w = wordmark(brand.name);
  return { svg: `<path d="${w.d}" fill="currentColor"/>`, width: w.width, height: w.height };
}
